/**
 * Application store.
 *
 * A single React context holds the project, the transport state and the UI
 * selections. Every mutation goes through `commit`, which records an undo
 * snapshot, so the whole app is undoable from one place.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  History,
  createProject,
  serializeProject,
  deserializeProject,
  type ProjectData,
  type Note,
  type Pattern,
  type TrackData,
  type InsertSlotData,
  type PlaylistClip,
} from '@kidz/core';

import { THEMES, type Theme } from './theme';
import {
  archiveProject,
  createProject as createCloudProject,
  deleteProject as deleteCloudProject,
  getProject,
  listProjects,
  updateProject,
  type ProjectSummary,
} from './supabase/api';
import { getSupabase } from './supabase/client';

export type Screen =
  | 'studio'
  | 'pianoroll'
  | 'drums'
  | 'playlist'
  | 'mixer'
  | 'library'
  | 'vocal'
  | 'plugins'
  | 'projects'
  | 'settings';

export interface Selection {
  trackId: string | null;
  patternId: string | null;
  /** indices of the selected notes in the piano roll */
  noteIds: string[];
  /** selected insert slot in the mixer */
  insertIndex: number | null;
}

export interface TransportState {
  playing: boolean;
  positionSamples: number;
  positionBeats: number;
  level: number;
}

/** Which side of the sign-in gate the app is on. */
export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

export interface AuthState {
  status: AuthStatus;
  email: string | null;
  userId: string | null;
}

export interface StoreValue {
  project: ProjectData;
  theme: Theme;
  themeName: string;
  screen: Screen;
  selection: Selection;
  transport: TransportState;
  /** true while a modal or panel is open */
  panel: string | null;
  toast: string | null;
  canUndo: boolean;
  canRedo: boolean;

  setScreen: (screen: Screen) => void;
  setTheme: (name: string) => void;
  setPanel: (panel: string | null) => void;
  showToast: (message: string) => void;
  select: (patch: Partial<Selection>) => void;
  clearNoteSelection: () => void;

  /** Replaces the project and records an undo step. */
  commit: (next: ProjectData, options?: { coalesce?: boolean }) => void;
  /** Mutates the project through a draft function and records an undo step. */
  update: (mutator: (draft: ProjectData) => void, options?: { coalesce?: boolean }) => void;
  undo: () => void;
  redo: () => void;
  loadProject: (json: string) => void;
  resetProject: () => void;

  setTransport: (patch: Partial<TransportState>) => void;
  play: () => void;
  pause: () => void;
  stop: () => void;

  /** Cloud session. */
  auth: AuthState;
  authError: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<void>;
  signOut: () => Promise<void>;
  clearAuthError: () => void;

  /** Cloud project storage. */
  cloudProjectId: string | null;
  setCloudProjectId: (id: string | null) => void;
  cloudProjects: ProjectSummary[];
  cloudLoading: boolean;
  saving: boolean;
  dirty: boolean;
  refreshCloudProjects: () => Promise<void>;
  saveToCloud: (options?: { revision?: boolean }) => Promise<void>;
  loadCloudProject: (id: string) => Promise<void>;
  newCloudProject: (title: string) => Promise<void>;
  removeCloudProject: (id: string) => Promise<void>;
  setArchived: (id: string, archived: boolean) => Promise<void>;

  /** Helpers used by many screens. */
  currentPattern: Pattern | undefined;
  currentTrack: TrackData | undefined;
  trackById: (id: string) => TrackData | undefined;
  patternById: (id: string) => Pattern | undefined;
  insertByIndex: (index: number) => InsertSlotData | undefined;
}

const StoreContext = createContext<StoreValue | null>(null);

/** Deep clone that also serves as the undo snapshot format. */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [project, setProject] = useState<ProjectData>(() => createProject('My First Beat'));
  const [themeName, setThemeName] = useState<string>('underground');
  const [screen, setScreen] = useState<Screen>('studio');
  const [selection, setSelection] = useState<Selection>({
    trackId: null,
    patternId: null,
    noteIds: [],
    insertIndex: null,
  });
  const [transport, setTransportState] = useState<TransportState>({
    playing: false,
    positionSamples: 0,
    positionBeats: 0,
    level: 0,
  });
  const [panel, setPanel] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);

  const historyRef = useRef(new History<ProjectData>(clone(project), { limit: 120 }));
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [auth, setAuth] = useState<AuthState>({
    status: 'loading',
    email: null,
    userId: null,
  });
  const [authError, setAuthError] = useState<string | null>(null);
  const [cloudProjectId, setCloudProjectId] = useState<string | null>(null);
  const [cloudProjects, setCloudProjects] = useState<ProjectSummary[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const commit = useCallback((next: ProjectData, options?: { coalesce?: boolean }) => {
    historyRef.current.push(clone(next), options);
    setProject(clone(next));
    setDirty(true);
    setHistoryVersion((v) => v + 1);
  }, []);

  const update = useCallback(
    (mutator: (draft: ProjectData) => void, options?: { coalesce?: boolean }) => {
      const draft = clone(project);
      mutator(draft);
      draft.updatedAt = new Date().toISOString();
      commit(draft, options);
    },
    [project, commit],
  );

  const undo = useCallback(() => {
    const previous = historyRef.current.undo();
    if (!previous) return;
    setProject(clone(previous));
    setHistoryVersion((v) => v + 1);
  }, []);

  const redo = useCallback(() => {
    const next = historyRef.current.redo();
    if (!next) return;
    setProject(clone(next));
    setHistoryVersion((v) => v + 1);
  }, []);

  const loadProject = useCallback((json: string) => {
    const parsed = deserializeProject(json);
    historyRef.current = new History<ProjectData>(clone(parsed), { limit: 120 });
    setProject(clone(parsed));
    setSelection({ trackId: null, patternId: null, noteIds: [], insertIndex: null });
    setHistoryVersion((v) => v + 1);
  }, []);

  const resetProject = useCallback(() => {
    const fresh = createProject('My First Beat');
    historyRef.current = new History<ProjectData>(clone(fresh), { limit: 120 });
    setProject(clone(fresh));
    setHistoryVersion((v) => v + 1);
  }, []);

  const setTransport = useCallback((patch: Partial<TransportState>) => {
    setTransportState((prev) => ({ ...prev, ...patch }));
  }, []);

  const play = useCallback(() => {
    setTransportState((prev) => ({ ...prev, playing: true }));
  }, []);

  const pause = useCallback(() => {
    setTransportState((prev) => ({ ...prev, playing: false }));
  }, []);

  const stop = useCallback(() => {
    setTransportState((prev) => ({ ...prev, playing: false, positionSamples: 0, positionBeats: 0 }));
  }, []);

  const select = useCallback((patch: Partial<Selection>) => {
    setSelection((prev) => ({ ...prev, ...patch }));
  }, []);

  const clearNoteSelection = useCallback(() => {
    setSelection((prev) => ({ ...prev, noteIds: [] }));
  }, []);

  // ------------------------------------------------------------------
  // Supabase session
  // ------------------------------------------------------------------

  useEffect(() => {
    let active = true;
    const supabase = getSupabase();

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return;
        setAuth(
          data.session
            ? {
                status: 'signedIn',
                email: data.session.user.email ?? null,
                userId: data.session.user.id,
              }
            : { status: 'signedOut', email: null, userId: null },
        );
      })
      .catch(() => {
        if (active) setAuth({ status: 'signedOut', email: null, userId: null });
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, session) => {
      setAuth(
        session
          ? {
              status: 'signedIn',
              email: session.user.email ?? null,
              userId: session.user.id,
            }
          : { status: 'signedOut', email: null, userId: null },
      );
      if (!session) {
        setCloudProjectId(null);
        setCloudProjects([]);
      }
    });

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    setAuthError(null);
    const { error } = await getSupabase().auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) setAuthError(error.message);
  }, []);

  const signUp = useCallback(
    async (email: string, password: string, displayName: string) => {
      setAuthError(null);
      const { error } = await getSupabase().auth.signUp({
        email: email.trim(),
        password,
        options: { data: { display_name: displayName.trim() } },
      });
      if (error) setAuthError(error.message);
    },
    [],
  );

  const signOut = useCallback(async () => {
    setAuthError(null);
    await getSupabase().auth.signOut().catch(() => undefined);
    setCloudProjectId(null);
    setCloudProjects([]);
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  // ------------------------------------------------------------------
  // Cloud projects
  // ------------------------------------------------------------------

  const refreshCloudProjects = useCallback(async () => {
    setCloudLoading(true);
    try {
      setCloudProjects(await listProjects(false));
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not list projects');
    } finally {
      setCloudLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (auth.status === 'signedIn') void refreshCloudProjects();
  }, [auth.status, refreshCloudProjects]);

  const saveToCloud = useCallback(
    async (options?: { revision?: boolean }) => {
      setSaving(true);
      try {
        if (cloudProjectId) {
          await updateProject(cloudProjectId, project, {
            keepRevision: options?.revision ?? true,
          });
        } else {
          const created = await createCloudProject(project);
          setCloudProjectId(created.id);
        }
        setDirty(false);
        showToast('Saved to the cloud');
        await refreshCloudProjects();
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Save failed');
      } finally {
        setSaving(false);
      }
    },
    [cloudProjectId, project, refreshCloudProjects, showToast],
  );

  const loadCloudProject = useCallback(
    async (id: string) => {
      setSaving(true);
      try {
        const loaded = await getProject(id);
        const json = serializeProject(loaded.data);
        historyRef.current = new History<ProjectData>(clone(loaded.data), { limit: 120 });
        setProject(clone(loaded.data));
        setSelection({ trackId: null, patternId: null, noteIds: [], insertIndex: null });
        setCloudProjectId(id);
        setDirty(false);
        setHistoryVersion((v) => v + 1);
        showToast(`Opened "${loaded.title}"`);
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not open the project');
      } finally {
        setSaving(false);
      }
    },
    [showToast],
  );

  const newCloudProject = useCallback(
    async (title: string) => {
      const fresh = createProject(title.trim() || 'Untitled');
      loadProject(serializeProject(fresh));
      setCloudProjectId(null);
      setDirty(true);
    },
    [loadProject],
  );

  const removeCloudProject = useCallback(
    async (id: string) => {
      try {
        await deleteCloudProject(id);
        if (cloudProjectId === id) setCloudProjectId(null);
        await refreshCloudProjects();
        showToast('Project deleted');
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not delete');
      }
    },
    [cloudProjectId, refreshCloudProjects, showToast],
  );

  const setArchived = useCallback(
    async (id: string, archived: boolean) => {
      try {
        await archiveProject(id, archived);
        await refreshCloudProjects();
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not update');
      }
    },
    [refreshCloudProjects, showToast],
  );

  const theme = THEMES[themeName] ?? THEMES.underground;

  const value = useMemo<StoreValue>(() => {
    const currentPattern =
      project.patterns.find((p) => p.id === selection.patternId) ?? project.patterns[0];
    const currentTrack =
      project.tracks.find((t) => t.id === selection.trackId) ?? project.tracks[0];

    return {
      project,
      theme,
      themeName,
      screen,
      selection,
      transport,
      panel,
      toast,
      canUndo: historyRef.current.canUndo,
      canRedo: historyRef.current.canRedo,

      setScreen,
      setTheme: (name: string) => setThemeName(name),
      setPanel,
      showToast,
      select,
      clearNoteSelection,

      commit,
      update,
      undo,
      redo,
      loadProject,
      resetProject,

      setTransport,
      play,
      pause,
      stop,

      auth,
      authError,
      signIn,
      signUp,
      signOut,
      clearAuthError,

      cloudProjectId,
      setCloudProjectId,
      cloudProjects,
      cloudLoading,
      saving,
      dirty,
      refreshCloudProjects,
      saveToCloud,
      loadCloudProject,
      newCloudProject,
      removeCloudProject,
      setArchived,

      currentPattern,
      currentTrack,
      trackById: (id: string) => project.tracks.find((t) => t.id === id),
      patternById: (id: string) => project.patterns.find((p) => p.id === id),
      insertByIndex: (index: number) =>
        currentTrack ? currentTrack.inserts[index] : undefined,
    };
    // historyVersion is intentionally a dependency: it re-renders the undo state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    project, theme, themeName, screen, selection, transport, panel, toast, historyVersion,
    auth, authError, signIn, signUp, signOut, clearAuthError,
    cloudProjectId, cloudProjects, cloudLoading, saving, dirty,
    refreshCloudProjects, saveToCloud, loadCloudProject, newCloudProject,
    removeCloudProject, setArchived,
    commit, update, undo, redo, loadProject, resetProject, setTransport, play, pause, stop,
    select, clearNoteSelection, showToast,
  ]);

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}

/** Serialises the current project for saving or sharing. */
export function projectToJson(project: ProjectData): string {
  return serializeProject(project);
}

/** Extracts every note of a pattern for the piano roll. */
export function patternNotes(pattern: Pattern | undefined): Note[] {
  return pattern?.notes ?? [];
}

/** Extracts the clips of a track for the playlist. */
export function trackClips(project: ProjectData, trackId: string): PlaylistClip[] {
  return project.playlist.filter((c) => c.trackId === trackId);
}
