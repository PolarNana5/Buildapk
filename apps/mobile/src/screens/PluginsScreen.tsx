/**
 * Plugin Store / browser.
 *
 * The full catalogue of the engine, browsable by category, with the parameter
 * count and CPU cost of each plugin. Adding a plugin puts it into the selected
 * track's chain — there is nothing to install because every plugin ships in the
 * engine.
 */

import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';

import { getPluginCatalogue, getPluginDefinition } from '../audio/engine';
import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Panel, Row, ScreenBody, SectionTitle, Spacer, TextField } from '../components/ui';

const CATEGORY_LABELS: Record<string, string> = {
  synth: 'Instruments',
  distortion: 'Distortion & Saturation',
  eq: 'EQ & Filters',
  dynamics: 'Dynamics',
  spatial: 'Spatial',
  modulation: 'Modulation',
  sigilkore: 'Sigilkore Toolkit',
  hardstyle: 'Hardstyle & Hardcore',
  breakcore: 'Breakcore & Glitchcore',
  vocal: 'Vocal',
  mastering: 'Mastering',
};

const CATEGORY_ORDER = [
  'synth', 'distortion', 'eq', 'dynamics', 'spatial', 'modulation',
  'sigilkore', 'hardstyle', 'breakcore', 'vocal', 'mastering',
];

export function PluginsScreen() {
  const { theme, project, currentTrack, update, showToast, select } = useStore();
  const [category, setCategory] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState<string[]>([]);
  const [onlyFavorites, setOnlyFavorites] = useState(false);

  const catalogue = useMemo(() => getPluginCatalogue(), []);

  const categories = useMemo(() => {
    const present = new Set<string>(catalogue.map((p) => p.category));
    const ordered = CATEGORY_ORDER.filter((c) => present.has(c));
    for (const c of present) if (!ordered.includes(c)) ordered.push(c);
    return ordered;
  }, [catalogue]);

  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const plugin of catalogue) {
      map[plugin.category] = (map[plugin.category] ?? 0) + 1;
    }
    return map;
  }, [catalogue]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalogue.filter((plugin) => {
      if (category !== 'all' && plugin.category !== category) return false;
      if (onlyFavorites && !favorites.includes(plugin.id)) return false;
      if (q && !plugin.name.toLowerCase().includes(q) && !plugin.description.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [catalogue, category, query, favorites, onlyFavorites]);

  const addToTrack = (pluginId: string) => {
    const definition = getPluginDefinition(pluginId);
    if (!definition) return;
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

  const setAsInstrument = (pluginId: string) => {
    const definition = getPluginDefinition(pluginId);
    if (!definition?.isInstrument) return;
    if (!currentTrack) {
      showToast('Select a track first.');
      return;
    }
    update((draft) => {
      const track = draft.tracks.find((t) => t.id === currentTrack.id);
      if (track) track.instrumentId = pluginId;
    });
    showToast(`${definition.name} is now the instrument on ${currentTrack.name}.`);
  };

  const toggleFavorite = (pluginId: string) => {
    setFavorites((prev) =>
      prev.includes(pluginId) ? prev.filter((id) => id !== pluginId) : [...prev, pluginId],
    );
  };

  return (
    <ScreenBody>
      <SectionTitle right={<Text style={{ color: theme.textDim, fontSize: fontSize.xs }}>{catalogue.length} plugins</Text>}>
        Plugin Store
      </SectionTitle>

      <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18, marginBottom: spacing.md }}>
        Every plugin ships inside the engine, so there is nothing to download and nothing
        to license. Adding one puts it into the selected track's chain and it starts
        processing immediately.
      </Text>

      {currentTrack ? (
        <Panel>
          <Row style={{ justifyContent: 'space-between' }}>
            <View>
              <Text style={{ color: theme.textDim, fontSize: fontSize.xs }}>TARGET TRACK</Text>
              <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700' }}>
                {currentTrack.name}
              </Text>
            </View>
            <Chip
              label={`${currentTrack.inserts.length} inserts`}
              active={false}
              onPress={() => select({ trackId: currentTrack.id })}
            />
          </Row>
        </Panel>
      ) : (
        <Panel>
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm }}>
            Select a track on the Studio screen to add plugins to it.
          </Text>
        </Panel>
      )}

      <TextField
        value={query}
        onChangeText={setQuery}
        placeholder="Search plugins…"
        autoCapitalize="none"
        style={{ marginBottom: spacing.sm }}
      />

      <Row style={{ gap: spacing.xs, marginBottom: spacing.sm }}>
        <Chip
          label={`Favorites ${favorites.length}`}
          active={onlyFavorites}
          onPress={() => setOnlyFavorites(!onlyFavorites)}
        />
      </Row>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: spacing.md }}>
        <Row style={{ gap: spacing.xs, paddingRight: spacing.md }}>
          <Chip label={`All ${catalogue.length}`} active={category === 'all'} onPress={() => setCategory('all')} />
          {categories.map((c) => (
            <Chip
              key={c}
              label={`${CATEGORY_LABELS[c] ?? c} ${counts[c] ?? 0}`}
              active={category === c}
              onPress={() => setCategory(c)}
            />
          ))}
        </Row>
      </ScrollView>

      {filtered.length === 0 ? (
        <Panel>
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, textAlign: 'center' }}>
            No plugins match that search.
          </Text>
        </Panel>
      ) : (
        filtered.map((plugin) => (
          <Panel key={plugin.id} style={{ padding: spacing.md }}>
            <Row style={{ alignItems: 'flex-start' }}>
              <View style={[styles.dot, { backgroundColor: plugin.ui?.accent ?? theme.primary }]} />
              <View style={{ flex: 1 }}>
                <Row style={{ gap: spacing.xs }}>
                  <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700' }} numberOfLines={1}>
                    {plugin.name}
                  </Text>
                  {plugin.isInstrument ? (
                    <View style={[styles.badge, { backgroundColor: theme.accentDim }]}>
                      <Text style={[styles.badgeText, { color: theme.text }]}>INSTRUMENT</Text>
                    </View>
                  ) : null}
                </Row>
                <Text style={{ color: theme.textDim, fontSize: 9, marginTop: 1 }}>
                  {CATEGORY_LABELS[plugin.category] ?? plugin.category} ·{' '}
                  {plugin.params.length} params · CPU {plugin.cpu}
                  {plugin.presets?.length ? ` · ${plugin.presets.length} presets` : ''}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: fontSize.xs, marginTop: 4, lineHeight: 16 }}>
                  {plugin.description}
                </Text>
                <Row style={{ gap: spacing.xs, marginTop: spacing.sm }}>
                  <Button
                    label={plugin.isInstrument ? 'Set as Instrument' : 'Add to Track'}
                    variant={plugin.isInstrument ? 'accent' : 'primary'}
                    small
                    onPress={() => (plugin.isInstrument ? setAsInstrument(plugin.id) : addToTrack(plugin.id))}
                  />
                  <Button
                    label={favorites.includes(plugin.id) ? '★' : '☆'}
                    variant="ghost"
                    small
                    onPress={() => toggleFavorite(plugin.id)}
                  />
                </Row>
              </View>
            </Row>
          </Panel>
        ))
      )}
    </ScreenBody>
  );
}

const styles = StyleSheet.create({
  dot: {
    width: 6,
    height: 44,
    borderRadius: 3,
    marginRight: spacing.md,
  },
  badge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 3,
  },
  badgeText: {
    fontSize: 8,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
});
