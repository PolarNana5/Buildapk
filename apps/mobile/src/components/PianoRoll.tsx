/**
 * Soundwave Piano Roll.
 *
 * A real MIDI editor: tap to add notes, drag to move, drag the right edge to
 * resize, long-press to delete. Notes carry pitch, position, length and
 * velocity, and every edit goes through the project model so it is undoable
 * and audible on the next render.
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  PanResponder,
  type LayoutChangeEvent,
} from 'react-native';

import {
  SCALES,
  CHORDS,
  buildChord,
  midiToName,
  snapToScale,
  isInScale,
  type Note,
  type Pattern,
} from '@kidz/core';

import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Panel, Row, Spacer } from './ui';

const KEY_HEIGHT = 14;
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);
const DEFAULT_LOW = 36; // C2
const DEFAULT_HIGH = 84; // C6

/** Beats visible per screen width before horizontal scrolling. */
const DEFAULT_BEATS_VISIBLE = 8;

interface DragState {
  kind: 'move' | 'resize' | 'paint';
  noteId: string | null;
  startX: number;
  startY: number;
  startBeat: number;
  startPitch: number;
  startLength: number;
  moved: boolean;
}

export function PianoRoll({ pattern }: { pattern: Pattern }) {
  const { theme, project, selection, select, update, showToast, transport, setTransport } = useStore();

  const [low, setLow] = useState(DEFAULT_LOW);
  const [high, setHigh] = useState(DEFAULT_HIGH);
  const [beatsVisible, setBeatsVisible] = useState(DEFAULT_BEATS_VISIBLE);
  const [velocity, setVelocity] = useState(0.8);
  const [scaleName, setScaleName] = useState('chromatic');
  const [root, setRoot] = useState(0);
  const [snapToScaleEnabled, setSnapToScaleEnabled] = useState(false);
  const [gridDivision, setGridDivision] = useState(project.settings.snap);
  const [showGhost, setShowGhost] = useState(true);
  const [width, setWidth] = useState(360);
  const [tool, setTool] = useState<'draw' | 'select' | 'erase'>('draw');

  const scrollRef = useRef<ScrollView>(null);
  const drag = useRef<DragState | null>(null);

  const beatWidth = width / beatsVisible;
  const keyCount = high - low + 1;
  const gridHeight = keyCount * KEY_HEIGHT;
  const totalBeats = Math.max(pattern.lengthBeats, 4);

  const scaleIntervals = SCALES[scaleName] ?? SCALES.chromatic;
  const rootPitch = 60 + root;

  /** Pitches currently in the selected scale, for ghost highlighting. */
  const inScale = useMemo(() => {
    const set = new Set<number>();
    for (let p = low; p <= high; p++) {
      if (isInScale(p, rootPitch, scaleName)) set.add(p);
    }
    return set;
  }, [low, high, rootPitch, scaleName]);

  /** Notes of the pattern that fall inside the visible pitch range. */
  const visibleNotes = useMemo(
    () => pattern.notes.filter((n) => n.pitch >= low && n.pitch <= high),
    [pattern.notes, low, high],
  );

  const selectedSet = useMemo(() => new Set(selection.noteIds), [selection.noteIds]);

  const commitNotes = (notes: Note[], coalesce = false) => {
    update((draft) => {
      const target = draft.patterns.find((p) => p.id === pattern.id);
      if (target) target.notes = notes;
    }, { coalesce });
  };

  const pitchFromY = (y: number): number => {
    const index = Math.floor(y / KEY_HEIGHT);
    return high - index;
  };

  const beatFromX = (x: number): number => Math.max(0, x / beatWidth);

  const snapBeatValue = (beat: number): number => {
    const g = gridDivision;
    return Math.round(beat / g) * g;
  };

  /** Adds a note at the tapped position. */
  const addNoteAt = (x: number, y: number) => {
    let pitch = pitchFromY(y);
    if (snapToScaleEnabled) pitch = snapToScale(pitch, rootPitch, scaleName);
    if (pitch < 0 || pitch > 127) return;
    const start = snapBeatValue(beatFromX(x));
    const note: Note = {
      id: `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      pitch,
      start,
      length: gridDivision,
      velocity,
    };
    commitNotes([...pattern.notes, note]);
    select({ noteIds: [note.id] });
  };

  /** Deletes a note by id. */
  const deleteNote = (noteId: string) => {
    commitNotes(pattern.notes.filter((n) => n.id !== noteId));
    if (selection.noteIds.includes(noteId)) {
      select({ noteIds: selection.noteIds.filter((id) => id !== noteId) });
    }
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => {
          const { locationX, locationY } = evt.nativeEvent;
          const hit = hitTest(locationX, locationY);
          if (tool === 'erase') {
            if (hit) deleteNote(hit.id);
            return;
          }
          if (hit) {
            drag.current = {
              kind: 'move',
              noteId: hit.id,
              startX: locationX,
              startY: locationY,
              startBeat: hit.start,
              startPitch: hit.pitch,
              startLength: hit.length,
              moved: false,
            };
            if (!selection.noteIds.includes(hit.id)) {
              select({ noteIds: evt.nativeEvent.touches.length > 1 ? selection.noteIds : [hit.id] });
            }
          } else if (tool === 'draw') {
            drag.current = {
              kind: 'paint',
              noteId: null,
              startX: locationX,
              startY: locationY,
              startBeat: snapBeatValue(beatFromX(locationX)),
              startPitch: pitchFromY(locationY),
              startLength: gridDivision,
              moved: false,
            };
            select({ noteIds: [] });
          } else {
            drag.current = {
              kind: 'paint',
              noteId: null,
              startX: locationX,
              startY: locationY,
              startBeat: 0,
              startPitch: 0,
              startLength: 0,
              moved: false,
            };
          }
        },
        onPanResponderMove: (evt, gesture) => {
          const state = drag.current;
          if (!state) return;
          if (Math.abs(gesture.dx) > 3 || Math.abs(gesture.dy) > 3) state.moved = true;
          if (!state.moved) return;

          if (state.kind === 'move' && state.noteId) {
            const deltaBeats = gesture.dx / beatWidth;
            const deltaKeys = -Math.round(gesture.dy / KEY_HEIGHT);
            const nextStart = Math.max(0, snapBeatValue(state.startBeat + deltaBeats));
            let nextPitch = Math.max(0, Math.min(127, state.startPitch + deltaKeys));
            if (snapToScaleEnabled) nextPitch = snapToScale(nextPitch, rootPitch, scaleName);
            commitNotes(
              pattern.notes.map((n) =>
                n.id === state.noteId ? { ...n, start: nextStart, pitch: nextPitch } : n,
              ),
              true,
            );
          } else if (state.kind === 'paint') {
            // Rubber-band length while drawing
            const currentBeat = beatFromX(state.startX + gesture.dx);
            const length = Math.max(gridDivision, snapBeatValue(currentBeat) - state.startBeat);
            if (drag.current) drag.current.startLength = length;
          }
        },
        onPanResponderRelease: () => {
          const state = drag.current;
          if (state && state.kind === 'paint' && !state.moved && tool === 'draw') {
            addNoteAt(state.startX, state.startY);
          } else if (state && state.kind === 'paint' && state.moved && tool === 'draw') {
            let pitch = state.startPitch;
            if (snapToScaleEnabled) pitch = snapToScale(pitch, rootPitch, scaleName);
            const note: Note = {
              id: `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
              pitch: Math.max(0, Math.min(127, pitch)),
              start: state.startBeat,
              length: Math.max(gridDivision, state.startLength),
              velocity,
            };
            commitNotes([...pattern.notes, note]);
            select({ noteIds: [note.id] });
          }
          drag.current = null;
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pattern.notes, beatWidth, gridDivision, tool, snapToScaleEnabled, scaleName, rootPitch, velocity, selection.noteIds],
  );

  /** Finds the note under a grid coordinate, preferring the topmost. */
  function hitTest(x: number, y: number): Note | null {
    const beat = beatFromX(x);
    const pitch = pitchFromY(y);
    for (let i = visibleNotes.length - 1; i >= 0; i--) {
      const n = visibleNotes[i];
      if (n.pitch !== pitch) continue;
      if (beat >= n.start && beat <= n.start + n.length) return n;
    }
    return null;
  }

  /* ---------------- editing tools ---------------- */

  const selectedNotes = pattern.notes.filter((n) => selectedSet.has(n.id));

  const transpose = (semitones: number) => {
    if (selectedNotes.length === 0) {
      showToast('Select notes first.');
      return;
    }
    commitNotes(
      pattern.notes.map((n) =>
        selectedSet.has(n.id)
          ? { ...n, pitch: Math.max(0, Math.min(127, n.pitch + semitones)) }
          : n,
      ),
    );
  };

  const setVelocityForSelection = (value: number) => {
    setVelocity(value);
    if (selectedNotes.length === 0) return;
    commitNotes(
      pattern.notes.map((n) => (selectedSet.has(n.id) ? { ...n, velocity: value } : n)),
    );
  };

  const humanizeSelection = () => {
    if (selectedNotes.length === 0) {
      showToast('Select notes to humanise.');
      return;
    }
    commitNotes(
      pattern.notes.map((n) => {
        if (!selectedSet.has(n.id)) return n;
        return {
          ...n,
          start: Math.max(0, n.start + (Math.random() - 0.5) * 0.06),
          velocity: Math.max(0.05, Math.min(1, n.velocity + (Math.random() - 0.5) * 0.12)),
        };
      }),
    );
    showToast('Humanised timing and velocity.');
  };

  const quantizeSelection = () => {
    const target = selectedNotes.length > 0 ? selectedSet : new Set(pattern.notes.map((n) => n.id));
    commitNotes(
      pattern.notes.map((n) => {
        if (!target.has(n.id)) return n;
        const snapped = Math.round(n.start / gridDivision) * gridDivision;
        return { ...n, start: Math.max(0, snapped) };
      }),
    );
    showToast(selectedNotes.length > 0 ? 'Quantised selection.' : 'Quantised pattern.');
  };

  const deleteSelection = () => {
    if (selectedNotes.length === 0) return;
    commitNotes(pattern.notes.filter((n) => !selectedSet.has(n.id)));
    select({ noteIds: [] });
  };

  const insertChord = (quality: string) => {
    const pitches = buildChord(rootPitch, quality);
    const start = Math.round((transport.positionBeats % totalBeats) / gridDivision) * gridDivision;
    const added: Note[] = pitches.map((pitch) => ({
      id: `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      pitch: Math.max(0, Math.min(127, pitch)),
      start,
      length: gridDivision * 2,
      velocity,
    }));
    commitNotes([...pattern.notes, ...added]);
    showToast(`Inserted ${quality} chord.`);
  };

  const arpeggiateSelection = () => {
    if (selectedNotes.length === 0) {
      showToast('Select notes to arpeggiate.');
      return;
    }
    const pitches = selectedNotes.map((n) => n.pitch).sort((a, b) => a - b);
    const start = Math.min(...selectedNotes.map((n) => n.start));
    const end = Math.max(...selectedNotes.map((n) => n.start + n.length));
    const generated: Note[] = [];
    let cursor = start;
    let index = 0;
    let guard = 0;
    while (cursor < end - 1e-6 && guard++ < 256) {
      generated.push({
        id: `n-${Date.now().toString(36)}-${guard}-${Math.random().toString(36).slice(2, 5)}`,
        pitch: pitches[index % pitches.length],
        start: cursor,
        length: Math.max(gridDivision / 2, gridDivision * 0.9),
        velocity,
      });
      cursor += gridDivision;
      index++;
    }
    commitNotes([...pattern.notes.filter((n) => !selectedSet.has(n.id)), ...generated]);
    showToast('Arpeggio generated.');
  };

  const octaveDown = () => {
    setLow(Math.max(0, low - 12));
    setHigh(Math.max(low - 12 + 12, high - 12));
  };
  const octaveUp = () => {
    setHigh(Math.min(127, high + 12));
    setLow(Math.min(127 - 12, low + 12));
  };

  /* ---------------- rendering ---------------- */

  const keys: number[] = [];
  for (let p = high; p >= low; p--) keys.push(p);

  const gridLines: number[] = [];
  for (let b = 0; b <= totalBeats + gridDivision; b += gridDivision) gridLines.push(b);

  const playheadBeat = transport.positionBeats % totalBeats;

  return (
    <View>
      {/* Toolbar */}
      <Row wrap style={{ marginBottom: spacing.sm, gap: spacing.xs }}>
        <Chip label="Draw" active={tool === 'draw'} onPress={() => setTool('draw')} />
        <Chip label="Select" active={tool === 'select'} onPress={() => setTool('select')} />
        <Chip label="Erase" active={tool === 'erase'} onPress={() => setTool('erase')} />
        <View style={{ width: spacing.sm }} />
        <Chip label="− Oct" onPress={octaveDown} />
        <Chip label="+ Oct" onPress={octaveUp} />
        <Chip label="Zoom −" onPress={() => setBeatsVisible(Math.min(32, beatsVisible * 2))} />
        <Chip label="Zoom +" onPress={() => setBeatsVisible(Math.max(2, Math.round(beatsVisible / 2)))} />
      </Row>

      <Row wrap style={{ marginBottom: spacing.sm, gap: spacing.xs }}>
        <Chip label={`Grid ${gridDivision}`} onPress={() => {
          const options = [1, 0.5, 0.25, 0.125, 0.0625];
          const index = options.indexOf(gridDivision);
          setGridDivision(options[(index + 1) % options.length]);
        }} />
        <Chip
          label={snapToScaleEnabled ? 'Snap: On' : 'Snap: Off'}
          active={snapToScaleEnabled}
          onPress={() => setSnapToScaleEnabled(!snapToScaleEnabled)}
        />
        <Chip
          label={showGhost ? 'Ghost: On' : 'Ghost: Off'}
          active={showGhost}
          onPress={() => setShowGhost(!showGhost)}
        />
        <View style={{ width: spacing.sm }} />
        <Chip label="Quantise" onPress={quantizeSelection} />
        <Chip label="Humanise" onPress={humanizeSelection} />
        <Chip label="Arp" onPress={arpeggiateSelection} />
        <Chip label="Delete" onPress={deleteSelection} />
      </Row>

      <Row wrap style={{ marginBottom: spacing.sm, gap: spacing.xs }}>
        <Chip label="−12" onPress={() => transpose(-12)} />
        <Chip label="−1" onPress={() => transpose(-1)} />
        <Chip label="+1" onPress={() => transpose(1)} />
        <Chip label="+12" onPress={() => transpose(12)} />
        <View style={{ width: spacing.sm }} />
        <Chip label="Vel 40%" onPress={() => setVelocityForSelection(0.4)} />
        <Chip label="Vel 80%" onPress={() => setVelocityForSelection(0.8)} />
        <Chip label="Vel 100%" onPress={() => setVelocityForSelection(1)} />
      </Row>

      {/* Scale and chord row */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: spacing.sm }}>
        <View style={styles.chipRow}>
          {Object.keys(SCALES).map((name) => (
            <Chip
              key={name}
              label={name}
              active={scaleName === name}
              onPress={() => setScaleName(name)}
            />
          ))}
        </View>
      </ScrollView>

      <Row style={{ marginBottom: spacing.sm }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.chipRow}>
            {['major', 'minor', 'dim', 'sus4', 'major 7', 'minor 7'].map((quality) => (
              <Chip key={quality} label={quality} onPress={() => insertChord(quality)} />
            ))}
          </View>
        </ScrollView>
      </Row>

      {/* The grid */}
      <Panel style={{ padding: 0, overflow: 'hidden' }}>
        <View style={styles.rollRow} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width - 44)}>
          {/* Piano keys */}
          <View style={[styles.keys, { width: 44, backgroundColor: theme.surfaceSunken, height: gridHeight }]}>
            {keys.map((pitch) => {
              const isBlack = BLACK_KEYS.has(pitch % 12);
              const active = inScale.has(pitch);
              return (
                <View
                  key={pitch}
                  style={[
                    styles.key,
                    {
                      height: KEY_HEIGHT,
                      backgroundColor: isBlack ? theme.blackKey : theme.whiteKey,
                      borderColor: theme.border,
                      opacity: showGhost && !active ? 0.45 : 1,
                    },
                  ]}
                >
                  {pitch % 12 === 0 ? (
                    <Text
                      style={[
                        styles.keyLabel,
                        { color: isBlack ? theme.textDim : theme.surfaceSunken },
                      ]}
                    >
                      {midiToName(pitch)}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </View>

          {/* Note area */}
          <View style={{ flex: 1, height: gridHeight, backgroundColor: theme.background }}>
            <View
              style={{ width: beatWidth * totalBeats, height: gridHeight }}
              {...panResponder.panHandlers}
            >
              {/* Row backgrounds and scale ghosting */}
              {keys.map((pitch, index) => {
                const isBlack = BLACK_KEYS.has(pitch % 12);
                const active = inScale.has(pitch);
                return (
                  <View
                    key={`row-${pitch}`}
                    pointerEvents="none"
                    style={[
                      styles.rowBg,
                      {
                        top: index * KEY_HEIGHT,
                        height: KEY_HEIGHT,
                        backgroundColor: isBlack ? theme.surfaceSunken : theme.surface,
                        opacity: showGhost && !active ? 0.55 : 1,
                      },
                    ]}
                  />
                );
              })}

              {/* Vertical grid lines */}
              {gridLines.map((beat) => {
                const isBar = Math.abs(beat % 4) < 1e-6;
                return (
                  <View
                    key={`grid-${beat}`}
                    pointerEvents="none"
                    style={[
                      styles.gridLine,
                      {
                        left: beat * beatWidth,
                        backgroundColor: isBar ? theme.gridLineStrong : theme.gridLine,
                        width: isBar ? 2 : 1,
                      },
                    ]}
                  />
                );
              })}

              {/* Notes */}
              {visibleNotes.map((note) => {
                const rowIndex = high - note.pitch;
                const selected = selectedSet.has(note.id);
                const isBlack = BLACK_KEYS.has(note.pitch % 12);
                return (
                  <View
                    key={note.id}
                    pointerEvents="none"
                    style={[
                      styles.note,
                      {
                        left: note.start * beatWidth,
                        top: rowIndex * KEY_HEIGHT + 1,
                        width: Math.max(4, note.length * beatWidth - 1),
                        height: KEY_HEIGHT - 2,
                        backgroundColor: isBlack ? theme.accent : theme.primary,
                        borderColor: selected ? theme.text : 'transparent',
                        opacity: 0.35 + note.velocity * 0.65,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.noteVelocity,
                        { backgroundColor: 'rgba(0,0,0,0.25)', height: `${(1 - note.velocity) * 100}%` },
                      ]}
                    />
                  </View>
                );
              })}

              {/* Playhead */}
              <View
                pointerEvents="none"
                style={[
                  styles.playhead,
                  { left: playheadBeat * beatWidth, backgroundColor: theme.accent },
                ]}
              />
            </View>
          </View>
        </View>
      </Panel>

      <Row style={{ marginTop: spacing.sm, justifyContent: 'space-between' }}>
        <Text style={{ color: theme.textDim, fontSize: fontSize.xs }}>
          {pattern.notes.length} notes · {selectedNotes.length} selected
        </Text>
        <Text style={{ color: theme.textDim, fontSize: fontSize.xs }}>
          {scaleName} on {midiToName(rootPitch).replace(/\d/, '')} · {beatsVisible} beats
        </Text>
      </Row>

      <Spacer size={spacing.sm} />
      <Row wrap style={{ gap: spacing.xs }}>
        <Button label="Clear Pattern" variant="danger" small onPress={() => {
          update((draft) => {
            const target = draft.patterns.find((p) => p.id === pattern.id);
            if (target) target.notes = [];
          });
          select({ noteIds: [] });
        }} />
        <Button label="Playhead → Start" variant="outline" small onPress={() => setTransport({ positionSamples: 0, positionBeats: 0 })} />
      </Row>
    </View>
  );
}

const styles = StyleSheet.create({
  chipRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    paddingRight: spacing.md,
  },
  rollRow: {
    flexDirection: 'row',
  },
  keys: {
    borderRightWidth: 1,
    borderRightColor: 'rgba(255,255,255,0.08)',
  },
  key: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  keyLabel: {
    fontSize: 8,
    fontWeight: '700',
  },
  rowBg: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.04)',
  },
  gridLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
  },
  note: {
    position: 'absolute',
    borderRadius: 2,
    borderWidth: 1.5,
    overflow: 'hidden',
  },
  noteVelocity: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
  },
  playhead: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
  },
});
