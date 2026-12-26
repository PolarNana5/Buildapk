/**
 * The Kidz Plugin Rack.
 *
 * Shows the insert chain of a track (or the master bus) and lets the user add,
 * reorder, bypass, trim and automate plugins. Every control writes straight
 * into the project's insert data, which the engine rebuilds from, so a change
 * is audible on the next block.
 */

import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Modal } from 'react-native';

import { getPluginCatalogue, getPluginDefinition } from '../audio/engine';
import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Knob, Panel, Row, Spacer, TextField } from './ui';
import type { PluginDefinition } from '@kidz/dsp';
import type { InsertSlotData } from '@kidz/core';

const CATEGORY_LABELS: Record<string, string> = {
  distortion: 'Distortion',
  eq: 'EQ & Filters',
  dynamics: 'Dynamics',
  spatial: 'Spatial',
  modulation: 'Modulation',
  mastering: 'Mastering',
  vocal: 'Vocal',
  sigilkore: 'Sigilkore',
  hardstyle: 'Hardstyle',
  breakcore: 'Breakcore',
  synth: 'Instruments',
};

const CATEGORY_ORDER = [
  'synth',
  'distortion',
  'eq',
  'dynamics',
  'spatial',
  'modulation',
  'sigilkore',
  'hardstyle',
  'breakcore',
  'vocal',
  'mastering',
];

/** Formats a parameter value for the knob readout. */
function formatParam(
  param: PluginDefinition['params'][number],
  value: number,
): string {
  if (param.steps && param.steps.length > 0) {
    const index = Math.max(0, Math.min(param.steps.length - 1, Math.round(value)));
    return param.steps[index];
  }
  if (param.unit === 'dB') return `${value.toFixed(1)} dB`;
  if (param.unit === 'Hz') return value >= 1000 ? `${(value / 1000).toFixed(2)} kHz` : `${value.toFixed(0)} Hz`;
  if (param.unit === 'ms') return `${value.toFixed(0)} ms`;
  if (param.unit === 's') return `${value.toFixed(2)} s`;
  if (param.unit === 'st') return `${value > 0 ? '+' : ''}${value.toFixed(1)} st`;
  if (param.unit === 'cents') return `${value.toFixed(0)} c`;
  return value < 10 ? value.toFixed(2) : value.toFixed(1);
}

/* ------------------------------------------------------------------ */
/* Plugin browser                                                      */
/* ------------------------------------------------------------------ */

export function PluginBrowser({
  visible,
  onClose,
  onPick,
  filterCategories,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (pluginId: string) => void;
  filterCategories?: string[];
}) {
  const { theme } = useStore();
  const [category, setCategory] = useState<string>('all');
  const [query, setQuery] = useState('');

  const catalogue = useMemo(() => getPluginCatalogue(), []);
  const categories = useMemo(() => {
    const present = new Set<string>(catalogue.map((p) => p.category));
    const ordered = CATEGORY_ORDER.filter((c) => present.has(c));
    for (const c of present) if (!ordered.includes(c)) ordered.push(c);
    return ordered;
  }, [catalogue]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalogue.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (filterCategories && !filterCategories.includes(p.category)) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.description.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [catalogue, category, query, filterCategories]);

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={[styles.modalBackdrop, { backgroundColor: 'rgba(3,2,6,0.85)' }]}>
        <View style={[styles.browser, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Row style={styles.browserHeader}>
            <Text style={[styles.browserTitle, { color: theme.text }]}>Plugin Browser</Text>
            <Text style={[styles.browserCount, { color: theme.textDim }]}>
              {filtered.length} / {catalogue.length}
            </Text>
          </Row>

          <TextField
            value={query}
            onChangeText={setQuery}
            placeholder="Search plugins…"
            autoCapitalize="none"
            style={{ marginBottom: spacing.sm }}
          />

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 46 }}>
            <Chip label="All" active={category === 'all'} onPress={() => setCategory('all')} />
            <Spacer size={0} />
            {categories.map((c) => (
              <View key={c} style={{ marginRight: spacing.xs }}>
                <Chip
                  label={CATEGORY_LABELS[c] ?? c}
                  active={category === c}
                  onPress={() => setCategory(c)}
                />
              </View>
            ))}
          </ScrollView>

          <ScrollView style={styles.browserList} keyboardShouldPersistTaps="handled">
            {filtered.map((plugin) => (
              <Pressable
                key={plugin.id}
                accessibilityRole="button"
                onPress={() => {
                  onPick(plugin.id);
                  onClose();
                }}
                style={({ pressed }) => [
                  styles.pluginRow,
                  {
                    backgroundColor: pressed ? theme.surfaceRaised : theme.surfaceSunken,
                    borderColor: theme.border,
                  },
                ]}
              >
                <View style={[styles.pluginDot, { backgroundColor: plugin.ui?.accent ?? theme.primary }]} />
                <View style={{ flex: 1 }}>
                  <Row>
                    <Text style={[styles.pluginName, { color: theme.text }]} numberOfLines={1}>
                      {plugin.name}
                    </Text>
                    {plugin.isInstrument ? (
                      <View style={[styles.badge, { backgroundColor: theme.accentDim }]}>
                        <Text style={[styles.badgeText, { color: theme.text }]}>INST</Text>
                      </View>
                    ) : null}
                  </Row>
                  <Text style={[styles.pluginDesc, { color: theme.textDim }]} numberOfLines={2}>
                    {plugin.description}
                  </Text>
                </View>
              </Pressable>
            ))}
            {filtered.length === 0 ? (
              <Text style={[styles.pluginDesc, { color: theme.textDim, padding: spacing.md }]}>
                No plugins match that search.
              </Text>
            ) : null}
          </ScrollView>

          <Spacer size={spacing.sm} />
          <Button label="Close" variant="outline" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Single slot                                                         */
/* ------------------------------------------------------------------ */

function SlotCard({
  slot,
  index,
  definition,
  expanded,
  onToggleExpand,
  onChange,
  onRemove,
  onMove,
  total,
  accent,
}: {
  slot: InsertSlotData;
  index: number;
  definition: PluginDefinition | undefined;
  expanded: boolean;
  onToggleExpand: () => void;
  onChange: (patch: Partial<InsertSlotData>) => void;
  onRemove: () => void;
  onMove: (direction: -1 | 1) => void;
  total: number;
  accent: string;
}) {
  const { theme } = useStore();
  const setParam = (paramIndex: number, value: number) => {
    const params = [...slot.params];
    params[paramIndex] = value;
    onChange({ params });
  };

  return (
    <View
      style={[
        styles.slot,
        {
          backgroundColor: theme.surfaceSunken,
          borderColor: expanded ? accent : theme.border,
          opacity: slot.enabled ? 1 : 0.55,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={onToggleExpand}
        style={styles.slotHeader}
      >
        <View style={[styles.slotIndex, { backgroundColor: accent }]}>
          <Text style={styles.slotIndexText}>{index + 1}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.slotName, { color: theme.text }]} numberOfLines={1}>
            {definition?.name ?? slot.pluginId}
          </Text>
          <Text style={[styles.slotMeta, { color: theme.textDim }]} numberOfLines={1}>
            {definition?.category ? CATEGORY_LABELS[definition.category] ?? definition.category : 'plugin'}
            {` · wet ${Math.round(slot.wet * 100)}%`}
            {slot.outputDb !== 0 ? ` · ${slot.outputDb > 0 ? '+' : ''}${slot.outputDb.toFixed(1)} dB` : ''}
          </Text>
        </View>
        <View style={styles.slotActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Move ${definition?.name ?? 'plugin'} up`}
            onPress={() => onMove(-1)}
            disabled={index === 0}
            hitSlop={8}
            style={[styles.miniButton, { opacity: index === 0 ? 0.3 : 1, borderColor: theme.border }]}
          >
            <Text style={[styles.miniButtonText, { color: theme.textMuted }]}>↑</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Move ${definition?.name ?? 'plugin'} down`}
            onPress={() => onMove(1)}
            disabled={index === total - 1}
            hitSlop={8}
            style={[
              styles.miniButton,
              { opacity: index === total - 1 ? 0.3 : 1, borderColor: theme.border },
            ]}
          >
            <Text style={[styles.miniButtonText, { color: theme.textMuted }]}>↓</Text>
          </Pressable>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel={`Bypass ${definition?.name ?? 'plugin'}`}
            accessibilityState={{ checked: slot.enabled }}
            onPress={() => onChange({ enabled: !slot.enabled })}
            hitSlop={8}
            style={[
              styles.bypassButton,
              {
                backgroundColor: slot.enabled ? accent : theme.surfaceRaised,
                borderColor: slot.enabled ? accent : theme.border,
              },
            ]}
          >
            <Text style={[styles.bypassText, { color: slot.enabled ? '#0a0612' : theme.textDim }]}>
              {slot.enabled ? 'ON' : 'BYP'}
            </Text>
          </Pressable>
        </View>
      </Pressable>

      {expanded && definition ? (
        <View style={styles.slotBody}>
          <Row style={styles.slotTrim} wrap>
            <Knob
              label="In"
              value={slot.inputDb}
              min={-24}
              max={24}
              unit=" dB"
              onChange={(v) => onChange({ inputDb: v })}
              size={44}
              accent={accent}
              testID={`slot-${index}-in`}
            />
            <Knob
              label="Out"
              value={slot.outputDb}
              min={-24}
              max={24}
              unit=" dB"
              onChange={(v) => onChange({ outputDb: v })}
              size={44}
              accent={accent}
              testID={`slot-${index}-out`}
            />
            <Knob
              label="Mix"
              value={slot.wet}
              min={0}
              max={1}
              onChange={(v) => onChange({ wet: v })}
              size={44}
              accent={accent}
              format={(v) => `${Math.round(v * 100)}%`}
              testID={`slot-${index}-wet`}
            />
            <View style={styles.removeWrap}>
              <Button label="Remove" variant="danger" small onPress={onRemove} />
            </View>
          </Row>

          <Text style={[styles.slotDesc, { color: theme.textDim }]}>{definition.description}</Text>

          <View style={styles.paramGrid}>
            {definition.params.map((param, paramIndex) => {
              const value = slot.params[paramIndex] ?? param.default;
              return (
                <Knob
                  key={param.name}
                  label={param.label}
                  value={value}
                  min={param.min}
                  max={param.max}
                  unit={param.unit}
                  logarithmic={param.logarithmic}
                  steps={param.steps}
                  accent={accent}
                  size={50}
                  format={(v) => formatParam(param, v)}
                  onChange={(v) => setParam(paramIndex, v)}
                  testID={`slot-${index}-param-${paramIndex}`}
                />
              );
            })}
          </View>

          {definition.presets && definition.presets.length > 0 ? (
            <View style={styles.presetRow}>
              <Text style={[styles.presetLabel, { color: theme.textDim }]}>Presets</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {definition.presets.map((preset) => (
                  <View key={preset.name} style={{ marginRight: spacing.xs }}>
                    <Chip
                      label={preset.name}
                      onPress={() => onChange({ params: [...preset.values] })}
                    />
                  </View>
                ))}
              </ScrollView>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Rack                                                                */
/* ------------------------------------------------------------------ */

export function PluginRack({ target = 'track' }: { target?: 'track' | 'master' }) {
  const { theme, project, currentTrack, update, showToast } = useStore();
  const [browserOpen, setBrowserOpen] = useState(false);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(0);

  const slots: InsertSlotData[] =
    target === 'master' ? project.settings.masterInserts : (currentTrack?.inserts ?? []);

  const commitSlots = (next: InsertSlotData[]) => {
    update((draft) => {
      if (target === 'master') {
        draft.settings.masterInserts = next;
      } else if (currentTrack) {
        const track = draft.tracks.find((t) => t.id === currentTrack.id);
        if (track) track.inserts = next;
      }
    });
  };

  const addPlugin = (pluginId: string) => {
    const definition = getPluginDefinition(pluginId);
    if (!definition) {
      showToast('That plugin is not available.');
      return;
    }
    const slot: InsertSlotData = {
      pluginId,
      enabled: true,
      inputDb: 0,
      outputDb: 0,
      wet: 1,
      params: definition.params.map((p) => p.default),
    };
    commitSlots([...slots, slot]);
    setExpandedIndex(slots.length);
    showToast(`${definition.name} added.`);
  };

  const changeSlot = (index: number, patch: Partial<InsertSlotData>) => {
    commitSlots(slots.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  const removeSlot = (index: number) => {
    commitSlots(slots.filter((_, i) => i !== index));
    setExpandedIndex(null);
  };

  const moveSlot = (index: number, direction: -1 | 1) => {
    const to = index + direction;
    if (to < 0 || to >= slots.length) return;
    const next = [...slots];
    const [moved] = next.splice(index, 1);
    next.splice(to, 0, moved);
    commitSlots(next);
    setExpandedIndex(to);
  };

  const accent = theme.primary;

  if (target === 'track' && !currentTrack) {
    return (
      <Panel>
        <Text style={{ color: theme.textMuted, fontSize: fontSize.md }}>
          Select a track to edit its plugin chain.
        </Text>
      </Panel>
    );
  }

  return (
    <View>
      <Row style={{ justifyContent: 'space-between', marginBottom: spacing.sm }}>
        <Text style={[styles.rackTitle, { color: theme.text }]}>
          {target === 'master' ? 'Master Chain' : `${currentTrack?.name ?? 'Track'} Inserts`}
        </Text>
        <Button
          label="+ Add"
          variant="primary"
          small
          onPress={() => setBrowserOpen(true)}
          testID="add-plugin"
        />
      </Row>

      {slots.length === 0 ? (
        <View style={[styles.rackEmpty, { borderColor: theme.border, backgroundColor: theme.surfaceSunken }]}>
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, textAlign: 'center' }}>
            No plugins yet. Add one to start shaping this {target === 'master' ? 'mix' : 'track'}.
          </Text>
          <Spacer size={spacing.sm} />
          <Button label="Browse Plugins" variant="outline" small onPress={() => setBrowserOpen(true)} />
        </View>
      ) : (
        slots.map((slot, index) => (
          <SlotCard
            key={`${slot.pluginId}-${index}`}
            slot={slot}
            index={index}
            total={slots.length}
            definition={getPluginDefinition(slot.pluginId)}
            expanded={expandedIndex === index}
            accent={accent}
            onToggleExpand={() => setExpandedIndex(expandedIndex === index ? null : index)}
            onChange={(patch) => changeSlot(index, patch)}
            onRemove={() => removeSlot(index)}
            onMove={(d) => moveSlot(index, d)}
          />
        ))
      )}

      <PluginBrowser
        visible={browserOpen}
        onClose={() => setBrowserOpen(false)}
        onPick={addPlugin}
        filterCategories={target === 'master' ? undefined : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  browser: {
    height: '88%',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
  },
  browserHeader: {
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  browserTitle: {
    fontSize: fontSize.xl,
    fontWeight: '800',
  },
  browserCount: {
    fontSize: fontSize.sm,
    fontVariant: ['tabular-nums'],
  },
  browserList: {
    marginTop: spacing.sm,
  },
  pluginRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.sm,
  },
  pluginDot: {
    width: 8,
    height: 34,
    borderRadius: 4,
  },
  pluginName: {
    fontSize: fontSize.md,
    fontWeight: '700',
    flexShrink: 1,
  },
  pluginDesc: {
    fontSize: fontSize.xs,
    marginTop: 2,
    lineHeight: 15,
  },
  badge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 3,
  },
  badgeText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  rackTitle: {
    fontSize: fontSize.lg,
    fontWeight: '700',
  },
  rackEmpty: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: radius.lg,
    padding: spacing.lg,
    alignItems: 'center',
  },
  slot: {
    borderWidth: 1,
    borderRadius: radius.lg,
    marginBottom: spacing.sm,
    overflow: 'hidden',
  },
  slotHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
  },
  slotIndex: {
    width: 24,
    height: 24,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotIndexText: {
    color: '#0a0612',
    fontSize: fontSize.sm,
    fontWeight: '800',
  },
  slotName: {
    fontSize: fontSize.md,
    fontWeight: '700',
  },
  slotMeta: {
    fontSize: fontSize.xs,
    marginTop: 1,
  },
  slotActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  miniButton: {
    width: 26,
    height: 26,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniButtonText: {
    fontSize: fontSize.sm,
    fontWeight: '700',
  },
  bypassButton: {
    paddingHorizontal: spacing.sm,
    height: 26,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bypassText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  slotBody: {
    padding: spacing.md,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.06)',
  },
  slotTrim: {
    alignItems: 'flex-start',
    marginBottom: spacing.sm,
  },
  removeWrap: {
    marginLeft: 'auto',
    alignSelf: 'center',
  },
  slotDesc: {
    fontSize: fontSize.xs,
    lineHeight: 16,
    marginBottom: spacing.sm,
  },
  paramGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-start',
  },
  presetRow: {
    marginTop: spacing.sm,
  },
  presetLabel: {
    fontSize: fontSize.xs,
    marginBottom: 4,
    fontWeight: '600',
  },
});
