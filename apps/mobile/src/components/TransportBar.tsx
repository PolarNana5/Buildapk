/**
 * Transport controls.
 *
 * Play, pause, stop, tempo, time signature, swing, snap, metronome and loop.
 * These write into the project settings, which the scheduler and the renderer
 * both read, so a tempo change takes effect on the next block.
 */

import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet, Modal } from 'react-native';

import { beatsPerBar, secondsPerBeat, type ProjectData } from '@kidz/core';

import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Meter, Row, Spacer, TextField } from './ui';

export function TransportBar() {
  const { theme, project, transport, update, play, pause, stop, setTransport, showToast } = useStore();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bpmText, setBpmText] = useState(String(project.settings.bpm));

  const settings = project.settings;
  const spb = secondsPerBeat(settings.bpm);
  const barLength = beatsPerBar(settings.timeSignatureNumerator, settings.timeSignatureDenominator);
  const bar = Math.floor(transport.positionBeats / barLength) + 1;
  const beat = Math.floor(transport.positionBeats % barLength) + 1;
  const tick = Math.floor((transport.positionBeats % 1) * 960);

  const setBpm = (value: number) => {
    const clamped = Math.max(20, Math.min(400, Math.round(value)));
    update((draft) => {
      draft.settings.bpm = clamped;
    });
  };

  const tapTempoRef = React.useRef<number[]>([]);

  /**
   * Tap tempo: averages the last four taps so the tempo follows the user's
   * finger instead of a fixed increment.
   */
  const tapTempo = () => {
    const now = Date.now();
    const taps = tapTempoRef.current.filter((t) => now - t < 3000);
    taps.push(now);
    if (taps.length > 5) taps.shift();
    tapTempoRef.current = taps;

    if (taps.length < 2) {
      showToast('Keep tapping to set the tempo.');
      return;
    }
    const intervals: number[] = [];
    for (let i = 1; i < taps.length; i++) intervals.push(taps[i] - taps[i - 1]);
    const average = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    if (average > 0) {
      setBpm(60000 / average);
      showToast(`Tempo set to ${Math.round(60000 / average)} BPM.`);
    }
  };

  return (
    <View style={[styles.bar, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      {/* Transport buttons */}
      <Row style={{ gap: spacing.xs }}>
        <Pressable
          testID="play-button"
          accessibilityRole="button"
          accessibilityLabel={transport.playing ? 'Pause' : 'Play'}
          accessibilityState={{ selected: transport.playing }}
          onPress={() => (transport.playing ? pause() : play())}
          style={[
            styles.transportButton,
            {
              backgroundColor: transport.playing ? theme.primary : theme.surfaceRaised,
              borderColor: transport.playing ? theme.primary : theme.border,
            },
          ]}
        >
          <Text style={[styles.transportIcon, { color: transport.playing ? '#0a0612' : theme.text }]}>
            {transport.playing ? '❚❚' : '▶'}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Stop"
          onPress={stop}
          style={[styles.transportButton, { backgroundColor: theme.surfaceRaised, borderColor: theme.border }]}
        >
          <Text style={[styles.transportIcon, { color: theme.text }]}>■</Text>
        </Pressable>
      </Row>

      {/* Position display */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Edit tempo"
        onPress={() => {
          setBpmText(String(settings.bpm));
          setSettingsOpen(true);
        }}
        style={[styles.display, { backgroundColor: theme.surfaceSunken, borderColor: theme.border }]}
      >
        <Text style={[styles.displayMain, { color: theme.text }]}>
          {bar}.{beat}.{tick.toString().padStart(3, '0')}
        </Text>
        <Text style={[styles.displaySub, { color: theme.primary }]}>{settings.bpm} BPM</Text>
      </Pressable>

      {/* Level meter */}
      <View style={styles.levelWrap}>
        <Meter level={transport.level} height={8} />
        <Text style={[styles.levelText, { color: theme.textDim }]}>
          {(spb * 1000).toFixed(0)} ms/beat
        </Text>
      </View>

      {/* Quick toggles */}
      <Row style={{ gap: 4 }}>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Metronome"
          accessibilityState={{ checked: settings.metronome }}
          onPress={() => update((draft) => { draft.settings.metronome = !draft.settings.metronome; })}
          style={[
            styles.toggleDot,
            {
              backgroundColor: settings.metronome ? theme.primaryDim : theme.surfaceRaised,
              borderColor: settings.metronome ? theme.primary : theme.border,
            },
          ]}
        >
          <Text style={[styles.toggleText, { color: settings.metronome ? theme.text : theme.textDim }]}>♪</Text>
        </Pressable>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Loop"
          accessibilityState={{ checked: settings.loop }}
          onPress={() => update((draft) => { draft.settings.loop = !draft.settings.loop; })}
          style={[
            styles.toggleDot,
            {
              backgroundColor: settings.loop ? theme.primaryDim : theme.surfaceRaised,
              borderColor: settings.loop ? theme.primary : theme.border,
            },
          ]}
        >
          <Text style={[styles.toggleText, { color: settings.loop ? theme.text : theme.textDim }]}>↻</Text>
        </Pressable>
      </Row>

      {/* Tempo / signature modal */}
      <Modal visible={settingsOpen} animationType="slide" transparent onRequestClose={() => setSettingsOpen(false)}>
        <View style={[styles.modalBackdrop, { backgroundColor: 'rgba(3,2,6,0.85)' }]}>
          <View style={[styles.modal, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.modalTitle, { color: theme.text }]}>Tempo & Time</Text>

            <Spacer size={spacing.md} />
            <TextField
              label="BPM"
              value={bpmText}
              onChangeText={setBpmText}
              keyboardType="number-pad"
            />
            <Row style={{ gap: spacing.xs, marginTop: spacing.sm }}>
              <Button label="−1" variant="outline" small onPress={() => { setBpm(settings.bpm - 1); setBpmText(String(settings.bpm - 1)); }} />
              <Button label="+1" variant="outline" small onPress={() => { setBpm(settings.bpm + 1); setBpmText(String(settings.bpm + 1)); }} />
              <Button label="Tap" variant="outline" small onPress={tapTempo} />
            </Row>

            <Spacer size={spacing.md} />
            <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, marginBottom: spacing.xs }}>
              Time signature
            </Text>
            <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
              {[[4, 4], [3, 4], [6, 8], [7, 8], [5, 4], [12, 8]].map(([n, d]) => (
                <Chip
                  key={`${n}/${d}`}
                  label={`${n}/${d}`}
                  active={settings.timeSignatureNumerator === n && settings.timeSignatureDenominator === d}
                  onPress={() =>
                    update((draft) => {
                      draft.settings.timeSignatureNumerator = n;
                      draft.settings.timeSignatureDenominator = d;
                    })
                  }
                />
              ))}
            </Row>

            <Spacer size={spacing.md} />
            <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, marginBottom: spacing.xs }}>
              Swing {Math.round(settings.swing * 100)}%
            </Text>
            <Row style={{ gap: spacing.xs }}>
              {[0, 0.15, 0.3, 0.45, 0.6].map((value) => (
                <Chip
                  key={value}
                  label={`${Math.round(value * 100)}%`}
                  active={Math.abs(settings.swing - value) < 0.01}
                  onPress={() => update((draft) => { draft.settings.swing = value; })}
                />
              ))}
            </Row>

            <Spacer size={spacing.md} />
            <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, marginBottom: spacing.xs }}>
              Snap / grid
            </Text>
            <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
              {[1, 0.5, 0.25, 0.125, 0.0625].map((value) => (
                <Chip
                  key={value}
                  label={value === 1 ? '1/4' : value === 0.5 ? '1/8' : value === 0.25 ? '1/16' : value === 0.125 ? '1/32' : '1/64'}
                  active={Math.abs(settings.snap - value) < 1e-6}
                  onPress={() => update((draft) => { draft.settings.snap = value; })}
                />
              ))}
            </Row>

            <Spacer size={spacing.lg} />
            <Row style={{ gap: spacing.sm }}>
              <Button label="Cancel" variant="outline" style={{ flex: 1 }} onPress={() => setSettingsOpen(false)} />
              <Button
                label="Apply"
                variant="primary"
                style={{ flex: 1 }}
                onPress={() => {
                  const parsed = parseFloat(bpmText);
                  if (Number.isFinite(parsed)) setBpm(parsed);
                  setSettingsOpen(false);
                }}
              />
            </Row>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderTopWidth: 1,
  },
  transportButton: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transportIcon: {
    fontSize: 16,
    fontWeight: '800',
  },
  display: {
    paddingHorizontal: spacing.md,
    paddingVertical: 4,
    borderRadius: radius.md,
    borderWidth: 1,
    minWidth: 92,
    alignItems: 'center',
  },
  displayMain: {
    fontSize: fontSize.md,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  displaySub: {
    fontSize: 9,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  levelWrap: {
    flex: 1,
    gap: 2,
  },
  levelText: {
    fontSize: 8,
    textAlign: 'right',
  },
  toggleDot: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleText: {
    fontSize: 13,
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modal: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  modalTitle: {
    fontSize: fontSize.xl,
    fontWeight: '800',
  },
});
