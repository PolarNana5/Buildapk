/**
 * Vocal Studio.
 *
 * A dedicated view over the 26 vocal processors in the engine: tuning, formant
 * shifting, harmonisation, doubling and character effects. Loading a processor
 * adds it to the selected track's insert chain, so the processing is real DSP
 * rather than a label.
 */

import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';

import { getPluginCatalogue, getPluginDefinition } from '../audio/engine';
import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Panel, Row, ScreenBody, SectionTitle, Spacer, TextField } from '../components/ui';
import { PluginRack } from '../components/PluginRack';

const VOCAL_GROUPS: Array<{ label: string; ids: string[] }> = [
  {
    label: 'Tuning & Pitch',
    ids: [
      'kidz.auto-pitch-correction',
      'kidz.realtime-pitch-correction',
      'kidz.pitch-shifter',
      'kidz.formant-shifter',
    ],
  },
  {
    label: 'Harmonising',
    ids: ['kidz.vocal-harmonizer', 'kidz.vocal-doubler'],
  },
  {
    label: 'Character',
    ids: [
      'kidz.robot-voice',
      'kidz.telephone-voice',
      'kidz.vocal-radio',
      'kidz.vocal-distortion',
      'kidz.vocal-saturation',
    ],
  },
  {
    label: 'Glitch & Texture',
    ids: [
      'kidz.reverse-vocal',
      'kidz.stutter-vocal',
      'kidz.granular-vocal',
      'kidz.vocal-chop',
      'kidz.vocal-resampler',
    ],
  },
  {
    label: 'Dynamics',
    ids: ['kidz.de-esser', 'kidz.vocal-compressor', 'kidz.vocal-gate', 'kidz.vocal-eq', 'kidz.vocal-exciter'],
  },
  {
    label: 'Space & Modulation',
    ids: ['kidz.vocal-reverb', 'kidz.vocal-delay', 'kidz.vocal-chorus', 'kidz.vocal-flanger', 'kidz.vocal-phaser'],
  },
];

export function VocalScreen() {
  const { theme, project, currentTrack, update, showToast, select } = useStore();
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<string>('all');

  const catalogue = useMemo(() => getPluginCatalogue(), []);
  const vocalPlugins = useMemo(
    () => catalogue.filter((p) => p.category === 'vocal'),
    [catalogue],
  );

  const knownIds = useMemo(() => new Set(vocalPlugins.map((p) => p.id)), [vocalPlugins]);

  /** Groups plus any vocal plugin not listed above, so nothing is hidden. */
  const groups = useMemo(() => {
    const listed = new Set(VOCAL_GROUPS.flatMap((g) => g.ids));
    const result = VOCAL_GROUPS.filter((g) => g.ids.some((id) => knownIds.has(id))).map((g) => ({
      label: g.label,
      ids: g.ids.filter((id) => knownIds.has(id)),
    }));
    const extra = vocalPlugins.filter((p) => !listed.has(p.id)).map((p) => p.id);
    if (extra.length > 0) result.push({ label: 'More Vocal', ids: extra });
    return result;
  }, [knownIds, vocalPlugins]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return vocalPlugins.filter((plugin) => {
      if (group !== 'all' && !groups.find((g) => g.label === group)?.ids.includes(plugin.id)) {
        return false;
      }
      if (q && !plugin.name.toLowerCase().includes(q) && !plugin.description.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [vocalPlugins, group, groups, query]);

  const addProcessor = (pluginId: string) => {
    const definition = getPluginDefinition(pluginId);
    if (!definition) {
      showToast('That processor is not available.');
      return;
    }
    if (!currentTrack) {
      showToast('Select a track first.');
      return;
    }
    update((draft) => {
      const track = draft.tracks.find((t) => t.id === currentTrack.id);
      if (!track) return;
      track.inserts.push({
        pluginId,
        enabled: true,
        inputDb: 0,
        outputDb: 0,
        wet: 1,
        params: definition.params.map((p) => p.default),
      });
    });
    showToast(`${definition.name} added to ${currentTrack.name}.`);
  };

  return (
    <ScreenBody>
      <SectionTitle right={<Text style={{ color: theme.textDim, fontSize: fontSize.xs }}>{vocalPlugins.length} processors</Text>}>
        Vocal Studio
      </SectionTitle>

      <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18, marginBottom: spacing.md }}>
        Load a processor onto the selected track. Chains combine several stages into one
        insert, and every stage is real DSP running on the audio signal.
      </Text>

      <Panel title="Target Track">
        {project.tracks.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm }}>
            No tracks yet. Create one below to start processing vocals.
          </Text>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <Row style={{ gap: spacing.xs, paddingRight: spacing.md }}>
              {project.tracks.map((track) => (
                <Chip
                  key={track.id}
                  label={track.name}
                  active={currentTrack?.id === track.id}
                  onPress={() => select({ trackId: track.id })}
                />
              ))}
            </Row>
          </ScrollView>
        )}
        {currentTrack ? (
          <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginTop: spacing.sm }}>
            {currentTrack.name} has {currentTrack.inserts.length} insert
            {currentTrack.inserts.length === 1 ? '' : 's'} in its chain.
          </Text>
        ) : null}
      </Panel>

      <Spacer size={spacing.sm} />
      <TextField
        value={query}
        onChangeText={setQuery}
        placeholder="Search vocal processors…"
        autoCapitalize="none"
        style={{ marginBottom: spacing.sm }}
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: spacing.md }}>
        <Row style={{ gap: spacing.xs, paddingRight: spacing.md }}>
          <Chip label="All" active={group === 'all'} onPress={() => setGroup('all')} />
          {groups.map((g) => (
            <Chip key={g.label} label={g.label} active={group === g.label} onPress={() => setGroup(g.label)} />
          ))}
        </Row>
      </ScrollView>

      {filtered.map((plugin) => (
        <Panel key={plugin.id} style={{ padding: spacing.md }}>
          <Row style={{ alignItems: 'flex-start' }}>
            <View style={[styles.dot, { backgroundColor: plugin.ui?.accent ?? theme.accent }]} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700' }}>
                {plugin.name}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: fontSize.xs, marginTop: 2, lineHeight: 16 }}>
                {plugin.description}
              </Text>
              <Text style={{ color: theme.textDim, fontSize: 9, marginTop: 4 }}>
                {plugin.params.length} parameters
                {plugin.presets?.length ? ` · ${plugin.presets.length} presets` : ''}
              </Text>
            </View>
            <Button label="Add" variant="accent" small onPress={() => addProcessor(plugin.id)} />
          </Row>
        </Panel>
      ))}

      <Spacer size={spacing.md} />
      <SectionTitle>Current Chain</SectionTitle>
      <Panel>
        <PluginRack target="track" />
      </Panel>
    </ScreenBody>
  );
}

const styles = StyleSheet.create({
  dot: {
    width: 6,
    height: 40,
    borderRadius: 3,
    marginRight: spacing.md,
  },
});
