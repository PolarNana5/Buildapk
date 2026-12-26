/**
 * Playlist / arrangement view.
 *
 * A grid of bars where clips are placed, dragged and trimmed. Each cell holds
 * a pattern clip; the renderer reads exactly this data to build the timeline.
 */

import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Modal } from 'react-native';

import {
  beatsPerBar,
  patternLength,
  placeClip,
  moveClip,
  removeClip,
  songLength,
} from '@kidz/core';

import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Panel, Row, Spacer } from './ui';

const ROW_HEIGHT = 46;
const MIN_BAR_WIDTH = 44;
const RULER_HEIGHT = 22;

export function Playlist() {
  const { theme, project, update, showToast, transport, select } = useStore();
  const [barWidth, setBarWidth] = useState(MIN_BAR_WIDTH);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerTrack, setPickerTrack] = useState<string | null>(null);
  const [pickerBar, setPickerBar] = useState(0);
  const [selectedClip, setSelectedClip] = useState<string | null>(null);

  const barLength = beatsPerBar(
    project.settings.timeSignatureNumerator,
    project.settings.timeSignatureDenominator,
  );

  const totalBars = useMemo(() => {
    const bySong = Math.ceil(songLength(project) / barLength);
    return Math.max(project.lengthBars, bySong, 8);
  }, [project, barLength]);

  const totalWidth = totalBars * barWidth;

  const openPicker = (trackId: string, bar: number) => {
    if (project.patterns.length === 0) {
      showToast('Create a pattern first.');
      return;
    }
    setPickerTrack(trackId);
    setPickerBar(bar);
    setPickerOpen(true);
  };

  const placeAt = (patternId: string) => {
    if (!pickerTrack) return;
    update((draft) => {
      const result = placeClip(draft, pickerTrack, patternId, pickerBar, 1);
      Object.assign(draft, result.project);
    });
    setPickerOpen(false);
    showToast('Clip placed.');
  };

  /** Moves a clip by whole bars using the arrows in the selection bar. */
  const nudgeClip = (clipId: string, bars: number) => {
    update((draft) => {
      const clip = draft.playlist.find((c) => c.id === clipId);
      if (!clip) return;
      const currentBar = Math.round(clip.startBeat / barLength);
      const result = moveClip(draft, clipId, Math.max(0, currentBar + bars));
      Object.assign(draft, result);
    });
  };

  const deleteClip = (clipId: string) => {
    update((draft) => {
      const result = removeClip(draft, clipId);
      Object.assign(draft, result);
    });
    setSelectedClip(null);
  };

  const resizeClip = (clipId: string, repeats: number) => {
    update((draft) => {
      const clip = draft.playlist.find((c) => c.id === clipId);
      if (clip) clip.repeats = Math.max(1, Math.min(64, repeats));
    });
  };

  const playheadBar = Math.floor((transport.positionBeats / barLength) * 1000) / 1000;

  return (
    <View>
      <Row style={{ justifyContent: 'space-between', marginBottom: spacing.sm }}>
        <Text style={{ color: theme.text, fontSize: fontSize.lg, fontWeight: '700' }}>
          Playlist
        </Text>
        <Row style={{ gap: spacing.xs }}>
          <Chip label="Zoom −" onPress={() => setBarWidth(Math.max(28, barWidth - 8))} />
          <Chip label="Zoom +" onPress={() => setBarWidth(Math.min(140, barWidth + 8))} />
        </Row>
      </Row>

      <Panel style={{ padding: 0, overflow: 'hidden' }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={{ width: totalWidth + 92 }}>
            {/* Ruler */}
            <View style={[styles.ruler, { height: RULER_HEIGHT }]}>
              <View style={{ width: 92 }} />
              {Array.from({ length: totalBars }, (_, bar) => (
                <View
                  key={bar}
                  style={[
                    styles.rulerCell,
                    {
                      width: barWidth,
                      borderLeftColor: theme.border,
                      backgroundColor: bar % 4 === 0 ? theme.surfaceRaised : 'transparent',
                    },
                  ]}
                >
                  <Text style={[styles.rulerText, { color: theme.textDim }]}>{bar + 1}</Text>
                </View>
              ))}
            </View>

            {/* Tracks */}
            {project.tracks.map((track) => {
              const clips = project.playlist.filter((c) => c.trackId === track.id);
              return (
                <View key={track.id} style={[styles.trackRow, { height: ROW_HEIGHT }]}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => select({ trackId: track.id })}
                    style={[
                      styles.trackLabel,
                      {
                        width: 92,
                        backgroundColor: theme.surfaceSunken,
                        borderLeftColor: track.color,
                      },
                    ]}
                  >
                    <Text style={[styles.trackName, { color: theme.text }]} numberOfLines={1}>
                      {track.name}
                    </Text>
                  </Pressable>

                  <View style={{ width: totalWidth, position: 'relative' }}>
                    {/* Bar grid */}
                    {Array.from({ length: totalBars }, (_, bar) => (
                      <Pressable
                        key={bar}
                        accessibilityRole="button"
                        accessibilityLabel={`Place pattern at bar ${bar + 1}`}
                        onPress={() => openPicker(track.id, bar)}
                        style={[
                          styles.barCell,
                          {
                            left: bar * barWidth,
                            width: barWidth,
                            borderLeftColor: theme.gridLine,
                            backgroundColor: bar % 4 === 0 ? 'rgba(255,255,255,0.02)' : 'transparent',
                          },
                        ]}
                      />
                    ))}

                    {/* Clips */}
                    {clips.map((clip) => {
                      const pattern = project.patterns.find((p) => p.id === clip.patternId);
                      const clipBeats = pattern ? patternLength(pattern) * clip.repeats : barLength;
                      const clipBars = clipBeats / barLength;
                      const isSelected = selectedClip === clip.id;
                      return (
                        <Pressable
                          key={clip.id}
                          accessibilityRole="button"
                          accessibilityState={{ selected: isSelected }}
                          onPress={() => setSelectedClip(isSelected ? null : clip.id)}
                          onLongPress={() => deleteClip(clip.id)}
                          style={[
                            styles.clip,
                            {
                              left: (clip.startBeat / barLength) * barWidth + 1,
                              width: Math.max(barWidth * 0.6, clipBars * barWidth - 2),
                              backgroundColor: (pattern?.color ?? track.color) + '33',
                              borderColor: pattern?.color ?? track.color,
                            },
                          ]}
                        >
                          <Text style={[styles.clipName, { color: theme.text }]} numberOfLines={1}>
                            {pattern?.name ?? 'Missing'}
                          </Text>
                          <Text style={[styles.clipMeta, { color: theme.textMuted }]}>
                            {clip.repeats}× · {clipBars.toFixed(1)} bars
                          </Text>
                        </Pressable>
                      );
                    })}

                    {/* Playhead */}
                    <View
                      pointerEvents="none"
                      style={[
                        styles.playhead,
                        { left: playheadBar * barWidth, backgroundColor: theme.accent },
                      ]}
                    />
                  </View>
                </View>
              );
            })}

            {project.tracks.length === 0 ? (
              <View style={{ padding: spacing.xl }}>
                <Text style={{ color: theme.textMuted, textAlign: 'center' }}>
                  Add a track on the Studio screen to start arranging.
                </Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </Panel>

      {/* Clip inspector */}
      {selectedClip ? (
        <Panel title="Clip">
          {(() => {
            const clip = project.playlist.find((c) => c.id === selectedClip);
            if (!clip) return null;
            const pattern = project.patterns.find((p) => p.id === clip.patternId);
            return (
              <View>
                <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700' }}>
                  {pattern?.name ?? 'Missing pattern'}
                </Text>
                <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginTop: 2 }}>
                  Bar {Math.round(clip.startBeat / barLength) + 1} · {clip.repeats} repeat
                  {clip.repeats > 1 ? 's' : ''}
                </Text>
                <Spacer size={spacing.sm} />
                <Row wrap style={{ gap: spacing.xs }}>
                  <Button label="◀ Bar" variant="outline" small onPress={() => nudgeClip(clip.id, -1)} />
                  <Button label="Bar ▶" variant="outline" small onPress={() => nudgeClip(clip.id, 1)} />
                  <Button label="Repeat −" variant="outline" small onPress={() => resizeClip(clip.id, clip.repeats - 1)} />
                  <Button label="Repeat +" variant="outline" small onPress={() => resizeClip(clip.id, clip.repeats + 1)} />
                  <Button label="Delete" variant="danger" small onPress={() => deleteClip(clip.id)} />
                </Row>
              </View>
            );
          })()}
        </Panel>
      ) : null}

      <Panel title="Song Length">
        <Row style={{ gap: spacing.xs, alignItems: 'center' }}>
          <Button
            label="− Bar"
            variant="outline"
            small
            onPress={() => update((draft) => { draft.lengthBars = Math.max(1, draft.lengthBars - 1); })}
          />
          <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700', minWidth: 70, textAlign: 'center' }}>
            {project.lengthBars} bars
          </Text>
          <Button
            label="+ Bar"
            variant="outline"
            small
            onPress={() => update((draft) => { draft.lengthBars = Math.min(256, draft.lengthBars + 1); })}
          />
          <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginLeft: 'auto' }}>
            {songLength(project).toFixed(0)} beats
          </Text>
        </Row>
      </Panel>

      {/* Pattern picker */}
      <Modal visible={pickerOpen} animationType="slide" transparent onRequestClose={() => setPickerOpen(false)}>
        <View style={[styles.modalBackdrop, { backgroundColor: 'rgba(3,2,6,0.85)' }]}>
          <View style={[styles.modal, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Row style={{ justifyContent: 'space-between', marginBottom: spacing.md }}>
              <Text style={{ color: theme.text, fontSize: fontSize.xl, fontWeight: '800' }}>
                Place at bar {pickerBar + 1}
              </Text>
              <Button label="Cancel" variant="outline" small onPress={() => setPickerOpen(false)} />
            </Row>
            <ScrollView>
              {project.patterns.map((pattern) => (
                <Pressable
                  key={pattern.id}
                  accessibilityRole="button"
                  onPress={() => placeAt(pattern.id)}
                  style={({ pressed }) => [
                    styles.pickerRow,
                    {
                      backgroundColor: pressed ? theme.surfaceRaised : theme.surfaceSunken,
                      borderColor: theme.border,
                    },
                  ]}
                >
                  <View style={[styles.pickerDot, { backgroundColor: pattern.color }]} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700' }}>
                      {pattern.name}
                    </Text>
                    <Text style={{ color: theme.textDim, fontSize: fontSize.xs }}>
                      {pattern.lengthBeats} beats · {pattern.notes.length} notes ·{' '}
                      {pattern.lanes.reduce((sum, l) => sum + l.steps.filter((s) => s.velocity > 0).length, 0)} hits
                    </Text>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  ruler: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.08)',
  },
  rulerCell: {
    borderLeftWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rulerText: {
    fontSize: 9,
    fontVariant: ['tabular-nums'],
  },
  trackRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.05)',
  },
  trackLabel: {
    borderLeftWidth: 3,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  trackName: {
    fontSize: fontSize.sm,
    fontWeight: '700',
  },
  barCell: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderLeftWidth: 1,
  },
  clip: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    paddingHorizontal: 5,
    justifyContent: 'center',
  },
  clipName: {
    fontSize: fontSize.xs,
    fontWeight: '800',
  },
  clipMeta: {
    fontSize: 8,
  },
  playhead: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    opacity: 0.8,
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modal: {
    height: '70%',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.sm,
  },
  pickerDot: {
    width: 6,
    height: 32,
    borderRadius: 3,
  },
});
