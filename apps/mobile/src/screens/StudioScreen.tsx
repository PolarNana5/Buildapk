/**
 * Main Studio screen.
 *
 * The multitrack view: track list with per-track controls, the active editor
 * (piano roll or drum sequencer) and the transport. This is the screen the
 * producer spends most of their time in.
 */

import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Modal } from 'react-native';

import {
  addPattern,
  addTrack,
  ensureLanes,
  removeTrack,
  duplicateTrack,
  type TrackData,
} from '@kidz/core';

import { getPluginCatalogue } from '../audio/engine';
import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, EmptyState, Panel, Row, ScreenBody, SectionTitle, Spacer, TextField } from '../components/ui';
import { PianoRoll } from '../components/PianoRoll';
import { DrumSequencer, DEFAULT_KIT } from '../components/DrumSequencer';

export function StudioScreen() {
  const { theme, project, currentPattern, currentTrack, selection, select, update, showToast, undo, redo, canUndo, canRedo } = useStore();
  const [newTrackOpen, setNewTrackOpen] = useState(false);
  const [trackName, setTrackName] = useState('');
  const [trackKind, setTrackKind] = useState<'instrument' | 'drum' | 'audio' | 'vocal'>('instrument');
  const [instrumentId, setInstrumentId] = useState('kidz.analog-synth');
  const [patternName, setPatternName] = useState('');
  const [renameTrackId, setRenameTrackId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const instruments = useMemo(
    () => getPluginCatalogue().filter((p) => p.isInstrument),
    [],
  );

  const isDrumPattern = currentTrack?.kind === 'drum';

  const createTrack = () => {
    const name = trackName.trim() || `Track ${project.tracks.length + 1}`;
    update((draft) => {
      const result = addTrack(
        draft,
        name,
        trackKind,
        trackKind === 'audio' || trackKind === 'vocal' ? null : instrumentId,
      );
      Object.assign(draft, result.project);
      select({ trackId: result.trackId });
    });
    setNewTrackOpen(false);
    setTrackName('');
    showToast(`${name} added.`);
  };

  const createNewPattern = () => {
    const name = patternName.trim() || `Pattern ${project.patterns.length + 1}`;
    const barBeats = (project.settings.timeSignatureNumerator * 4) / project.settings.timeSignatureDenominator;
    update((draft) => {
      const result = addPattern(draft, name, Math.max(4, barBeats));
      Object.assign(draft, result.project);
      select({ patternId: result.pattern.id });
    });
    setPatternName('');
    showToast(`${name} created.`);
  };

  /** Ensures the selected pattern has drum lanes when it is a drum track. */
  const ensureDrumLanes = () => {
    if (!currentPattern) return;
    update((draft) => {
      const target = draft.patterns.find((p) => p.id === currentPattern.id);
      if (target) Object.assign(target, ensureLanes(target, DEFAULT_KIT.length, 16));
    });
  };

  const renameTrack = () => {
    if (!renameTrackId) return;
    const name = renameValue.trim();
    if (!name) return;
    update((draft) => {
      const target = draft.tracks.find((t) => t.id === renameTrackId);
      if (target) target.name = name;
    });
    setRenameTrackId(null);
  };

  return (
    <ScreenBody>
      {/* Track list */}
      <SectionTitle
        right={
          <Row style={{ gap: spacing.xs }}>
            <Button label="Undo" variant="outline" small onPress={undo} disabled={!canUndo} testID="undo" />
            <Button label="Redo" variant="outline" small onPress={redo} disabled={!canRedo} testID="redo" />
          </Row>
        }
      >
        Tracks
      </SectionTitle>

      {project.tracks.length === 0 ? (
        <Panel>
          <EmptyState
            title="No tracks yet"
            hint="Add an instrument track, pick a synth, then open the piano roll to write a melody."
            action={<Button label="Add Track" variant="primary" onPress={() => setNewTrackOpen(true)} testID="add-track" />}
          />
        </Panel>
      ) : (
        <View>
          {project.tracks.map((track) => (
            <TrackRow
              key={track.id}
              track={track}
              active={selection.trackId === track.id}
              onSelect={() => {
                select({
                  trackId: track.id,
                  patternId: track.patternIds[0] ?? currentPattern?.id ?? null,
                });
                if (track.kind === 'drum' && currentPattern) ensureDrumLanes();
              }}
              onRename={() => {
                setRenameTrackId(track.id);
                setRenameValue(track.name);
              }}
              onDuplicate={() =>
                update((draft) => {
                  Object.assign(draft, duplicateTrack(draft, track.id));
                })
              }
              onDelete={() => {
                update((draft) => {
                  Object.assign(draft, removeTrack(draft, track.id));
                });
                showToast(`${track.name} removed.`);
              }}
            />
          ))}
          <Spacer size={spacing.sm} />
          <Button label="+ Add Track" variant="outline" onPress={() => setNewTrackOpen(true)} testID="add-track" />
        </View>
      )}

      {/* Pattern bar */}
      <Spacer size={spacing.lg} />
      <SectionTitle
        right={
          <Row style={{ gap: spacing.xs }}>
            <Button
              label="Drums"
              variant={isDrumPattern ? 'primary' : 'outline'}
              small
              onPress={() => {
                if (isDrumPattern || !currentPattern) return;
                ensureDrumLanes();
              }}
            />
            <Button label="New" variant="outline" small onPress={createNewPattern} />
          </Row>
        }
      >
        Patterns
      </SectionTitle>

      {project.patterns.length === 0 ? (
        <Panel>
          <EmptyState
            title="No patterns yet"
            hint="A pattern holds the notes and drum steps. Create one to start writing."
            action={<Button label="New Pattern" variant="primary" onPress={createNewPattern} />}
          />
        </Panel>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <Row style={{ gap: spacing.xs, paddingRight: spacing.md }}>
            {project.patterns.map((pattern) => (
              <Chip
                key={pattern.id}
                label={pattern.name}
                active={selection.patternId === pattern.id}
                onPress={() => select({ patternId: pattern.id })}
              />
            ))}
          </Row>
        </ScrollView>
      )}

      {/* Editor */}
      <Spacer size={spacing.lg} />
      {currentPattern ? (
        <Panel>
          <Row style={{ justifyContent: 'space-between', marginBottom: spacing.sm }}>
            <Text style={{ color: theme.text, fontSize: fontSize.lg, fontWeight: '700' }}>
              {currentPattern.name}
            </Text>
            <Text style={{ color: theme.textDim, fontSize: fontSize.xs }}>
              {currentPattern.notes.length} notes ·{' '}
              {currentPattern.lanes.reduce(
                (sum, l) => sum + l.steps.filter((s) => s.velocity > 0).length,
                0,
              )}{' '}
              hits
            </Text>
          </Row>
          {isDrumPattern ? (
            <DrumSequencer pattern={currentPattern} />
          ) : (
            <PianoRoll pattern={currentPattern} />
          )}
        </Panel>
      ) : null}

      {/* New track modal */}
      <Modal visible={newTrackOpen} animationType="slide" transparent onRequestClose={() => setNewTrackOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modal, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={{ color: theme.text, fontSize: fontSize.xl, fontWeight: '800' }}>
              New Track
            </Text>
            <Spacer size={spacing.md} />
            <TextField
              label="Name"
              value={trackName}
              onChangeText={setTrackName}
              placeholder="My Track"
            />
            <Spacer size={spacing.md} />
            <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, marginBottom: spacing.xs }}>
              Type
            </Text>
            <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
              {(['instrument', 'drum', 'audio', 'vocal'] as const).map((kind) => (
                <Chip key={kind} label={kind} active={trackKind === kind} onPress={() => setTrackKind(kind)} />
              ))}
            </Row>

            {trackKind === 'instrument' || trackKind === 'drum' ? (
              <>
                <Spacer size={spacing.md} />
                <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, marginBottom: spacing.xs }}>
                  Instrument
                </Text>
                <ScrollView style={{ maxHeight: 220 }}>
                  {instruments.map((instrument) => (
                    <Pressable
                      key={instrument.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: instrumentId === instrument.id }}
                      onPress={() => setInstrumentId(instrument.id)}
                      style={[
                        styles.instrumentRow,
                        {
                          backgroundColor: instrumentId === instrument.id ? theme.surfaceRaised : theme.surfaceSunken,
                          borderColor: instrumentId === instrument.id ? theme.primary : theme.border,
                        },
                      ]}
                    >
                      <View style={[styles.instrumentDot, { backgroundColor: instrument.ui?.accent ?? theme.primary }]} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.text, fontSize: fontSize.sm, fontWeight: '700' }}>
                          {instrument.name}
                        </Text>
                        <Text style={{ color: theme.textDim, fontSize: 9 }} numberOfLines={1}>
                          {instrument.description}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                </ScrollView>
              </>
            ) : null}

            <Spacer size={spacing.lg} />
            <Row style={{ gap: spacing.sm }}>
              <Button label="Cancel" variant="outline" style={{ flex: 1 }} onPress={() => setNewTrackOpen(false)} />
              <Button label="Create" variant="primary" style={{ flex: 1 }} onPress={createTrack} />
            </Row>
          </View>
        </View>
      </Modal>

      {/* Rename modal */}
      <Modal visible={renameTrackId !== null} animationType="fade" transparent onRequestClose={() => setRenameTrackId(null)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modal, { backgroundColor: theme.surface, borderColor: theme.border, maxWidth: 420, alignSelf: 'center', width: '88%' }]}>
            <Text style={{ color: theme.text, fontSize: fontSize.lg, fontWeight: '800' }}>Rename Track</Text>
            <Spacer size={spacing.md} />
            <TextField value={renameValue} onChangeText={setRenameValue} autoFocus />
            <Spacer size={spacing.md} />
            <Row style={{ gap: spacing.sm }}>
              <Button label="Cancel" variant="outline" style={{ flex: 1 }} onPress={() => setRenameTrackId(null)} />
              <Button label="Save" variant="primary" style={{ flex: 1 }} onPress={renameTrack} />
            </Row>
          </View>
        </View>
      </Modal>
    </ScreenBody>
  );
}

function TrackRow({
  track,
  active,
  onSelect,
  onRename,
  onDuplicate,
  onDelete,
}: {
  track: TrackData;
  active: boolean;
  onSelect: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { theme, update } = useStore();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <View
      style={[
        styles.trackRow,
        {
          backgroundColor: active ? theme.surfaceRaised : theme.surface,
          borderColor: active ? track.color : theme.border,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={onSelect}
        style={styles.trackMain}
      >
        <View style={[styles.trackSwatch, { backgroundColor: track.color }]} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700' }} numberOfLines={1}>
            {track.name}
          </Text>
          <Text style={{ color: theme.textDim, fontSize: fontSize.xs }} numberOfLines={1}>
            {track.kind}
            {track.instrumentId ? ` · ${track.instrumentId.replace('kidz.', '')}` : ''}
            {` · ${track.inserts.length} inserts`}
          </Text>
        </View>
      </Pressable>

      <View style={styles.trackControls}>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={`${track.name} mute`}
          accessibilityState={{ checked: track.muted }}
          onPress={() =>
            update((draft) => {
              const target = draft.tracks.find((t) => t.id === track.id);
              if (target) target.muted = !target.muted;
            })
          }
          style={[
            styles.smallButton,
            {
              backgroundColor: track.muted ? theme.danger : theme.surfaceSunken,
              borderColor: track.muted ? theme.danger : theme.border,
            },
          ]}
        >
          <Text style={{ color: track.muted ? '#1a0606' : theme.textMuted, fontSize: 10, fontWeight: '800' }}>
            M
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={`${track.name} solo`}
          accessibilityState={{ checked: track.solo }}
          onPress={() =>
            update((draft) => {
              const target = draft.tracks.find((t) => t.id === track.id);
              if (target) target.solo = !target.solo;
            })
          }
          style={[
            styles.smallButton,
            {
              backgroundColor: track.solo ? theme.warning : theme.surfaceSunken,
              borderColor: track.solo ? theme.warning : theme.border,
            },
          ]}
        >
          <Text style={{ color: track.solo ? '#1a1206' : theme.textMuted, fontSize: 10, fontWeight: '800' }}>
            S
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${track.name} options`}
          onPress={() => setMenuOpen(!menuOpen)}
          style={[styles.smallButton, { borderColor: theme.border, backgroundColor: theme.surfaceSunken }]}
        >
          <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: '800' }}>⋯</Text>
        </Pressable>
      </View>

      {menuOpen ? (
        <View style={[styles.menu, { backgroundColor: theme.surfaceSunken, borderColor: theme.border }]}>
          <Pressable accessibilityRole="button" onPress={() => { setMenuOpen(false); onRename(); }} style={styles.menuItem}>
            <Text style={{ color: theme.text, fontSize: fontSize.sm }}>Rename</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => { setMenuOpen(false); onDuplicate(); }} style={styles.menuItem}>
            <Text style={{ color: theme.text, fontSize: fontSize.sm }}>Duplicate</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => { setMenuOpen(false); onDelete(); }} style={styles.menuItem}>
            <Text style={{ color: theme.danger, fontSize: fontSize.sm }}>Delete</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radius.lg,
    marginBottom: spacing.sm,
    overflow: 'hidden',
  },
  trackMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
  },
  trackSwatch: {
    width: 5,
    height: 34,
    borderRadius: 3,
  },
  trackControls: {
    flexDirection: 'row',
    gap: 3,
    paddingRight: spacing.sm,
  },
  smallButton: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menu: {
    position: 'absolute',
    right: spacing.sm,
    top: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    paddingVertical: spacing.xs,
    minWidth: 130,
    zIndex: 20,
    elevation: 6,
  },
  menuItem: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(3,2,6,0.85)',
    justifyContent: 'flex-end',
  },
  modal: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  instrumentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.xs,
  },
  instrumentDot: {
    width: 5,
    height: 28,
    borderRadius: 3,
  },
});
