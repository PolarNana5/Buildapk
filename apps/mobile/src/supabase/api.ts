/**
 * Supabase data access.
 *
 * Every call goes through row level security, so the functions here never pass
 * an owner id: the database derives it from the session. That keeps a bug in
 * the app from being able to touch another account's data.
 */
import type { ProjectData } from '@kidz/core';
import { deserializeProject, serializeProject, songLength } from '@kidz/core';

import { getSupabase } from './client';
import { ASSET_BUCKET } from './config';

export interface ProjectSummary {
  id: string;
  title: string;
  bpm: number;
  trackCount: number;
  patternCount: number;
  noteCount: number;
  durationSeconds: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CloudProject extends ProjectSummary {
  data: ProjectData;
}

export interface AssetRecord {
  id: string;
  projectId: string | null;
  kind: 'recording' | 'bounce' | 'sample' | 'vocal';
  name: string;
  storagePath: string;
  mimeType: string;
  bytes: number;
  durationSeconds: number;
  sampleRate: number | null;
  createdAt: string;
}

export interface PluginPreset {
  id: string;
  pluginId: string;
  name: string;
  params: Record<string, number>;
  createdAt: string;
}

export interface Profile {
  id: string;
  displayName: string | null;
  theme: string;
  defaultBpm: number;
}

function fail(error: { message: string } | null): never {
  throw new Error(error?.message ?? 'Supabase request failed');
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

/** Lists the signed-in user's projects, newest first. */
export async function listProjects(archived = false): Promise<ProjectSummary[]> {
  const { data, error } = await getSupabase()
    .from('projects')
    .select(
      'id,title,bpm,track_count,pattern_count,note_count,duration_seconds,archived,created_at,updated_at',
    )
    .eq('archived', archived)
    .order('updated_at', { ascending: false });

  if (error) fail(error);

  return (data ?? []).map((row) => ({
    id: row.id,
    title: row.title,
    bpm: row.bpm,
    trackCount: row.track_count,
    patternCount: row.pattern_count,
    noteCount: row.note_count,
    durationSeconds: Number(row.duration_seconds),
    archived: row.archived,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

/** Loads one project document, deserialised into the app's project model. */
export async function getProject(id: string): Promise<CloudProject> {
  const { data, error } = await getSupabase()
    .from('projects')
    .select(
      'id,title,bpm,track_count,pattern_count,note_count,duration_seconds,archived,created_at,updated_at,data',
    )
    .eq('id', id)
    .maybeSingle();

  if (error) fail(error);
  if (!data) throw new Error('Project not found');

  return {
    id: data.id,
    title: data.title,
    bpm: data.bpm,
    trackCount: data.track_count,
    patternCount: data.pattern_count,
    noteCount: data.note_count,
    durationSeconds: Number(data.duration_seconds),
    archived: data.archived,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
    data: deserializeProject(JSON.stringify(data.data)),
  };
}

/**
 * Builds the denormalised columns from a project document.
 *
 * The counters exist so the project list can show real numbers without
 * downloading every document.
 */
function summarise(project: ProjectData) {
  const notes = project.patterns.reduce(
    (total, pattern) => total + pattern.notes.length,
    0,
  );
  // songLength follows the playlist, so a long clip sequence counts even when
  // it runs past lengthBars.
  const seconds = (songLength(project) * 60) / project.settings.bpm;

  return {
    title: project.name,
    bpm: Math.round(project.settings.bpm),
    track_count: project.tracks.length,
    pattern_count: project.patterns.length,
    note_count: notes,
    duration_seconds: Number(seconds.toFixed(2)),
  };
}

/** Creates a new cloud project from a local document. */
export async function createProject(project: ProjectData): Promise<ProjectSummary> {
  const { data, error } = await getSupabase()
    .from('projects')
    .insert({ ...summarise(project), data: JSON.parse(serializeProject(project)) })
    .select(
      'id,title,bpm,track_count,pattern_count,note_count,duration_seconds,archived,created_at,updated_at',
    )
    .single();

  if (error) fail(error);
  return toSummary(data);
}

/**
 * Saves a project document.
 *
 * Writes a revision first when `keepRevision` is set, so the previous state
 * survives the overwrite.
 */
export async function updateProject(
  id: string,
  project: ProjectData,
  options: { keepRevision?: boolean } = {},
): Promise<ProjectSummary> {
  if (options.keepRevision) {
    const previous = await getProject(id).catch(() => null);
    if (previous) {
      await addRevision(id, previous.data, 'auto');
    }
  }

  const { data, error } = await getSupabase()
    .from('projects')
    .update({ ...summarise(project), data: JSON.parse(serializeProject(project)) })
    .eq('id', id)
    .select(
      'id,title,bpm,track_count,pattern_count,note_count,duration_seconds,archived,created_at,updated_at',
    )
    .single();

  if (error) fail(error);
  return toSummary(data);
}

export async function archiveProject(id: string, archived: boolean): Promise<void> {
  const { error } = await getSupabase().from('projects').update({ archived }).eq('id', id);
  if (error) fail(error);
}

export async function deleteProject(id: string): Promise<void> {
  const { error } = await getSupabase().from('projects').delete().eq('id', id);
  if (error) fail(error);
}

function toSummary(row: Record<string, unknown>): ProjectSummary {
  return {
    id: String(row.id),
    title: String(row.title),
    bpm: Number(row.bpm),
    trackCount: Number(row.track_count),
    patternCount: Number(row.pattern_count),
    noteCount: Number(row.note_count),
    durationSeconds: Number(row.duration_seconds),
    archived: Boolean(row.archived),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Revisions
// ---------------------------------------------------------------------------

export async function addRevision(
  projectId: string,
  project: ProjectData,
  label?: string,
): Promise<void> {
  const { error } = await getSupabase()
    .from('project_revisions')
    .insert({ project_id: projectId, label, data: JSON.parse(serializeProject(project)) });
  if (error) fail(error);
}

/** Restores a revision document locally; saving it is a separate step. */
export async function getRevision(
  revisionId: string,
): Promise<{ id: string; data: ProjectData; createdAt: string }> {
  const { data, error } = await getSupabase()
    .from('project_revisions')
    .select('id,data,created_at')
    .eq('id', revisionId)
    .maybeSingle();
  if (error) fail(error);
  if (!data) throw new Error('Revision not found');
  return {
    id: data.id,
    data: deserializeProject(JSON.stringify(data.data)),
    createdAt: data.created_at,
  };
}

/** Trims a project's history to the newest 25 revisions. */
export async function trimRevisions(projectId: string): Promise<number> {
  const { data, error } = await getSupabase().rpc('trim_project_revisions', {
    p_project_id: projectId,
  });
  if (error) fail(error);
  return Number(data ?? 0);
}

// ---------------------------------------------------------------------------
// Assets (recordings and bounces)
// ---------------------------------------------------------------------------

export async function listAssets(projectId?: string): Promise<AssetRecord[]> {
  let query = getSupabase()
    .from('assets')
    .select(
      'id,project_id,kind,name,storage_path,mime_type,bytes,duration_seconds,sample_rate,created_at',
    )
    .order('created_at', { ascending: false })
    .limit(200);
  if (projectId) query = query.eq('project_id', projectId);

  const { data, error } = await query;
  if (error) fail(error);

  return (data ?? []).map((row) => ({
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    name: row.name,
    storagePath: row.storage_path,
    mimeType: row.mime_type,
    bytes: Number(row.bytes),
    durationSeconds: Number(row.duration_seconds),
    sampleRate: row.sample_rate,
    createdAt: row.created_at,
  }));
}

/**
 * Uploads audio bytes and records the metadata row.
 *
 * The object path is always `<uid>/<projectId or 'loose'>/<uuid>.wav`. The
 * storage policy requires the first path segment to equal the caller's uid, so
 * a wrong path is rejected by the database rather than silently misplaced.
 */
export async function uploadAsset(options: {
  bytes: ArrayBuffer | Uint8Array;
  name: string;
  kind: AssetRecord['kind'];
  projectId?: string | null;
  mimeType?: string;
  durationSeconds?: number;
  sampleRate?: number;
}): Promise<AssetRecord> {
  const supabase = getSupabase();
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) fail(userError);
  if (!userData.user) throw new Error('Not signed in');

  const uid = userData.user.id;
  const safeName = options.name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
  const folder = options.projectId ?? 'loose';
  const path = `${uid}/${folder}/${Date.now()}-${safeName || 'audio'}.wav`;

  const { error: uploadError } = await supabase.storage
    .from(ASSET_BUCKET)
    .upload(path, options.bytes, {
      contentType: options.mimeType ?? 'audio/wav',
      upsert: false,
    });
  if (uploadError) fail(uploadError);

  const { data, error } = await supabase
    .from('assets')
    .insert({
      project_id: options.projectId ?? null,
      kind: options.kind,
      name: options.name,
      storage_path: path,
      mime_type: options.mimeType ?? 'audio/wav',
      bytes: options.bytes.byteLength,
      duration_seconds: options.durationSeconds ?? 0,
      sample_rate: options.sampleRate ?? null,
    })
    .select(
      'id,project_id,kind,name,storage_path,mime_type,bytes,duration_seconds,sample_rate,created_at',
    )
    .single();

  if (error) {
    // The row is the source of truth for the list; drop the orphan object.
    await supabase.storage.from(ASSET_BUCKET).remove([path]).catch(() => undefined);
    fail(error);
  }

  return {
    id: data.id,
    projectId: data.project_id,
    kind: data.kind,
    name: data.name,
    storagePath: data.storage_path,
    mimeType: data.mime_type,
    bytes: Number(data.bytes),
    durationSeconds: Number(data.duration_seconds),
    sampleRate: data.sample_rate,
    createdAt: data.created_at,
  };
}

/** Creates a short-lived signed URL for playback. */
export async function assetUrl(storagePath: string, expiresIn = 3600): Promise<string> {
  const { data, error } = await getSupabase()
    .storage.from(ASSET_BUCKET)
    .createSignedUrl(storagePath, expiresIn);
  if (error) fail(error);
  return data.signedUrl;
}

export async function deleteAsset(record: AssetRecord): Promise<void> {
  const supabase = getSupabase();
  const { error } = await supabase.from('assets').delete().eq('id', record.id);
  if (error) fail(error);
  await supabase.storage.from(ASSET_BUCKET).remove([record.storagePath]).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Plugin presets
// ---------------------------------------------------------------------------

export async function listPresets(pluginId: string): Promise<PluginPreset[]> {
  const { data, error } = await getSupabase()
    .from('plugin_presets')
    .select('id,plugin_id,name,params,created_at')
    .eq('plugin_id', pluginId)
    .order('name');
  if (error) fail(error);
  return (data ?? []).map((row) => ({
    id: row.id,
    pluginId: row.plugin_id,
    name: row.name,
    params: (row.params ?? {}) as Record<string, number>,
    createdAt: row.created_at,
  }));
}

export async function savePreset(
  pluginId: string,
  name: string,
  params: Record<string, number>,
): Promise<void> {
  const { error } = await getSupabase()
    .from('plugin_presets')
    .upsert({ plugin_id: pluginId, name, params }, { onConflict: 'owner_id,plugin_id,name' });
  if (error) fail(error);
}

export async function deletePreset(id: string): Promise<void> {
  const { error } = await getSupabase().from('plugin_presets').delete().eq('id', id);
  if (error) fail(error);
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

export async function getProfile(): Promise<Profile | null> {
  const { data, error } = await getSupabase()
    .from('profiles')
    .select('id,display_name,theme,default_bpm')
    .maybeSingle();
  if (error) fail(error);
  if (!data) return null;
  return {
    id: data.id,
    displayName: data.display_name,
    theme: data.theme,
    defaultBpm: data.default_bpm,
  };
}

export async function updateProfile(patch: {
  displayName?: string;
  theme?: string;
  defaultBpm?: number;
}): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (patch.displayName !== undefined) payload.display_name = patch.displayName;
  if (patch.theme !== undefined) payload.theme = patch.theme;
  if (patch.defaultBpm !== undefined) payload.default_bpm = patch.defaultBpm;

  const { data: userData, error: userError } = await getSupabase().auth.getUser();
  if (userError) fail(userError);
  if (!userData.user) throw new Error('Not signed in');

  const { error } = await getSupabase()
    .from('profiles')
    .update(payload)
    .eq('id', userData.user.id);
  if (error) fail(error);
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

/**
 * Deletes the account and every row owned by it.
 *
 * Runs through the `delete-account` edge function because removing an
 * auth.users row requires the service role, which never leaves the server.
 */
export async function deleteAccount(): Promise<void> {
  const supabase = getSupabase();
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) throw new Error('Not signed in');

  const { error } = await supabase.functions.invoke('delete-account', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (error) {
    const message = await error?.context?.text?.().catch(() => '');
    throw new Error(message || error.message || 'Could not delete the account');
  }

  await supabase.auth.signOut().catch(() => undefined);
}
