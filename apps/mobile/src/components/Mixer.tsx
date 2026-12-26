/**
 * Mixer and Mastering.
 *
 * A channel strip per track with a real fader, pan, mute, solo, send and the
 * insert rack. The master strip carries the master chain and the master fader.
 * Every value here is read by the engine when it rebuilds the strips.
 */

import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Modal } from 'react-native';

import { getPluginDefinition } from '../audio/engine';
import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Fader, Meter, Panel, Row, Spacer } from './ui';
import { PluginRack } from './PluginRack';

function PanKnob({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const { theme } = useStore();
  return (
    <Pressable
      accessibilityRole="adjustable"
      accessibilityLabel="pan"
      accessibilityValue={{ min: -1, max: 1, now: value }}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(e) => {
        // Map the touch position across the control to -1..1
        const x = e.nativeEvent.locationX;
        onChange(Math.max(-1, Math.min(1, (x / 100) * 2 - 1)));
      }}
      style={[styles.panTrack, { backgroundColor: theme.surfaceSunken, borderColor: theme.border }]}
    >
      <View style={[styles.panFill, { left: `${((value + 1) / 2) * 100}%`, backgroundColor: theme.primary }]} />
      <Text style={[styles.panText, { color: theme.textDim }]}>
        {value < -0.05 ? `L${Math.round(-value * 100)}` : value > 0.05 ? `R${Math.round(value * 100)}` : 'C'}
      </Text>
    </Pressable>
  );
}

function ChannelStrip({
  trackId,
  index,
  isMaster,
}: {
  trackId: string | null;
  index: number;
  isMaster?: boolean;
}) {
  const { theme, project, currentTrack, update, transport, select } = useStore();
  const [rackOpen, setRackOpen] = useState(false);

  const track = trackId ? project.tracks.find((t) => t.id === trackId) : undefined;
  const name = isMaster ? 'MASTER' : (track?.name ?? 'Track');
  const inserts = isMaster ? project.settings.masterInserts : (track?.inserts ?? []);
  const volumeDb = isMaster ? project.settings.masterVolumeDb : (track?.volumeDb ?? 0);
  const pan = isMaster ? 0 : (track?.pan ?? 0);
  const muted = isMaster ? false : (track?.muted ?? false);
  const solo = isMaster ? false : (track?.solo ?? false);
  const sendLevel = isMaster ? 0 : (track?.sendLevel ?? 0);
  const color = isMaster ? theme.accent : (track?.color ?? theme.primary);

  const patch = (changes: Record<string, unknown>) => {
    update((draft) => {
      if (isMaster) {
        Object.assign(draft.settings, changes);
        return;
      }
      const target = draft.tracks.find((t) => t.id === trackId);
      if (target) Object.assign(target, changes);
    });
  };

  const level = isMaster ? transport.level : 0;

  return (
    <View
      style={[
        styles.strip,
        {
          backgroundColor: theme.surface,
          borderColor: currentTrack?.id === trackId && !isMaster ? color : theme.border,
        },
      ]}
    >
      <View style={[styles.stripHeader, { backgroundColor: color }]}>
        <Text style={styles.stripName} numberOfLines={1}>
          {name}
        </Text>
      </View>

      <View style={styles.stripBody}>
        <View style={styles.stripMeters}>
          <Meter level={level} vertical height={130} />
          <Meter level={level * 0.92} vertical height={130} />
        </View>

        <Fader
          value={volumeDb}
          min={-60}
          max={12}
          height={130}
          label="VOL"
          testID={`fader-${index}`}
          onChange={(v) => patch({ volumeDb: v })}
        />
      </View>

      <View style={styles.stripControls}>
        <PanKnob value={pan} onChange={(v) => !isMaster && patch({ pan: v })} />

        <View style={styles.stripButtons}>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel={`${name} mute`}
            accessibilityState={{ checked: muted }}
            onPress={() => !isMaster && patch({ muted: !muted })}
            style={[
              styles.stripButton,
              {
                backgroundColor: muted ? theme.danger : theme.surfaceSunken,
                borderColor: muted ? theme.danger : theme.border,
              },
            ]}
          >
            <Text style={[styles.stripButtonText, { color: muted ? '#1a0606' : theme.textMuted }]}>M</Text>
          </Pressable>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel={`${name} solo`}
            accessibilityState={{ checked: solo }}
            onPress={() => !isMaster && patch({ solo: !solo })}
            style={[
              styles.stripButton,
              {
                backgroundColor: solo ? theme.warning : theme.surfaceSunken,
                borderColor: solo ? theme.warning : theme.border,
              },
            ]}
          >
            <Text style={[styles.stripButtonText, { color: solo ? '#1a1206' : theme.textMuted }]}>S</Text>
          </Pressable>
        </View>

        {!isMaster ? (
          <View style={styles.sendRow}>
            <Text style={[styles.sendLabel, { color: theme.textDim }]}>SEND</Text>
            <Pressable
              accessibilityRole="adjustable"
              accessibilityLabel={`${name} send level`}
              accessibilityValue={{ min: 0, max: 1, now: sendLevel }}
              onStartShouldSetResponder={() => true}
              onResponderGrant={(e) => patch({ sendLevel: Math.max(0, Math.min(1, e.nativeEvent.locationX / 60)) })}
              style={[styles.sendTrack, { backgroundColor: theme.surfaceSunken, borderColor: theme.border }]}
            >
              <View
                style={[
                  styles.sendFill,
                  { width: `${sendLevel * 100}%`, backgroundColor: theme.primaryDim },
                ]}
              />
            </Pressable>
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (!isMaster && trackId) select({ trackId });
            setRackOpen(true);
          }}
          style={[styles.rackButton, { borderColor: theme.border, backgroundColor: theme.surfaceRaised }]}
        >
          <Text style={[styles.rackButtonText, { color: theme.textMuted }]} numberOfLines={1}>
            {inserts.length > 0
              ? `${inserts.length} insert${inserts.length > 1 ? 's' : ''}`
              : 'Add inserts'}
          </Text>
        </Pressable>
      </View>

      <Modal visible={rackOpen} animationType="slide" transparent onRequestClose={() => setRackOpen(false)}>
        <View style={[styles.modalBackdrop, { backgroundColor: 'rgba(3,2,6,0.85)' }]}>
          <View style={[styles.modal, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Row style={{ justifyContent: 'space-between', marginBottom: spacing.md }}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>
                {isMaster ? 'Master Chain' : `${name} Inserts`}
              </Text>
              <Button label="Done" variant="primary" small onPress={() => setRackOpen(false)} />
            </Row>
            <ScrollView style={{ maxHeight: 560 }}>
              <PluginRack target={isMaster ? 'master' : 'track'} />
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

export function Mixer() {
  const { theme, project, transport, setTransport, update, showToast } = useStore();
  const [view, setView] = useState<'mixer' | 'master'>('mixer');

  const peakDb = useMemo(() => {
    const level = Math.max(transport.level, 1e-6);
    return 20 * Math.log10(level);
  }, [transport.level]);

  const anySolo = project.tracks.some((t) => t.solo);

  return (
    <View>
      <Row style={{ justifyContent: 'space-between', marginBottom: spacing.sm }}>
        <Row style={{ gap: spacing.xs }}>
          <Chip label="Mixer" active={view === 'mixer'} onPress={() => setView('mixer')} />
          <Chip label="Master" active={view === 'master'} onPress={() => setView('master')} />
        </Row>
        <Text style={{ color: theme.textDim, fontSize: fontSize.xs, fontVariant: ['tabular-nums'] }}>
          {peakDb > -60 ? `${peakDb.toFixed(1)} dB` : '-inf'}
        </Text>
      </Row>

      {anySolo ? (
        <View style={[styles.soloBanner, { backgroundColor: theme.warning }]}>
          <Text style={styles.soloBannerText}>
            Solo is active — only soloed tracks are audible.
          </Text>
        </View>
      ) : null}

      {view === 'mixer' ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stripRow}>
          {project.tracks.map((track, index) => (
            <ChannelStrip key={track.id} trackId={track.id} index={index} />
          ))}
          {project.tracks.length === 0 ? (
            <View style={[styles.strip, { borderColor: theme.border, backgroundColor: theme.surface, padding: spacing.lg }]}>
              <Text style={{ color: theme.textMuted, fontSize: fontSize.sm }}>
                No tracks yet. Add one from the Studio screen.
              </Text>
            </View>
          ) : null}
          <ChannelStrip trackId={null} index={project.tracks.length} isMaster />
        </ScrollView>
      ) : (
        <View>
          <Panel title="Master Output">
            <Row style={{ alignItems: 'flex-start', gap: spacing.md }}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <Meter level={transport.level} vertical height={180} />
                <Meter level={transport.level * 0.95} vertical height={180} />
              </View>
              <Fader
                value={project.settings.masterVolumeDb}
                min={-60}
                max={12}
                height={180}
                label="MASTER"
                onChange={(v) =>
                  update((draft) => {
                    draft.settings.masterVolumeDb = v;
                  })
                }
              />
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginBottom: 4 }}>
                  Peak {peakDb > -60 ? `${peakDb.toFixed(1)} dB` : '-inf'}
                </Text>
                <Meter level={transport.level} height={10} />
                <Spacer size={spacing.sm} />
                <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18 }}>
                  The master chain runs after every track is summed. Add a limiter last to
                  protect the output.
                </Text>
              </View>
            </Row>
          </Panel>

          <Panel title="Mastering Chain">
            <PluginRack target="master" />
          </Panel>

          <Panel title="Quick Mastering">
            <Row wrap style={{ gap: spacing.xs }}>
              <Button
                label="Add Limiter"
                variant="outline"
                small
                onPress={() => {
                  const definition = getPluginDefinition('kidz.limiter');
                  if (!definition) return showToast('Limiter unavailable.');
                  update((draft) => {
                    draft.settings.masterInserts.push({
                      pluginId: 'kidz.limiter',
                      enabled: true,
                      inputDb: 0,
                      outputDb: 0,
                      wet: 1,
                      params: definition.params.map((p) => p.default),
                    });
                  });
                  showToast('Limiter added to the master chain.');
                }}
              />
              <Button
                label="Add EQ"
                variant="outline"
                small
                onPress={() => {
                  const definition = getPluginDefinition('kidz.eq-3band');
                  if (!definition) return showToast('EQ unavailable.');
                  update((draft) => {
                    draft.settings.masterInserts.push({
                      pluginId: 'kidz.eq-3band',
                      enabled: true,
                      inputDb: 0,
                      outputDb: 0,
                      wet: 1,
                      params: definition.params.map((p) => p.default),
                    });
                  });
                  showToast('3-band EQ added to the master chain.');
                }}
              />
              <Button
                label="Add Compressor"
                variant="outline"
                small
                onPress={() => {
                  const definition = getPluginDefinition('kidz.compressor');
                  if (!definition) return showToast('Compressor unavailable.');
                  update((draft) => {
                    draft.settings.masterInserts.push({
                      pluginId: 'kidz.compressor',
                      enabled: true,
                      inputDb: 0,
                      outputDb: 0,
                      wet: 1,
                      params: definition.params.map((p) => p.default),
                    });
                  });
                  showToast('Compressor added to the master chain.');
                }}
              />
            </Row>
          </Panel>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stripRow: {
    gap: spacing.sm,
    paddingRight: spacing.md,
    alignItems: 'flex-start',
  },
  strip: {
    width: 132,
    borderWidth: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  stripHeader: {
    paddingVertical: 5,
    paddingHorizontal: spacing.sm,
  },
  stripName: {
    color: '#0a0612',
    fontSize: fontSize.xs,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  stripBody: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'flex-end',
    padding: spacing.sm,
  },
  stripMeters: {
    flexDirection: 'row',
    gap: 4,
    alignItems: 'flex-end',
  },
  stripControls: {
    padding: spacing.sm,
    gap: spacing.xs,
  },
  panTrack: {
    height: 22,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  panFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 3,
    marginLeft: -1.5,
  },
  panText: {
    fontSize: 9,
    textAlign: 'center',
    fontWeight: '700',
  },
  stripButtons: {
    flexDirection: 'row',
    gap: 4,
  },
  stripButton: {
    flex: 1,
    height: 26,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stripButtonText: {
    fontSize: fontSize.xs,
    fontWeight: '800',
  },
  sendRow: {
    gap: 2,
  },
  sendLabel: {
    fontSize: 8,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  sendTrack: {
    height: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    overflow: 'hidden',
  },
  sendFill: {
    height: '100%',
  },
  rackButton: {
    minHeight: 30,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  rackButtonText: {
    fontSize: 9,
    fontWeight: '600',
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modal: {
    height: '88%',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
  },
  modalTitle: {
    fontSize: fontSize.xl,
    fontWeight: '800',
  },
  soloBanner: {
    borderRadius: radius.md,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.sm,
  },
  soloBannerText: {
    color: '#1a1206',
    fontSize: fontSize.xs,
    fontWeight: '700',
    textAlign: 'center',
  },
});
