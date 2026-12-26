/**
 * Project Manager.
 *
 * Save, duplicate, load and export the current project. Projects are stored as
 * JSON in the app's document directory on device; the same JSON is what gets
 * uploaded to Supabase Storage, so local and cloud copies are identical.
 *
 * Export writes a real 16-bit stereo WAV rendered by the DSP engine.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import {
  serializeProject,
  deserializeProject,
  createProject,
  type ProjectData,
} from '@kidz/core';

import { KidzEngine, encodeWavBase64 } from '../audio/engine';
import { radius, spacing, fontSize } from '../theme';
import { useStore } from '../store';
import { Button, Chip, Divider, Panel, Row, ScreenBody, SectionTitle, Spacer, TextField } from '../components/ui';

interface StoredProject {
  id: string;
  name: string;
  updatedAt: string;
  size: number;
  bpm: number;
  tracks: number;
}

const PROJECTS_DIR = `${FileSystem.documentDirectory}kidz-projects/`;
const EXPORTS_DIR = `${FileSystem.documentDirectory}kidz-exports/`;

async function ensureDir(dir: string): Promise<void> {
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
}

async function listProjects(): Promise<StoredProject[]> {
  await ensureDir(PROJECTS_DIR);
  const files = await FileSystem.readDirectoryAsync(PROJECTS_DIR);
  const out: StoredProject[] = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const path = `${PROJECTS_DIR}${file}`;
    try {
      const raw = await FileSystem.readAsStringAsync(path);
      const project = deserializeProject(raw);
      const info = await FileSystem.getInfoAsync(path);
      out.push({
        id: project.id,
        name: project.name,
        updatedAt: project.updatedAt,
        size: info.exists ? (info.size ?? 0) : 0,
        bpm: project.settings.bpm,
        tracks: project.tracks.length,
      });
    } catch {
      // Skip files that are not valid project JSON
    }
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

async function saveProject(project: ProjectData): Promise<string> {
  await ensureDir(PROJECTS_DIR);
  const path = `${PROJECTS_DIR}${project.id}.json`;
  await FileSystem.writeAsStringAsync(path, serializeProject(project));
  return path;
}

async function deleteProject(id: string): Promise<void> {
  const path = `${PROJECTS_DIR}${id}.json`;
  const info = await FileSystem.getInfoAsync(path);
  if (info.exists) await FileSystem.deleteAsync(path, { idempotent: true });
}

export function ProjectsScreen() {
  const {
    theme,
    project,
    loadProject,
    resetProject,
    showToast,
    commit,
    auth,
    cloudProjectId,
    cloudProjects,
    cloudLoading,
    saving,
    dirty,
    saveToCloud,
    loadCloudProject,
    removeCloudProject,
    setArchived,
    signOut,
  } = useStore();
  const [stored, setStored] = useState<StoredProject[]>([]);
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState<string | null>(null);
  const [exportPath, setExportPath] = useState<string | null>(null);
  const [exportProgress, setExportProgress] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setStored(await listProjects());
    } catch (error) {
      showToast('Could not read the project folder.');
    }
  }, [showToast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = useCallback(async () => {
    setBusy('save');
    try {
      const toSave: ProjectData = { ...project, name: name.trim() || project.name, updatedAt: new Date().toISOString() };
      commit(toSave);
      await saveProject(toSave);
      await refresh();
      showToast(`Saved "${toSave.name}".`);
    } catch {
      showToast('Save failed.');
    } finally {
      setBusy(null);
    }
  }, [project, name, commit, refresh, showToast]);

  const duplicate = useCallback(async () => {
    setBusy('duplicate');
    try {
      const copy: ProjectData = {
        ...JSON.parse(JSON.stringify(project)),
        id: `proj-${Date.now().toString(36)}`,
        name: `${project.name} copy`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await saveProject(copy);
      loadProject(serializeProject(copy));
      setName(copy.name);
      await refresh();
      showToast('Project duplicated.');
    } catch {
      showToast('Duplicate failed.');
    } finally {
      setBusy(null);
    }
  }, [project, loadProject, refresh, showToast]);

  const load = useCallback(async (id: string) => {
    setBusy(id);
    try {
      const raw = await FileSystem.readAsStringAsync(`${PROJECTS_DIR}${id}.json`);
      const loaded = deserializeProject(raw);
      loadProject(serializeProject(loaded));
      setName(loaded.name);
      showToast(`Loaded "${loaded.name}".`);
    } catch {
      showToast('Could not load that project.');
    } finally {
      setBusy(null);
    }
  }, [loadProject, showToast]);

  const remove = useCallback(async (id: string) => {
    try {
      await deleteProject(id);
      await refresh();
      showToast('Project deleted.');
    } catch {
      showToast('Delete failed.');
    }
  }, [refresh, showToast]);

  /** Renders the whole project and writes a WAV file. */
  const exportWav = useCallback(async () => {
    setBusy('export');
    setExportProgress(0);
    setExportPath(null);
    try {
      await ensureDir(EXPORTS_DIR);
      const engine = new KidzEngine({ sampleRate: 44100, blockSize: 512 });
      setExportProgress(0.1);
      const result = engine.renderOffline(project);
      setExportProgress(0.5);
      const base64 = encodeWavBase64(result.left, result.right, result.sampleRate);
      setExportProgress(0.8);

      const safeName = project.name.replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'export';
      const path = `${EXPORTS_DIR}${safeName}_${Date.now().toString(36)}.wav`;
      await FileSystem.writeAsStringAsync(path, base64, { encoding: FileSystem.EncodingType.Base64 });
      setExportProgress(1);
      setExportPath(path);
      showToast('WAV exported.');
    } catch (error) {
      showToast(`Export failed: ${String(error).slice(0, 60)}`);
    } finally {
      setBusy(null);
    }
  }, [project, showToast]);

  const newProject = useCallback(() => {
    resetProject();
    setName('My First Beat');
    showToast('New project started.');
  }, [resetProject, showToast]);

  const totalSize = useMemo(
    () => stored.reduce((sum, p) => sum + p.size, 0),
    [stored],
  );

  return (
    <ScreenBody>
      <SectionTitle right={<Text style={{ color: theme.textDim, fontSize: fontSize.xs }}>{stored.length} saved</Text>}>
        Projects
      </SectionTitle>

      <Panel title="Current Project">
        <TextField label="Name" value={name} onChangeText={setName} />
        <Spacer size={spacing.md} />
        <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
          <Button label={busy === 'save' ? 'Saving…' : 'Save'} variant="primary" onPress={save} disabled={busy !== null} testID="save-project" />
          <Button label="Duplicate" variant="outline" onPress={duplicate} disabled={busy !== null} />
          <Button label="New" variant="outline" onPress={newProject} disabled={busy !== null} />
        </Row>
      </Panel>

      <Panel title="Cloud">
        <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18, marginBottom: spacing.sm }}>
          {auth.email
            ? `Signed in as ${auth.email}. The cloud copy is private to this account.`
            : 'Not signed in.'}
        </Text>
        <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
          <Button
            label={saving ? 'Saving…' : cloudProjectId ? 'Update cloud copy' : 'Save to cloud'}
            variant="primary"
            onPress={() => void saveToCloud()}
            disabled={saving}
            testID="save-to-cloud"
          />
          <Button
            label={dirty ? 'Unsaved changes' : 'Up to date'}
            variant="ghost"
            disabled
            small
          />
          <Button label="Sign out" variant="outline" small onPress={() => void signOut()} />
        </Row>

        <Spacer size={spacing.md} />
        <Divider />

        {cloudLoading ? (
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, marginTop: spacing.sm }}>
            Loading…
          </Text>
        ) : cloudProjects.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, marginTop: spacing.sm }}>
            No cloud projects yet. Save the current one to see it here.
          </Text>
        ) : (
          cloudProjects.map((entry) => (
            <Pressable
              key={entry.id}
              accessibilityRole="button"
              onPress={() => void loadCloudProject(entry.id)}
              style={({ pressed }) => [
                styles.projectRow,
                {
                  backgroundColor: pressed ? theme.surfaceRaised : theme.surfaceSunken,
                  borderColor: theme.border,
                },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700' }} numberOfLines={1}>
                  {entry.title}
                  {entry.id === cloudProjectId ? '  · current' : ''}
                </Text>
                <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginTop: 1 }}>
                  {entry.bpm} BPM · {entry.trackCount} tracks · {entry.noteCount} notes ·{' '}
                  {entry.durationSeconds.toFixed(1)}s ·{' '}
                  {new Date(entry.updatedAt).toLocaleDateString()}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Archive ${entry.title}`}
                onPress={() => void setArchived(entry.id, true)}
                hitSlop={10}
                style={[styles.deleteButton, { borderColor: theme.border }]}
              >
                <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, fontWeight: '800' }}>▤</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Delete ${entry.title}`}
                onPress={() => void removeCloudProject(entry.id)}
                hitSlop={10}
                style={[styles.deleteButton, { borderColor: theme.border }]}
              >
                <Text style={{ color: theme.danger, fontSize: fontSize.sm, fontWeight: '800' }}>✕</Text>
              </Pressable>
            </Pressable>
          ))
        )}
      </Panel>

      <Panel title="Export">
        <Text style={{ color: theme.textMuted, fontSize: fontSize.sm, lineHeight: 18, marginBottom: spacing.sm }}>
          Renders the whole arrangement through the engine — instruments, insert chains and
          the master chain — and writes a 16-bit stereo WAV.
        </Text>
        <Row style={{ gap: spacing.xs, flexWrap: 'wrap' }}>
          <Button
            label={busy === 'export' ? `Rendering ${Math.round(exportProgress * 100)}%` : 'Export WAV'}
            variant="accent"
            onPress={exportWav}
            disabled={busy !== null}
            testID="export-wav"
          />
        </Row>
        {exportPath ? (
          <View style={{ marginTop: spacing.sm }}>
            <Text style={{ color: theme.success, fontSize: fontSize.xs }} numberOfLines={2}>
              Saved to {exportPath.replace(FileSystem.documentDirectory ?? '', '~/Documents/')}
            </Text>
            <Row style={{ gap: spacing.xs, marginTop: spacing.xs }}>
              <Button
                label="Share"
                variant="outline"
                small
                onPress={async () => {
                  try {
                    if (await Sharing.isAvailableAsync()) {
                      await Sharing.shareAsync(exportPath);
                    } else {
                      showToast('Sharing is not available on this device.');
                    }
                  } catch {
                    showToast('Sharing is not available.');
                  }
                }}
              />
            </Row>
          </View>
        ) : null}
      </Panel>

      <Panel title={`Saved Projects${stored.length ? ` · ${(totalSize / 1024).toFixed(1)} KB` : ''}`}>
        {stored.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: fontSize.sm }}>
            No saved projects yet. Save the current one to see it here.
          </Text>
        ) : (
          stored.map((entry) => (
            <Pressable
              key={entry.id}
              accessibilityRole="button"
              onPress={() => load(entry.id)}
              style={({ pressed }) => [
                styles.projectRow,
                {
                  backgroundColor: pressed ? theme.surfaceRaised : theme.surfaceSunken,
                  borderColor: theme.border,
                },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: fontSize.md, fontWeight: '700' }} numberOfLines={1}>
                  {entry.name}
                  {entry.id === project.id ? '  · current' : ''}
                </Text>
                <Text style={{ color: theme.textDim, fontSize: fontSize.xs, marginTop: 1 }}>
                  {entry.bpm} BPM · {entry.tracks} tracks · {(entry.size / 1024).toFixed(1)} KB ·{' '}
                  {new Date(entry.updatedAt).toLocaleDateString()}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Delete ${entry.name}`}
                onPress={() => remove(entry.id)}
                hitSlop={10}
                style={[styles.deleteButton, { borderColor: theme.border }]}
              >
                <Text style={{ color: theme.danger, fontSize: fontSize.sm, fontWeight: '800' }}>✕</Text>
              </Pressable>
            </Pressable>
          ))
        )}
      </Panel>

      <Panel title="About Storage">
        <Text style={{ color: theme.textMuted, fontSize: fontSize.xs, lineHeight: 17 }}>
          {Platform.OS === 'web'
            ? 'Running in the browser preview. Projects are saved to the browser download area when exported.'
            : 'Projects are stored in the app documents folder on this device. Audio files and project files are uploaded to Supabase Storage, never into the database.'}
        </Text>
      </Panel>
    </ScreenBody>
  );
}

const styles = StyleSheet.create({
  projectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.sm,
  },
  deleteButton: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
