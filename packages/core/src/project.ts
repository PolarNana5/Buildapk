/**
 * Project data model.
 *
 * Everything the studio shows on screen and everything the renderer needs
 * lives in these plain objects, so a project can be serialised to JSON,
 * stored in Supabase Storage, and restored byte-for-byte.
 */

export type NoteName =
  | 'C' | 'C#' | 'D' | 'D#' | 'E' | 'F' | 'F#'
  | 'G' | 'G#' | 'A' | 'A#' | 'B';

export const NOTE_NAMES: NoteName[] = [
  'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B',
];

/** MIDI note number for a pitch name and octave (C4 = 60). */
export function noteToMidi(name: NoteName, octave: number): number {
  return (octave + 1) * 12 + NOTE_NAMES.indexOf(name);
}

export function midiToNote(midi: number): { name: NoteName; octave: number } {
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  return {
    name: NOTE_NAMES[((clamped % 12) + 12) % 12],
    octave: Math.floor(clamped / 12) - 1,
  };
}

export function midiToName(midi: number): string {
  const { name, octave } = midiToNote(midi);
  return `${name}${octave}`;
}

/* ------------------------------------------------------------------ */
/* Notes and patterns                                                  */
/* ------------------------------------------------------------------ */

/** A single note in a piano-roll pattern. */
export interface Note {
  id: string;
  /** MIDI note number, 0..127 */
  pitch: number;
  /** start position in beats from the pattern start */
  start: number;
  /** length in beats */
  length: number;
  /** 0..1 */
  velocity: number;
  /** 0..1 micro-timing offset; positive is later */
  humanize?: number;
  /** 0..1, used by the arpeggiator and chord generator */
  muted?: boolean;
}

/** A step in the drum sequencer grid. */
export interface DrumStep {
  /** 0..1 velocity; 0 means the step is off */
  velocity: number;
  /** 0..1 micro-timing offset within the step */
  offset?: number;
  /** number of retriggers inside the step (rolls) */
  roll?: number;
  /** 0..1 length of the hit relative to the step */
  length?: number;
}

export interface DrumLane {
  /** index into the drum machine's kit */
  kitIndex: number;
  steps: DrumStep[];
}

export interface Pattern {
  id: string;
  name: string;
  /** length in beats (a multiple of the bar length) */
  lengthBeats: number;
  /** piano roll notes */
  notes: Note[];
  /** drum lanes, one per kit slot */
  lanes: DrumLane[];
  color: string;
}

/* ------------------------------------------------------------------ */
/* Tracks and the mixer                                                */
/* ------------------------------------------------------------------ */

export type TrackKind = 'instrument' | 'audio' | 'drum' | 'vocal';

export interface InsertSlotData {
  pluginId: string;
  enabled: boolean;
  inputDb: number;
  outputDb: number;
  wet: number;
  params: number[];
}

export interface TrackData {
  id: string;
  name: string;
  kind: TrackKind;
  /** plugin id of the instrument, when kind is 'instrument' or 'drum' */
  instrumentId: string | null;
  /** asset id of the audio clip, when kind is 'audio' or 'vocal' */
  assetId: string | null;
  color: string;
  volumeDb: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  sendLevel: number;
  inserts: InsertSlotData[];
  /** pattern ids assigned to this track, in playlist order */
  patternIds: string[];
}

/* ------------------------------------------------------------------ */
/* Automation                                                          */
/* ------------------------------------------------------------------ */

export interface AutomationPoint {
  /** beat position */
  beat: number;
  value: number;
}

export interface AutomationLane {
  id: string;
  /** which parameter is automated */
  target: string;
  trackId: string;
  slotIndex: number;
  paramIndex: number;
  points: AutomationPoint[];
  /** 'hold' steps to the next value, 'linear' ramps */
  curve: 'hold' | 'linear';
}

/* ------------------------------------------------------------------ */
/* Playlist                                                            */
/* ------------------------------------------------------------------ */

export interface PlaylistClip {
  id: string;
  trackId: string;
  patternId: string;
  /** start beat on the timeline */
  startBeat: number;
  /** how many times the pattern repeats */
  repeats: number;
}

/* ------------------------------------------------------------------ */
/* Project                                                             */
/* ------------------------------------------------------------------ */

export interface ProjectSettings {
  bpm: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  /** 0..1, applied to every step and note */
  swing: number;
  /** grid resolution in beats, e.g. 0.25 for a sixteenth */
  snap: number;
  metronome: boolean;
  loop: boolean;
  /** master insert chain */
  masterInserts: InsertSlotData[];
  masterVolumeDb: number;
}

export interface ProjectData {
  id: string;
  name: string;
  /** owner profile id */
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  settings: ProjectSettings;
  tracks: TrackData[];
  patterns: Pattern[];
  playlist: PlaylistClip[];
  automation: AutomationLane[];
  /** free-form colour theme chosen by the user */
  theme: Record<string, string>;
  /** number of bars in the song */
  lengthBars: number;
}

/* ------------------------------------------------------------------ */
/* Factories                                                           */
/* ------------------------------------------------------------------ */

let idCounter = 0;

/** Monotonic id generator; stable enough for a single session. */
export function createId(prefix: string): string {
  idCounter++;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export const TRACK_COLORS = [
  '#a855f7', '#ec4899', '#f43f5e', '#f97316', '#eab308',
  '#22c55e', '#14b8a6', '#06b6d4', '#6366f1', '#8b5cf6',
];

export function defaultSettings(): ProjectSettings {
  return {
    bpm: 140,
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    swing: 0,
    snap: 0.25,
    metronome: true,
    loop: true,
    masterInserts: [],
    masterVolumeDb: 0,
  };
}

export function createPattern(name: string, lengthBeats = 4, color = TRACK_COLORS[0]): Pattern {
  return {
    id: createId('pat'),
    name,
    lengthBeats,
    notes: [],
    lanes: [],
    color,
  };
}

export function createTrack(
  name: string,
  kind: TrackKind,
  index: number,
  instrumentId: string | null = null,
): TrackData {
  return {
    id: createId('trk'),
    name,
    kind,
    instrumentId,
    assetId: null,
    color: TRACK_COLORS[index % TRACK_COLORS.length],
    volumeDb: 0,
    pan: 0,
    muted: false,
    solo: false,
    sendLevel: 0,
    inserts: [],
    patternIds: [],
  };
}

export function createProject(name: string, ownerId = 'local'): ProjectData {
  const now = new Date().toISOString();
  return {
    id: createId('proj'),
    name,
    ownerId,
    createdAt: now,
    updatedAt: now,
    settings: defaultSettings(),
    tracks: [],
    patterns: [],
    playlist: [],
    automation: [],
    theme: {},
    lengthBars: 8,
  };
}

/* ------------------------------------------------------------------ */
/* Musical helpers                                                     */
/* ------------------------------------------------------------------ */

/** Beats in one bar for the given time signature. */
export function beatsPerBar(numerator: number, denominator: number): number {
  return (numerator * 4) / denominator;
}

/** Seconds per beat at the given tempo. */
export function secondsPerBeat(bpm: number): number {
  return 60 / bpm;
}

/** Snaps a beat position to the nearest grid line. */
export function snapBeat(beat: number, grid: number): number {
  if (grid <= 0) return beat;
  return Math.round(beat / grid) * grid;
}

/**
 * Applies swing to a position: odd subdivisions of the grid are pushed later.
 * `amount` is 0..1 where 0.5 is a hard shuffle.
 */
export function applySwing(beat: number, grid: number, amount: number): number {
  if (amount <= 0 || grid <= 0) return beat;
  const pair = grid * 2;
  const within = beat % pair;
  if (within < grid) return beat;
  // Second half of each pair: shift later by up to half a grid step
  const shift = grid * 0.5 * amount;
  return Math.min(beat + shift, Math.floor(beat / pair) * pair + pair - 1e-6);
}

/** Quantises every note in a pattern to the grid. */
export function quantizePattern(pattern: Pattern, grid: number, strength = 1): Pattern {
  const notes = pattern.notes.map((n) => {
    const target = snapBeat(n.start, grid);
    return { ...n, start: n.start + (target - n.start) * strength };
  });
  return { ...pattern, notes };
}

/** Adds small random timing and velocity variations to humanise a pattern. */
export function humanizePattern(
  pattern: Pattern,
  timingAmount: number,
  velocityAmount: number,
  rng: () => number = Math.random,
): Pattern {
  const notes = pattern.notes.map((n) => {
    const jitter = (rng() - 0.5) * 2 * timingAmount;
    const velJitter = (rng() - 0.5) * 2 * velocityAmount;
    return {
      ...n,
      start: Math.max(0, n.start + jitter),
      velocity: Math.max(0.05, Math.min(1, n.velocity + velJitter)),
    };
  });
  return { ...pattern, notes };
}

/** Transposes every note, clamping to the MIDI range. */
export function transposePattern(pattern: Pattern, semitones: number): Pattern {
  return {
    ...pattern,
    notes: pattern.notes.map((n) => ({
      ...n,
      pitch: Math.max(0, Math.min(127, n.pitch + semitones)),
    })),
  };
}

/** Scales every note position and length, e.g. to double the tempo feel. */
export function scalePatternTiming(pattern: Pattern, factor: number): Pattern {
  return {
    ...pattern,
    lengthBeats: pattern.lengthBeats * factor,
    notes: pattern.notes.map((n) => ({
      ...n,
      start: n.start * factor,
      length: Math.max(0.01, n.length * factor),
    })),
  };
}

/** Total length of a pattern in beats, accounting for notes that overrun. */
export function patternLength(pattern: Pattern): number {
  let end = pattern.lengthBeats;
  for (const n of pattern.notes) end = Math.max(end, n.start + n.length);
  return end;
}

/** Total length of the song in beats, following the playlist. */
export function songLength(project: ProjectData): number {
  const barLength = beatsPerBar(
    project.settings.timeSignatureNumerator,
    project.settings.timeSignatureDenominator,
  );
  let end = project.lengthBars * barLength;
  for (const clip of project.playlist) {
    const pattern = project.patterns.find((p) => p.id === clip.patternId);
    if (!pattern) continue;
    const length = patternLength(pattern) * clip.repeats;
    end = Math.max(end, clip.startBeat + length);
  }
  return end;
}

/** Finds the pattern a clip refers to. */
export function clipPattern(project: ProjectData, clip: PlaylistClip): Pattern | undefined {
  return project.patterns.find((p) => p.id === clip.patternId);
}

/** All notes of a track on the timeline, flattened from its playlist clips. */
export function trackNotesOnTimeline(
  project: ProjectData,
  trackId: string,
): Array<{ note: Note; beat: number; trackId: string; patternId: string }> {
  const out: Array<{ note: Note; beat: number; trackId: string; patternId: string }> = [];
  for (const clip of project.playlist) {
    if (clip.trackId !== trackId) continue;
    const pattern = clipPattern(project, clip);
    if (!pattern) continue;
    const length = patternLength(pattern);
    for (let r = 0; r < clip.repeats; r++) {
      const offset = clip.startBeat + r * length;
      for (const note of pattern.notes) {
        if (note.muted) continue;
        out.push({ note, beat: offset + note.start, trackId, patternId: pattern.id });
      }
    }
  }
  return out.sort((a, b) => a.beat - b.beat);
}

/* ------------------------------------------------------------------ */
/* Chord and scale helpers                                             */
/* ------------------------------------------------------------------ */

export const SCALES: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  'natural minor': [0, 2, 3, 5, 7, 8, 10],
  'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
  'melodic minor': [0, 2, 3, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  'minor pentatonic': [0, 3, 5, 7, 10],
  'major pentatonic': [0, 2, 4, 7, 9],
  blues: [0, 3, 5, 6, 7, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

export const CHORDS: Record<string, number[]> = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  'major 7': [0, 4, 7, 11],
  'minor 7': [0, 3, 7, 10],
  'dominant 7': [0, 4, 7, 10],
  'major 9': [0, 4, 7, 11, 14],
  'minor 9': [0, 3, 7, 10, 14],
  'minor 6': [0, 3, 7, 9],
  'major 6': [0, 4, 7, 9],
};

/** Builds the notes of a chord rooted at `root` with the given quality. */
export function buildChord(root: number, quality: string): number[] {
  const intervals = CHORDS[quality] ?? CHORDS.major;
  return intervals.map((i) => root + i);
}

/**
 * Snaps a pitch to the nearest note of a scale rooted at `root`.
 *
 * Ties round down: a pitch exactly between two scale notes takes the lower one,
 * so the result is deterministic and predictable while dragging.
 */
export function snapToScale(pitch: number, root: number, scale: string): number {
  const intervals = SCALES[scale] ?? SCALES.chromatic;
  let best = pitch;
  let bestDistance = 13;
  for (let octave = -1; octave <= 1; octave++) {
    for (const interval of intervals) {
      const candidate = root + interval + octave * 12;
      const distance = Math.abs(candidate - pitch);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
  }
  return best;
}

/** True when a pitch belongs to the scale. */
export function isInScale(pitch: number, root: number, scale: string): boolean {
  const intervals = SCALES[scale] ?? SCALES.chromatic;
  const relative = ((pitch - root) % 12 + 12) % 12;
  return intervals.includes(relative);
}

/* ------------------------------------------------------------------ */
/* Serialisation                                                       */
/* ------------------------------------------------------------------ */

const PROJECT_VERSION = 1;

/** Serialises a project to a JSON string for storage. */
export function serializeProject(project: ProjectData): string {
  return JSON.stringify({ version: PROJECT_VERSION, project }, null, 2);
}

/** Parses a project, filling in anything missing from older saves. */
export function deserializeProject(json: string): ProjectData {
  const parsed = JSON.parse(json) as { version?: number; project?: ProjectData } | ProjectData;
  const project = 'project' in parsed && parsed.project ? parsed.project : (parsed as ProjectData);
  return normalizeProject(project);
}

/** Fills defaults so a hand-written or older project file still loads. */
export function normalizeProject(project: ProjectData): ProjectData {
  const base = createProject(project.name ?? 'Untitled', project.ownerId ?? 'local');
  return {
    ...base,
    ...project,
    settings: { ...base.settings, ...(project.settings ?? {}) },
    tracks: (project.tracks ?? []).map((t) => ({
      ...createTrack(t.name ?? 'Track', t.kind ?? 'instrument', 0),
      ...t,
      inserts: t.inserts ?? [],
      patternIds: t.patternIds ?? [],
    })),
    patterns: (project.patterns ?? []).map((p) => ({
      ...createPattern(p.name ?? 'Pattern', p.lengthBeats ?? 4),
      ...p,
      notes: p.notes ?? [],
      lanes: p.lanes ?? [],
    })),
    playlist: project.playlist ?? [],
    automation: project.automation ?? [],
    theme: project.theme ?? {},
    lengthBars: project.lengthBars ?? 8,
  };
}
