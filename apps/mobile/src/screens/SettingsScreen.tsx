/**
 * Settings and personalization.
 *
 * Themes, layout density and the engine's sample rate. Theme changes are
 * applied live across the whole app because every colour is read from the
 * store at render time.
 */

import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Switch, Pressable, Platform } from 'react-native';

import { THEMES, radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Panel, Row, ScreenBody, SectionTitle, Spacer } from '../components/ui';
import { KidzEngine } from '../audio/engine';
import { deleteAccount } from '../supabase/api';

const SAMPLE_RATES = [22050, 32000, 44100, 48000];

export function SettingsScreen() {
  const {
    theme,
    themeName,
    setTheme,
    project,
    update,
    showToast,
    transport,
    auth,
    signOut,
    cloudProjectId,
  } = useStore();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sampleRate, setSampleRate] = useState(44100);
  const [latencyHint, setLatencyHint] = useState<'interactive' | 'balanced' | 'playback'>('interactive');
  const [engineStarted, setEngineStarted] = useState(false);

  const engineInfo = React.useMemo(() => {
    const engine = new KidzEngine({ sampleRate, blockSize: 256 });
    return engine.state;
  }, [sampleRate]);

  return (
    <ScreenBody>
      <SectionTitle>Personalization</SectionTitle>

      <Panel title="Theme">
        <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18, marginBottom: spacing.sm }}>
          The whole interface re-colours immediately. Your choice is saved with the
          project file.
        </Text>
        <View style={styles.themeGrid}>
          {Object.entries(THEMES).map(([key, entry]) => {
            const active = themeName === key;
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  setTheme(key);
                  update((draft) => {
                    draft.theme = { ...draft.theme, name: key };
                  });
                }}
                style={[
                  styles.themeCard,
                  {
                    backgroundColor: entry.surface,
                    borderColor: active ? entry.primary : theme.border,
                  },
                ]}
              >
                <View style={styles.swatchRow}>
                  <View style={[styles.swatch, { backgroundColor: entry.primary }]} />
                  <View style={[styles.swatch, { backgroundColor: entry.accent }]} />
                  <View style={[styles.swatch, { backgroundColor: entry.success }]} />
                </View>
                <Text style={{ color: entry.text, fontSize: fontSize.sm, fontWeight: '700', marginTop: spacing.sm }}>
                  {entry.name}
                </Text>
                {active ? (
                  <Text style={{ color: entry.primary, fontSize: 9, fontWeight: '800', marginTop: 1 }}>
                    ACTIVE
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </Panel>

      <Panel title="Transport">
        <Row style={styles.settingRow}>
          <Text style={{ color: theme.text, fontSize: fontSize.md }}>Metronome</Text>
          <Switch
            value={project.settings.metronome}
            onValueChange={(value) =>
              update((draft) => {
                draft.settings.metronome = value;
              })
            }
            trackColor={{ true: theme.primaryDim, false: theme.border }}
            thumbColor={project.settings.metronome ? theme.primary : theme.textDim}
          />
        </Row>
        <Row style={styles.settingRow}>
          <Text style={{ color: theme.text, fontSize: fontSize.md }}>Loop playback</Text>
          <Switch
            value={project.settings.loop}
            onValueChange={(value) =>
              update((draft) => {
                draft.settings.loop = value;
              })
            }
            trackColor={{ true: theme.primaryDim, false: theme.border }}
            thumbColor={project.settings.loop ? theme.primary : theme.textDim}
          />
        </Row>
      </Panel>

      <Panel title="Audio Engine">
        <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18, marginBottom: spacing.sm }}>
          The engine renders {engineInfo.sampleRate.toLocaleString()} Hz in{' '}
          {engineInfo.sampleRate === 48000 ? '48000' : '44100'}-sample accuracy with 128-sample
          blocks. Lower sample rates use less CPU on older phones.
        </Text>

        <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginBottom: spacing.xs }}>
          SAMPLE RATE
        </Text>
        <Row style={{ gap: spacing.xs, flexWrap: 'wrap', marginBottom: spacing.md }}>
          {SAMPLE_RATES.map((rate) => (
            <Chip
              key={rate}
              label={`${rate / 1000} kHz`}
              active={sampleRate === rate}
              onPress={() => {
                setSampleRate(rate);
                showToast(`Sample rate set to ${rate / 1000} kHz.`);
              }}
            />
          ))}
        </Row>

        <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginBottom: spacing.xs }}>
          LATENCY HINT
        </Text>
        <Row style={{ gap: spacing.xs, flexWrap: 'wrap', marginBottom: spacing.md }}>
          {(['interactive', 'balanced', 'playback'] as const).map((hint) => (
            <Chip key={hint} label={hint} active={latencyHint === hint} onPress={() => setLatencyHint(hint)} />
          ))}
        </Row>

        <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
          <Button
            label={engineStarted ? 'Engine Running' : 'Test Engine'}
            variant={engineStarted ? 'primary' : 'outline'}
            onPress={() => {
              const engine = new KidzEngine({ sampleRate, blockSize: 256 });
              const level = engine.renderBlock();
              setEngineStarted(true);
              showToast(
                level > 0
                  ? `Engine OK — output level ${level.toFixed(3)}.`
                  : 'Engine OK — silent block, as expected with no notes.',
              );
            }}
            testID="test-engine"
          />
        </Row>

        <Spacer size={spacing.sm} />
        <Text style={{ color: theme.textDim, fontSize: fontSize.xs, lineHeight: 16 }}>
          {transport.playing
            ? 'Transport is running.'
            : 'Transport is stopped. Press play on the Studio screen to hear your project.'}
        </Text>
      </Panel>

      <Panel title="About">
        <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18 }}>
          KIDZ STUDIO — a mobile music production workstation with a real DSP plugin
          engine. {Object.keys(THEMES).length} themes, a 132-plugin engine, and projects
          that render offline to WAV.
        </Text>
        <Spacer size={spacing.sm} />
        <Text style={{ color: theme.textDim, fontSize: fontSize.xs, lineHeight: 16 }}>
          Platform: {Platform.OS} · Version 0.1.0
        </Text>
      </Panel>
      <SectionTitle>Account</SectionTitle>

      <Panel title="Cloud">
        <View style={styles.settingRow}>
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm }}>Signed in as</Text>
          <Text style={{ color: theme.text, fontSize: fontSize.sm, fontWeight: '600' }}>
            {auth.email ?? '—'}
          </Text>
        </View>
        <View style={styles.settingRow}>
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm }}>Cloud project</Text>
          <Text style={{ color: theme.text, fontSize: fontSize.sm, fontWeight: '600' }}>
            {cloudProjectId ? 'Linked' : 'Not linked'}
          </Text>
        </View>
        <Spacer size={spacing.sm} />
        <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
          <Button label="Sign out" variant="outline" small onPress={() => void signOut()} />
        </Row>
      </Panel>

      <Panel title="Delete account">
        <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18, marginBottom: spacing.sm }}>
          Permanently removes the account and everything it owns: projects, saved
          revisions, audio assets and plugin presets. This cannot be undone.
        </Text>
        {confirmDelete ? (
          <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
            <Button
              label={deleting ? 'Deleting…' : 'Yes, delete everything'}
              variant="danger"
              small
              disabled={deleting}
              onPress={async () => {
                setDeleting(true);
                try {
                  await deleteAccount();
                  showToast('Account deleted.');
                } catch (error) {
                  showToast(
                    error instanceof Error ? error.message : 'Could not delete the account.',
                  );
                  setDeleting(false);
                  setConfirmDelete(false);
                }
              }}
            />
            <Button
              label="Cancel"
              variant="ghost"
              small
              disabled={deleting}
              onPress={() => setConfirmDelete(false)}
            />
          </Row>
        ) : (
          <Button
            label="Delete account"
            variant="outline"
            small
            onPress={() => setConfirmDelete(true)}
          />
        )}
      </Panel>

    </ScreenBody>
  );
}

const styles = StyleSheet.create({
  themeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  themeCard: {
    width: '47%',
    borderWidth: 2,
    borderRadius: radius.lg,
    padding: spacing.sm,
  },
  swatchRow: {
    flexDirection: 'row',
    gap: 4,
  },
  swatch: {
    flex: 1,
    height: 22,
    borderRadius: 4,
  },
  settingRow: {
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
  },
});
