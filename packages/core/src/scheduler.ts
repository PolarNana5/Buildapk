/**
 * Transport scheduler.
 *
 * Converts musical time (bars, beats, steps) into audio sample positions and
 * back, and walks a timeline producing the note events a renderer needs.
 *
 * All timing is derived from a single sample counter so the playhead, the
 * metronome and the note dispatch can never drift apart.
 */

import type { Note } from './project.js';
import { beatsPerBar, patternLength, songLength } from './project.js';
import type { ProjectData, PlaylistClip, Pattern } from './project.js';

export interface SchedulerOptions {
  sampleRate: number;
  blockSize: number;
}

/** One scheduled note, ready to hand to a voice. */
export interface ScheduledNote {
  /** absolute sample position of the note-on */
  startSample: number;
  /** absolute sample position of the note-off */
  endSample: number;
  pitch: number;
  velocity: number;
  trackId: string;
  patternId: string;
  noteId: string;
}

/** One scheduled drum hit. */
export interface ScheduledHit {
  startSample: number;
  endSample: number;
  kitIndex: number;
  velocity: number;
  trackId: string;
  laneIndex: number;
}

export interface ScheduledTick {
  /** sample position of this tick */
  sample: number;
  /** musical position */
  bar: number;
  beat: number;
  /** fractional position within the bar, 0..1 */
  barProgress: number;
  /** true when this tick lands on a beat boundary */
  onBeat: boolean;
  /** true when this tick lands on a bar boundary */
  onBar: boolean;
  /** beat index within the bar, 0-based */
  beatInBar: number;
}

export class Scheduler {
  private sampleRate: number;
  private blockSize: number;
  private bpm: number;
  private numerator: number;
  private denominator: number;
  private swing: number;

  /** absolute sample position of the transport */
  private position = 0;
  private playing = false;

  constructor(options: SchedulerOptions) {
    this.sampleRate = options.sampleRate;
    this.blockSize = options.blockSize;
    this.bpm = 140;
    this.numerator = 4;
    this.denominator = 4;
    this.swing = 0;
  }

  get sampleRateValue(): number {
    return this.sampleRate;
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
  }

  setTempo(bpm: number): void {
    this.bpm = Math.max(20, Math.min(400, bpm));
  }

  setTimeSignature(numerator: number, denominator: number): void {
    this.numerator = Math.max(1, Math.min(32, numerator));
    this.denominator = Math.max(1, Math.min(32, denominator));
  }

  setSwing(swing: number): void {
    this.swing = Math.max(0, Math.min(1, swing));
  }

  get beatsPerBarValue(): number {
    return beatsPerBar(this.numerator, this.denominator);
  }

  /** Samples per beat at the current tempo. */
  get samplesPerBeat(): number {
    return (60 / this.bpm) * this.sampleRate;
  }

  /** Samples per bar at the current tempo and signature. */
  get samplesPerBar(): number {
    return this.samplesPerBeat * this.beatsPerBarValue;
  }

  get positionSamples(): number {
    return this.position;
  }

  get positionBeats(): number {
    return this.position / this.samplesPerBeat;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  start(fromSample = 0): void {
    this.position = Math.max(0, fromSample);
    this.playing = true;
  }

  stop(): void {
    this.playing = false;
    this.position = 0;
  }

  pause(): void {
    this.playing = false;
  }

  seek(sample: number): void {
    this.position = Math.max(0, sample);
  }

  seekToBeat(beat: number): void {
    this.position = Math.max(0, beat * this.samplesPerBeat);
  }

  /** Advances the transport by one block and returns the new position. */
  advance(frames: number): number {
    this.position += frames;
    return this.position;
  }

  /**
   * Walks the transport over `frames` samples, invoking `callback` for every
   * beat boundary crossed. Used for the metronome and the playhead UI.
   */
  forEachBeatBoundary(
    frames: number,
    callback: (tick: ScheduledTick) => void,
    subdivisions = 1,
  ): void {
    const start = this.position;
    const end = start + frames;
    const step = this.samplesPerBeat / Math.max(1, subdivisions);
    if (step <= 0) return;

    // First boundary at or after `start`
    let boundary = Math.ceil(start / step) * step;
    let guard = 0;
    while (boundary < end && guard++ < 4096) {
      const beat = boundary / this.samplesPerBeat;
      const bar = Math.floor(beat / this.beatsPerBarValue);
      const beatInBar = Math.floor(beat % this.beatsPerBarValue);
      callback({
        sample: Math.round(boundary - start),
        bar,
        beat,
        barProgress: (beat % this.beatsPerBarValue) / this.beatsPerBarValue,
        onBeat: Math.abs(beat - Math.round(beat)) < 1e-6,
        onBar: Math.abs(beat % this.beatsPerBarValue) < 1e-6,
        beatInBar,
      });
      boundary += step;
    }
  }

  /** Formats a sample position as bars:beats:ticks for the transport display. */
  formatPosition(sample = this.position): string {
    const beat = sample / this.samplesPerBeat;
    const bar = Math.floor(beat / this.beatsPerBarValue) + 1;
    const beatInBar = Math.floor(beat % this.beatsPerBarValue) + 1;
    const tick = Math.floor((beat % 1) * 960);
    return `${bar}.${beatInBar}.${tick.toString().padStart(3, '0')}`;
  }
}

/* ------------------------------------------------------------------ */
/* Timeline flattening                                                 */
/* ------------------------------------------------------------------ */

export interface FlattenOptions {
  /** grid used for swing, in beats */
  grid?: number;
  swing?: number;
  /** cap on total events, to protect against pathological projects */
  maxEvents?: number;
}

/**
 * Flattens a project's playlist into a chronological list of notes and hits.
 *
 * The result is independent of block size, so the same list drives both
 * real-time playback and offline rendering.
 */
export function flattenProject(
  project: ProjectData,
  options: FlattenOptions = {},
): { notes: ScheduledNote[]; hits: ScheduledHit[]; totalBeats: number } {
  const settings = project.settings;
  const spb = (60 / settings.bpm) * 44100; // sample rate is filled in by the caller
  void spb;
  const swing = options.swing ?? settings.swing;
  const grid = options.grid ?? settings.snap;
  const maxEvents = options.maxEvents ?? 200000;

  const notes: ScheduledNote[] = [];
  const hits: ScheduledHit[] = [];

  for (const clip of project.playlist) {
    const pattern = project.patterns.find((p) => p.id === clip.patternId);
    if (!pattern) continue;
    const track = project.tracks.find((t) => t.id === clip.trackId);
    if (!track) continue;

    const length = patternLength(pattern);
    for (let repeat = 0; repeat < clip.repeats; repeat++) {
      const offsetBeats = clip.startBeat + repeat * length;

      for (const note of pattern.notes) {
        if (note.muted) continue;
        const start = offsetBeats + note.start;
        notes.push({
          startSample: start,
          endSample: start + note.length,
          pitch: note.pitch,
          velocity: note.velocity,
          trackId: track.id,
          patternId: pattern.id,
          noteId: note.id,
        });
        if (notes.length > maxEvents) break;
      }

      for (let laneIndex = 0; laneIndex < pattern.lanes.length; laneIndex++) {
        const lane = pattern.lanes[laneIndex];
        const steps = lane.steps.length;
        if (steps === 0) continue;
        const stepBeats = length / steps;
        for (let s = 0; s < steps; s++) {
          const step = lane.steps[s];
          if (!step || step.velocity <= 0) continue;
          let start = offsetBeats + s * stepBeats + (step.offset ?? 0) * stepBeats;
          start = applySwingToBeats(start, grid, swing);
          const duration = (step.length ?? 0.9) * stepBeats;
          hits.push({
            startSample: start,
            endSample: start + duration,
            kitIndex: lane.kitIndex,
            velocity: step.velocity,
            trackId: track.id,
            laneIndex,
          });
          if (hits.length > maxEvents) break;
        }
      }
    }
  }

  notes.sort((a, b) => a.startSample - b.startSample);
  hits.sort((a, b) => a.startSample - b.startSample);

  return { notes, hits, totalBeats: songLength(project) };
}

/** Applies swing to a beat position using the same rule as the project model. */
export function applySwingToBeats(beat: number, grid: number, amount: number): number {
  if (amount <= 0 || grid <= 0) return beat;
  const pair = grid * 2;
  const within = beat % pair;
  if (within < grid) return beat;
  const shift = grid * 0.5 * amount;
  return Math.min(beat + shift, Math.floor(beat / pair) * pair + pair - 1e-6);
}

/**
 * Converts flattened beat positions to sample positions for a given sample rate.
 * Kept separate so the same flattened list can be rendered at any rate.
 */
export function toSamples(
  notes: ScheduledNote[],
  hits: ScheduledHit[],
  bpm: number,
  sampleRate: number,
): { notes: ScheduledNote[]; hits: ScheduledHit[] } {
  const spb = (60 / bpm) * sampleRate;
  return {
    notes: notes.map((n) => ({
      ...n,
      startSample: Math.round(n.startSample * spb),
      endSample: Math.round(n.endSample * spb),
    })),
    hits: hits.map((h) => ({
      ...h,
      startSample: Math.round(h.startSample * spb),
      endSample: Math.round(h.endSample * spb),
    })),
  };
}

/**
 * Splits a note list into per-block chunks.
 *
 * Each block carries the note-ons and note-offs that fall inside it, which is
 * exactly what the renderer needs to stay sample-accurate.
 */
export interface BlockEvents {
  noteOns: Array<{ sample: number; note: ScheduledNote }>;
  noteOffs: Array<{ sample: number; note: ScheduledNote }>;
  hits: Array<{ sample: number; hit: ScheduledHit }>;
}

export function blockEvents(
  notes: ScheduledNote[],
  hits: ScheduledHit[],
  blockStart: number,
  blockFrames: number,
  state: { noteCursor: number; offCursor: number; hitCursor: number },
): BlockEvents {
  const blockEnd = blockStart + blockFrames;
  const result: BlockEvents = { noteOns: [], noteOffs: [], hits: [] };

  while (state.noteCursor < notes.length && notes[state.noteCursor].startSample < blockEnd) {
    const n = notes[state.noteCursor];
    if (n.startSample >= blockStart) {
      result.noteOns.push({ sample: n.startSample - blockStart, note: n });
    }
    state.noteCursor++;
  }

  // Note-offs are not pre-sorted, so scan the window each block. The list is
  // short per block because notes are ordered by start.
  for (const n of notes) {
    if (n.endSample >= blockStart && n.endSample < blockEnd) {
      result.noteOffs.push({ sample: n.endSample - blockStart, note: n });
    }
  }

  while (state.hitCursor < hits.length && hits[state.hitCursor].startSample < blockEnd) {
    const h = hits[state.hitCursor];
    if (h.startSample >= blockStart) {
      result.hits.push({ sample: h.startSample - blockStart, hit: h });
    }
    state.hitCursor++;
  }

  return result;
}

/** Total number of notes in a pattern. */
export function countNotes(pattern: Pattern): number {
  return pattern.notes.length;
}

/** Total number of active drum steps in a pattern. */
export function countHits(pattern: Pattern): number {
  let count = 0;
  for (const lane of pattern.lanes) {
    for (const step of lane.steps) if (step.velocity > 0) count++;
  }
  return count;
}

/** Notes of a pattern that fall outside the pattern length. */
export function overrunningNotes(pattern: Pattern): Note[] {
  return pattern.notes.filter((n) => n.start + n.length > pattern.lengthBeats + 1e-6);
}

/** Clips that reference a missing pattern or track. */
export function orphanClips(project: ProjectData): PlaylistClip[] {
  return project.playlist.filter(
    (c) =>
      !project.patterns.some((p) => p.id === c.patternId) ||
      !project.tracks.some((t) => t.id === c.trackId),
  );
}
