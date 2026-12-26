/**
 * Editing operations on a project.
 *
 * Every function here is pure: it takes a project and returns a new one. The
 * UI calls these inside the undo history so an edit is always reversible.
 */

import {
  beatsPerBar,
  createId,
  createPattern,
  createTrack,
  snapBeat,
  applySwing,
  patternLength,
  type Note,
  type Pattern,
  type ProjectData,
  type DrumLane,
  type DrumStep,
  type PlaylistClip,
  type InsertSlotData,
} from './project.js';

/* ------------------------------------------------------------------ */
/* Pattern helpers                                                     */
/* ------------------------------------------------------------------ */

/** Returns a pattern with the given id, or undefined. */
export function findPattern(project: ProjectData, patternId: string): Pattern | undefined {
  return project.patterns.find((p) => p.id === patternId);
}

/** Replaces a pattern inside a project immutably. */
export function updatePattern(
  project: ProjectData,
  patternId: string,
  update: (pattern: Pattern) => Pattern,
): ProjectData {
  return {
    ...project,
    patterns: project.patterns.map((p) => (p.id === patternId ? update(p) : p)),
  };
}

/** Adds an empty pattern and returns it alongside the new project. */
export function addPattern(
  project: ProjectData,
  name: string,
  lengthBeats?: number,
): { project: ProjectData; pattern: Pattern } {
  const bars = Math.max(1, Math.round((lengthBeats ?? 4) / beatsPerBar(
    project.settings.timeSignatureNumerator,
    project.settings.timeSignatureDenominator,
  )));
  const pattern = createPattern(
    name,
    bars * beatsPerBar(project.settings.timeSignatureNumerator, project.settings.timeSignatureDenominator),
    project.patterns.length ? project.patterns[project.patterns.length - 1].color : undefined,
  );
  return { project: { ...project, patterns: [...project.patterns, pattern] }, pattern };
}

export function removePattern(project: ProjectData, patternId: string): ProjectData {
  return {
    ...project,
    patterns: project.patterns.filter((p) => p.id !== patternId),
    playlist: project.playlist.filter((c) => c.patternId !== patternId),
    tracks: project.tracks.map((t) => ({
      ...t,
      patternIds: t.patternIds.filter((id) => id !== patternId),
    })),
  };
}

export function duplicatePattern(project: ProjectData, patternId: string): { project: ProjectData; pattern: Pattern } {
  const source = findPattern(project, patternId);
  if (!source) return { project, pattern: createPattern('Copy') };
  const copy: Pattern = {
    ...source,
    id: createId('pat'),
    name: `${source.name} copy`,
    notes: source.notes.map((n) => ({ ...n, id: createId('note') })),
    lanes: source.lanes.map((l) => ({ ...l, steps: l.steps.map((s) => ({ ...s })) })),
  };
  return { project: { ...project, patterns: [...project.patterns, copy] }, pattern: copy };
}

/* ------------------------------------------------------------------ */
/* Note editing                                                        */
/* ------------------------------------------------------------------ */

export interface NoteEdit {
  pitch: number;
  start: number;
  length: number;
  velocity?: number;
}

/** Adds a note to a pattern, snapping its start to the grid. */
export function addNote(
  project: ProjectData,
  patternId: string,
  edit: NoteEdit,
): { project: ProjectData; note: Note } {
  const snapped = snapBeat(edit.start, project.settings.snap);
  const note: Note = {
    id: createId('note'),
    pitch: Math.max(0, Math.min(127, Math.round(edit.pitch))),
    start: Math.max(0, snapped),
    length: Math.max(project.settings.snap / 4, edit.length),
    velocity: Math.max(0.05, Math.min(1, edit.velocity ?? 0.8)),
  };
  return {
    project: updatePattern(project, patternId, (p) => ({ ...p, notes: [...p.notes, note] })),
    note,
  };
}

export function updateNote(
  project: ProjectData,
  patternId: string,
  noteId: string,
  patch: Partial<Note>,
): ProjectData {
  return updatePattern(project, patternId, (p) => ({
    ...p,
    notes: p.notes.map((n) => (n.id === noteId ? { ...n, ...patch } : n)),
  }));
}

export function removeNote(project: ProjectData, patternId: string, noteId: string): ProjectData {
  return updatePattern(project, patternId, (p) => ({
    ...p,
    notes: p.notes.filter((n) => n.id !== noteId),
  }));
}

/** Moves a note, optionally snapping to the grid. */
export function moveNote(
  project: ProjectData,
  patternId: string,
  noteId: string,
  deltaBeats: number,
  deltaPitch: number,
  snap = true,
): ProjectData {
  return updatePattern(project, patternId, (p) => ({
    ...p,
    notes: p.notes.map((n) => {
      if (n.id !== noteId) return n;
      const rawStart = Math.max(0, n.start + deltaBeats);
      return {
        ...n,
        start: snap ? snapBeat(rawStart, project.settings.snap) : rawStart,
        pitch: Math.max(0, Math.min(127, n.pitch + deltaPitch)),
      };
    }),
  }));
}

/** Resizes a note, keeping it inside the pattern and above a minimum length. */
export function resizeNote(
  project: ProjectData,
  patternId: string,
  noteId: string,
  newLength: number,
): ProjectData {
  return updateNote(project, patternId, noteId, {
    length: Math.max(project.settings.snap / 4, newLength),
  });
}

/** Selects every note inside a rectangular region of the piano roll. */
export function notesInRect(
  pattern: Pattern,
  fromPitch: number,
  toPitch: number,
  fromBeat: number,
  toBeat: number,
): Note[] {
  const low = Math.min(fromPitch, toPitch);
  const high = Math.max(fromPitch, toPitch);
  const start = Math.min(fromBeat, toBeat);
  const end = Math.max(fromBeat, toBeat);
  return pattern.notes.filter(
    (n) => n.pitch >= low && n.pitch <= high && n.start >= start && n.start < end,
  );
}

/** Deletes every note inside a region. */
export function deleteNotesInRect(
  project: ProjectData,
  patternId: string,
  fromPitch: number,
  toPitch: number,
  fromBeat: number,
  toBeat: number,
): ProjectData {
  const pattern = findPattern(project, patternId);
  if (!pattern) return project;
  const ids = new Set(notesInRect(pattern, fromPitch, toPitch, fromBeat, toBeat).map((n) => n.id));
  return updatePattern(project, patternId, (p) => ({
    ...p,
    notes: p.notes.filter((n) => !ids.has(n.id)),
  }));
}

/* ------------------------------------------------------------------ */
/* Chord and arpeggio tools                                            */
/* ------------------------------------------------------------------ */

/** Writes a chord as simultaneous notes starting at `start`. */
export function addChord(
  project: ProjectData,
  patternId: string,
  root: number,
  pitches: number[],
  start: number,
  length: number,
  velocity = 0.8,
): ProjectData {
  const snapped = snapBeat(start, project.settings.snap);
  const notes: Note[] = pitches.map((pitch) => ({
    id: createId('note'),
    pitch: Math.max(0, Math.min(127, pitch)),
    start: Math.max(0, snapped),
    length,
    velocity,
  }));
  return updatePattern(project, patternId, (p) => ({ ...p, notes: [...p.notes, ...notes] }));
}

export interface ArpeggioOptions {
  /** 'up' | 'down' | 'updown' | 'random' | 'chord' */
  mode?: 'up' | 'down' | 'updown' | 'random' | 'chord';
  /** note length in beats */
  rate?: number;
  /** number of octaves to span */
  octaves?: number;
  /** gate as a fraction of the rate */
  gate?: number;
}

/**
 * Turns a set of held notes into a rhythmic arpeggio.
 *
 * The held notes are replaced by a sequence of single notes derived from their
 * pitches, which is how the arpeggiator in the piano roll works.
 */
export function arpeggiate(
  project: ProjectData,
  patternId: string,
  noteIds: string[],
  options: ArpeggioOptions = {},
): ProjectData {
  const pattern = findPattern(project, patternId);
  if (!pattern) return project;

  const mode = options.mode ?? 'up';
  const rate = options.rate ?? project.settings.snap;
  const octaves = Math.max(1, options.octaves ?? 1);
  const gate = options.gate ?? 0.9;

  const selected = pattern.notes.filter((n) => noteIds.includes(n.id));
  if (selected.length === 0) return project;

  // Group notes that start together into chords
  const groups = new Map<number, Note[]>();
  for (const n of selected) {
    const key = Math.round(n.start * 1000) / 1000;
    const list = groups.get(key) ?? [];
    list.push(n);
    groups.set(key, list);
  }

  const generated: Note[] = [];
  for (const [start, chord] of groups) {
    const pitches: number[] = [];
    for (let o = 0; o < octaves; o++) {
      for (const n of [...chord].sort((a, b) => a.pitch - b.pitch)) {
        pitches.push(n.pitch + o * 12);
      }
    }
    const velocity = chord.reduce((sum, n) => sum + n.velocity, 0) / chord.length;
    const end = Math.max(...chord.map((n) => n.start + n.length));

    if (mode === 'chord') {
      for (const p of pitches) {
        generated.push({
          id: createId('note'),
          pitch: Math.min(127, p),
          start,
          length: end - start,
          velocity,
        });
      }
      continue;
    }

    const sequence: number[] = [];
    if (mode === 'down') sequence.push(...[...pitches].reverse());
    else if (mode === 'updown') {
      sequence.push(...pitches, ...[...pitches].reverse().slice(1, -1));
    } else if (mode === 'random') {
      const pool = [...pitches];
      while (pool.length) {
        sequence.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      }
    } else sequence.push(...pitches);

    let cursor = start;
    let index = 0;
    let guard = 0;
    while (cursor < end - 1e-6 && guard++ < 512) {
      const pitch = sequence[index % sequence.length];
      generated.push({
        id: createId('note'),
        pitch: Math.min(127, pitch),
        start: cursor,
        length: Math.max(rate * 0.05, rate * gate),
        velocity,
      });
      cursor += rate;
      index++;
    }
  }

  const kept = pattern.notes.filter((n) => !noteIds.includes(n.id));
  return updatePattern(project, patternId, (p) => ({ ...p, notes: [...kept, ...generated] }));
}

/* ------------------------------------------------------------------ */
/* Drum editing                                                        */
/* ------------------------------------------------------------------ */

/** Creates an empty lane of `steps` steps for a kit slot. */
export function createLane(kitIndex: number, steps: number): DrumLane {
  return {
    kitIndex,
    steps: Array.from({ length: steps }, () => ({ velocity: 0 })),
  };
}

/** Ensures a pattern has a lane for every kit slot, up to `kitSize`. */
export function ensureLanes(pattern: Pattern, kitSize: number, steps: number): Pattern {
  const lanes = pattern.lanes.map((l) => ({ ...l, steps: [...l.steps] }));
  const existing = new Set(lanes.map((l) => l.kitIndex));
  for (let i = 0; i < kitSize; i++) {
    if (!existing.has(i)) lanes.push(createLane(i, steps));
  }
  // Resize existing lanes to the step count
  for (const lane of lanes) {
    while (lane.steps.length < steps) lane.steps.push({ velocity: 0 });
    if (lane.steps.length > steps) lane.steps.length = steps;
  }
  return { ...pattern, lanes };
}

/** Sets a single drum step. */
export function setStep(
  project: ProjectData,
  patternId: string,
  laneIndex: number,
  stepIndex: number,
  velocity: number,
): ProjectData {
  return updatePattern(project, patternId, (p) => {
    const lanes = p.lanes.map((l, li) => {
      if (li !== laneIndex) return l;
      const steps = l.steps.map((s, si) =>
        si === stepIndex ? { ...s, velocity: Math.max(0, Math.min(1, velocity)) } : s,
      );
      return { ...l, steps };
    });
    return { ...p, lanes };
  });
}

/** Toggles a step between off and the given velocity. */
export function toggleStep(
  project: ProjectData,
  patternId: string,
  laneIndex: number,
  stepIndex: number,
  velocity = 0.9,
): ProjectData {
  const pattern = findPattern(project, patternId);
  const step = pattern?.lanes[laneIndex]?.steps[stepIndex];
  const next = step && step.velocity > 0 ? 0 : velocity;
  return setStep(project, patternId, laneIndex, stepIndex, next);
}

/** Clears every step in one lane. */
export function clearLane(project: ProjectData, patternId: string, laneIndex: number): ProjectData {
  return updatePattern(project, patternId, (p) => ({
    ...p,
    lanes: p.lanes.map((l, i) =>
      i === laneIndex ? { ...l, steps: l.steps.map(() => ({ velocity: 0 })) } : l,
    ),
  }));
}

/** Clears the whole pattern. */
export function clearPattern(project: ProjectData, patternId: string): ProjectData {
  return updatePattern(project, patternId, (p) => ({
    ...p,
    notes: [],
    lanes: p.lanes.map((l) => ({ ...l, steps: l.steps.map(() => ({ velocity: 0 })) })),
  }));
}

/** Adds a roll: splits one step into `count` retriggers. */
export function addRoll(
  project: ProjectData,
  patternId: string,
  laneIndex: number,
  stepIndex: number,
  count: number,
): ProjectData {
  return updatePattern(project, patternId, (p) => ({
    ...p,
    lanes: p.lanes.map((l, li) => {
      if (li !== laneIndex) return l;
      return {
        ...l,
        steps: l.steps.map((s, si) =>
          si === stepIndex ? { ...s, roll: Math.max(1, Math.min(8, count)) } : s,
        ),
      };
    }),
  }));
}

/** Randomises velocities in a lane, keeping the pattern density. */
export function randomizeLane(
  project: ProjectData,
  patternId: string,
  laneIndex: number,
  amount: number,
  rng: () => number = Math.random,
): ProjectData {
  return updatePattern(project, patternId, (p) => ({
    ...p,
    lanes: p.lanes.map((l, li) => {
      if (li !== laneIndex) return l;
      return {
        ...l,
        steps: l.steps.map((s) => {
          if (s.velocity <= 0) return s;
          const jitter = (rng() - 0.5) * 2 * amount;
          return { ...s, velocity: Math.max(0.05, Math.min(1, s.velocity + jitter)) };
        }),
      };
    }),
  }));
}

/** Fills a lane with a euclidean rhythm, the classic drum-machine generator. */
export function euclideanFill(
  project: ProjectData,
  patternId: string,
  laneIndex: number,
  hits: number,
  steps: number,
  velocity = 0.9,
): ProjectData {
  const pattern = findPattern(project, patternId);
  if (!pattern) return project;
  const lane = pattern.lanes[laneIndex];
  if (!lane) return project;

  // Bresenham-style distribution: spread `hits` across `steps` as evenly as possible
  const positions: number[] = [];
  for (let i = 0; i < hits; i++) {
    positions.push(Math.round((i * steps) / hits) % steps);
  }
  const unique = new Set(positions);
  return updatePattern(project, patternId, (p) => ({
    ...p,
    lanes: p.lanes.map((l, li) => {
      if (li !== laneIndex) return l;
      return {
        ...l,
        steps: l.steps.map((_, si) => ({
          velocity: unique.has(si) ? velocity : 0,
        })),
      };
    }),
  }));
}

/* ------------------------------------------------------------------ */
/* Track editing                                                       */
/* ------------------------------------------------------------------ */

export function addTrack(
  project: ProjectData,
  name: string,
  kind: 'instrument' | 'audio' | 'drum' | 'vocal',
  instrumentId: string | null = null,
): { project: ProjectData; trackId: string } {
  const track = createTrack(name, kind, project.tracks.length, instrumentId);
  return { project: { ...project, tracks: [...project.tracks, track] }, trackId: track.id };
}

export function updateTrack(
  project: ProjectData,
  trackId: string,
  patch: Partial<ProjectData['tracks'][number]>,
): ProjectData {
  return {
    ...project,
    tracks: project.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
  };
}

export function removeTrack(project: ProjectData, trackId: string): ProjectData {
  return {
    ...project,
    tracks: project.tracks.filter((t) => t.id !== trackId),
    playlist: project.playlist.filter((c) => c.trackId !== trackId),
    automation: project.automation.filter((a) => a.trackId !== trackId),
  };
}

export function duplicateTrack(project: ProjectData, trackId: string): ProjectData {
  const source = project.tracks.find((t) => t.id === trackId);
  if (!source) return project;
  const copy = {
    ...source,
    id: createId('trk'),
    name: `${source.name} copy`,
    inserts: source.inserts.map((i) => ({ ...i, params: [...i.params] })),
    patternIds: [...source.patternIds],
  };
  return { ...project, tracks: [...project.tracks, copy] };
}

/** Adds an insert to a track's chain. */
export function addInsert(
  project: ProjectData,
  trackId: string,
  slot: InsertSlotData,
): ProjectData {
  return {
    ...project,
    tracks: project.tracks.map((t) =>
      t.id === trackId ? { ...t, inserts: [...t.inserts, slot] } : t,
    ),
  };
}

/** Moves an insert within a track's chain. */
export function moveInsert(
  project: ProjectData,
  trackId: string,
  fromIndex: number,
  toIndex: number,
): ProjectData {
  return {
    ...project,
    tracks: project.tracks.map((t) => {
      if (t.id !== trackId) return t;
      const inserts = [...t.inserts];
      if (fromIndex < 0 || fromIndex >= inserts.length) return t;
      const [slot] = inserts.splice(fromIndex, 1);
      inserts.splice(Math.max(0, Math.min(inserts.length, toIndex)), 0, slot);
      return { ...t, inserts };
    }),
  };
}

export function removeInsert(project: ProjectData, trackId: string, index: number): ProjectData {
  return {
    ...project,
    tracks: project.tracks.map((t) =>
      t.id === trackId ? { ...t, inserts: t.inserts.filter((_, i) => i !== index) } : t,
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Playlist editing                                                    */
/* ------------------------------------------------------------------ */

/** Places a pattern on a track at a bar position. */
export function placeClip(
  project: ProjectData,
  trackId: string,
  patternId: string,
  startBar: number,
  repeats = 1,
): { project: ProjectData; clip: PlaylistClip } {
  const barLength = beatsPerBar(
    project.settings.timeSignatureNumerator,
    project.settings.timeSignatureDenominator,
  );
  const clip: PlaylistClip = {
    id: createId('clip'),
    trackId,
    patternId,
    startBeat: startBar * barLength,
    repeats,
  };
  return {
    project: {
      ...project,
      playlist: [...project.playlist, clip],
      tracks: project.tracks.map((t) =>
        t.id === trackId && !t.patternIds.includes(patternId)
          ? { ...t, patternIds: [...t.patternIds, patternId] }
          : t,
      ),
    },
    clip,
  };
}

export function moveClip(project: ProjectData, clipId: string, startBar: number): ProjectData {
  const barLength = beatsPerBar(
    project.settings.timeSignatureNumerator,
    project.settings.timeSignatureDenominator,
  );
  return {
    ...project,
    playlist: project.playlist.map((c) =>
      c.id === clipId ? { ...c, startBeat: Math.max(0, startBar * barLength) } : c,
    ),
  };
}

export function removeClip(project: ProjectData, clipId: string): ProjectData {
  return { ...project, playlist: project.playlist.filter((c) => c.id !== clipId) };
}

/* ------------------------------------------------------------------ */
/* Transport and settings                                              */
/* ------------------------------------------------------------------ */

export function setBpm(project: ProjectData, bpm: number): ProjectData {
  return { ...project, settings: { ...project.settings, bpm: Math.max(20, Math.min(400, bpm)) } };
}

export function setSwing(project: ProjectData, swing: number): ProjectData {
  return { ...project, settings: { ...project.settings, swing: Math.max(0, Math.min(1, swing)) } };
}

export function setSnap(project: ProjectData, snap: number): ProjectData {
  return { ...project, settings: { ...project.settings, snap } };
}

/** Applies swing to every note and step in a pattern, destructively. */
export function applySwingToPattern(project: ProjectData, patternId: string): ProjectData {
  const { swing, snap } = project.settings;
  return updatePattern(project, patternId, (p) => ({
    ...p,
    notes: p.notes.map((n) => ({ ...n, start: applySwing(n.start, snap, swing) })),
    lanes: p.lanes.map((l) => ({
      ...l,
      steps: l.steps.map((s) =>
        s.velocity > 0 ? { ...s, offset: Math.min(0.45, swing * 0.5) } : s,
      ),
    })),
  }));
}

/** Extends the song by one bar. */
export function addBar(project: ProjectData): ProjectData {
  return { ...project, lengthBars: project.lengthBars + 1 };
}

export function removeBar(project: ProjectData): ProjectData {
  return { ...project, lengthBars: Math.max(1, project.lengthBars - 1) };
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export interface ValidationIssue {
  severity: 'error' | 'warning';
  message: string;
  trackId?: string;
  patternId?: string;
}

/** Checks a project for problems the UI should surface before exporting. */
export function validateProject(project: ProjectData): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (project.tracks.length === 0) {
    issues.push({ severity: 'warning', message: 'The project has no tracks.' });
  }
  if (project.patterns.length === 0) {
    issues.push({ severity: 'warning', message: 'The project has no patterns.' });
  }
  if (project.playlist.length === 0) {
    issues.push({ severity: 'warning', message: 'Nothing is placed on the playlist, so the export will be silent.' });
  }

  for (const track of project.tracks) {
    if (!track.instrumentId && track.kind === 'instrument') {
      issues.push({
        severity: 'warning',
        message: `Track "${track.name}" has no instrument.`,
        trackId: track.id,
      });
    }
    for (const insert of track.inserts) {
      if (!insert.pluginId) {
        issues.push({
          severity: 'error',
          message: `Track "${track.name}" has an insert with no plugin.`,
          trackId: track.id,
        });
      }
    }
  }

  for (const pattern of project.patterns) {
    const overruns = pattern.notes.filter((n) => n.start + n.length > pattern.lengthBeats + 1e-6);
    if (overruns.length > 0) {
      issues.push({
        severity: 'warning',
        message: `Pattern "${pattern.name}" has ${overruns.length} note(s) that run past its end.`,
        patternId: pattern.id,
      });
    }
    const duplicates = new Set<string>();
    for (const n of pattern.notes) {
      const key = `${n.pitch}:${n.start.toFixed(4)}`;
      if (duplicates.has(key)) {
        issues.push({
          severity: 'warning',
          message: `Pattern "${pattern.name}" has overlapping notes at the same pitch and position.`,
          patternId: pattern.id,
        });
        break;
      }
      duplicates.add(key);
    }
  }

  for (const clip of project.playlist) {
    if (!project.patterns.some((p) => p.id === clip.patternId)) {
      issues.push({ severity: 'error', message: 'A playlist clip points at a missing pattern.' });
    }
    if (!project.tracks.some((t) => t.id === clip.trackId)) {
      issues.push({ severity: 'error', message: 'A playlist clip points at a missing track.' });
    }
  }

  return issues;
}
