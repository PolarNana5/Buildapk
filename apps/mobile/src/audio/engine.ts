/**
 * Audio engine bridge.
 *
 * The DSP and project packages are pure TypeScript and run anywhere. This
 * module is the only place that touches a platform audio API, so the rest of
 * the app can be written once and run on native and web.
 *
 * On web it uses the Web Audio API. On native it talks to the Expo audio
 * module when one is installed, and otherwise falls back to offline rendering
 * so the app stays usable.
 */

import {
  ChannelStrip,
  MasterBus,
  OfflineRenderer,
  PluginChain,
  registerBuiltinPlugins,
  listPlugins,
  createProcessor,
  AudioAsset,
  type AudioBlock,
  type AudioProcessor,
  type PluginContext,
  type Instrument,
} from '@kidz/dsp';
import type { ProjectData, TrackData } from '@kidz/core';

export interface EngineCallbacks {
  /** called after each rendered block with the master peak level, 0..1 */
  onLevel?: (level: number) => void;
  /** called when the transport position changes, in samples */
  onPosition?: (sample: number) => void;
  onError?: (message: string) => void;
}

export interface EngineState {
  running: boolean;
  sampleRate: number;
  positionSamples: number;
  bpm: number;
  playing: boolean;
}

let registered = false;

function ensureRegistered(): void {
  if (registered) return;
  registerBuiltinPlugins();
  registered = true;
}

/** The set of plugins available to the UI. */
export function getPluginCatalogue() {
  ensureRegistered();
  return listPlugins();
}

export function getPluginDefinition(id: string) {
  ensureRegistered();
  const all = listPlugins();
  return all.find((p) => p.id === id);
}

/**
 * Builds a live channel strip from a project track, including its insert chain.
 */
export function buildStrip(track: TrackData, sampleRate: number): ChannelStrip {
  const strip = new ChannelStrip(track.name, 0, sampleRate);
  if (track.instrumentId) {
    try {
      strip.setInstrument(track.instrumentId);
    } catch {
      // An unknown instrument id leaves the strip silent rather than crashing.
    }
  }
  strip.chain.restore(
    track.inserts.map((i) => ({
      pluginId: i.pluginId,
      enabled: i.enabled,
      inputDb: i.inputDb,
      outputDb: i.outputDb,
      wet: i.wet,
      params: i.params,
    })),
  );
  strip.volumeDb = track.volumeDb;
  strip.pan = track.pan;
  strip.muted = track.muted;
  strip.solo = track.solo;
  return strip;
}

/**
 * The live engine.
 *
 * Holds the channel strips, the master bus and the transport. Rendering is
 * driven by the host: on web a ScriptProcessor or AudioWorklet calls
 * `renderBlock`, and on native the audio module does the same.
 */
export class KidzEngine {
  private strips: ChannelStrip[] = [];
  private master = new MasterBus();
  private project: ProjectData | null = null;
  private sampleRate: number;
  private blockSize: number;
  private block: AudioBlock;
  private sum: AudioBlock;
  private position = 0;
  private playing = false;
  private callbacks: EngineCallbacks;
  private ctx: PluginContext;
  private noteEvents: Array<{ sample: number; trackIndex: number; note: number; velocity: number; on: boolean }> = [];
  private eventCursor = 0;
  private lastLevel = 0;

  constructor(options: { sampleRate?: number; blockSize?: number; callbacks?: EngineCallbacks } = {}) {
    ensureRegistered();
    this.sampleRate = options.sampleRate ?? 44100;
    this.blockSize = options.blockSize ?? 256;
    this.callbacks = options.callbacks ?? {};
    this.block = {
      left: new Float32Array(this.blockSize),
      right: new Float32Array(this.blockSize),
      frames: this.blockSize,
    };
    this.sum = {
      left: new Float32Array(this.blockSize),
      right: new Float32Array(this.blockSize),
      frames: this.blockSize,
    };
    this.ctx = {
      sampleRate: this.sampleRate,
      maxBlockSize: this.blockSize,
      transport: {
        bpm: 140,
        timeSignatureNumerator: 4,
        timeSignatureDenominator: 4,
        sampleTime: 0,
        sampleInBar: 0,
        isPlaying: false,
        isRendering: false,
        swing: 0,
      },
    };
  }

  get state(): EngineState {
    return {
      running: true,
      sampleRate: this.sampleRate,
      positionSamples: this.position,
      bpm: this.project?.settings.bpm ?? 140,
      playing: this.playing,
    };
  }

  /**
   * A fingerprint of the parts of a project that require rebuilding the strips.
   *
   * Parameter and fader edits must NOT rebuild anything: doing so would drop
   * every live voice mid-playback. Only track membership, instrument choice and
   * insert membership change the graph.
   */
  static structureKey(project: ProjectData): string {
    const tracks = project.tracks
      .map((t) => `${t.id}:${t.instrumentId ?? ''}:${t.inserts.map((i) => i.pluginId).join('|')}`)
      .join(',');
    const master = project.settings.masterInserts.map((i) => i.pluginId).join('|');
    return `${tracks};;${master}`;
  }

  /**
   * A fingerprint of everything that affects note scheduling: the playlist,
   * the pattern contents and the tempo.
   */
  static timelineKey(project: ProjectData): string {
    const clips = project.playlist
      .map((c) => `${c.id}:${c.trackId}:${c.patternId}:${c.startBeat}:${c.repeats}`)
      .join(',');
    const notes = project.patterns
      .map(
        (p) =>
          `${p.id}:${p.lengthBeats}:${p.notes
            .map((n) => `${n.pitch}@${n.start}+${n.length}=${n.velocity}${n.muted ? 'm' : ''}`)
            .join(';')}:${p.lanes
            .map((l) => l.steps.map((s) => s.velocity).join(''))
            .join('|')}`,
      )
      .join(',');
    return `${project.settings.bpm};;${clips};;${notes}`;
  }

  /** Loads a project and rebuilds the strips. */
  loadProject(project: ProjectData): void {
    this.project = project;
    this.ctx.transport.bpm = project.settings.bpm;
    this.ctx.transport.timeSignatureNumerator = project.settings.timeSignatureNumerator;
    this.ctx.transport.timeSignatureDenominator = project.settings.timeSignatureDenominator;
    this.ctx.transport.swing = project.settings.swing;
    this.rebuild();
  }

  /** Rebuilds the strips from the current project, keeping the position. */
  rebuild(): void {
    if (!this.project) return;
    this.strips = this.project.tracks.map((t, i) => {
      const strip = buildStrip(t, this.sampleRate);
      return strip;
    });
    this.master.chain.restore(this.project.settings.masterInserts.map((i) => ({
      pluginId: i.pluginId,
      enabled: i.enabled,
      inputDb: i.inputDb,
      outputDb: i.outputDb,
      wet: i.wet,
      params: i.params,
    })));
    this.master.volumeDb = this.project.settings.masterVolumeDb;
    this.scheduleNotes();
  }

  /**
   * Re-flattens the playlist into note events.
   *
   * Called when notes, patterns or clips change but the track graph does not,
   * so editing a melody does not rebuild (and therefore interrupt) the voices.
   */
  reschedule(): void {
    this.scheduleNotes();
  }

  /** Flattens the project's playlist into sample-accurate note events. */
  private scheduleNotes(): void {
    this.noteEvents = [];
    this.eventCursor = 0;
    if (!this.project) return;

    const spb = (60 / this.project.settings.bpm) * this.sampleRate;
    for (let trackIndex = 0; trackIndex < this.project.tracks.length; trackIndex++) {
      const track = this.project.tracks[trackIndex];
      const strip = this.strips[trackIndex];
      if (!strip?.instrument) continue;

      for (const clip of this.project.playlist) {
        if (clip.trackId !== track.id) continue;
        const pattern = this.project.patterns.find((p) => p.id === clip.patternId);
        if (!pattern) continue;
        const length = Math.max(
          pattern.lengthBeats,
          ...pattern.notes.map((n) => n.start + n.length),
        );
        for (let repeat = 0; repeat < clip.repeats; repeat++) {
          const offset = clip.startBeat + repeat * length;
          for (const note of pattern.notes) {
            if (note.muted) continue;
            const start = Math.round((offset + note.start) * spb);
            const end = Math.round((offset + note.start + note.length) * spb);
            this.noteEvents.push({ sample: start, trackIndex, note: note.pitch, velocity: note.velocity, on: true });
            this.noteEvents.push({ sample: end, trackIndex, note: note.pitch, velocity: 0, on: false });
          }
        }
      }
    }
    this.noteEvents.sort((a, b) => a.sample - b.sample);
  }

  /**
   * Applies a project's non-structural state to the live graph.
   *
   * Called on every edit. It pushes fader, pan, mute, solo and insert
   * parameters into the processors that already exist, so a knob turned during
   * playback is audible immediately and no voice is interrupted.
   */
  syncParams(project: ProjectData): void {
    this.project = project;
    this.ctx.transport.bpm = project.settings.bpm;
    this.ctx.transport.timeSignatureNumerator = project.settings.timeSignatureNumerator;
    this.ctx.transport.timeSignatureDenominator = project.settings.timeSignatureDenominator;
    this.ctx.transport.swing = project.settings.swing;

    for (let i = 0; i < this.strips.length; i++) {
      const strip = this.strips[i];
      const track = project.tracks[i];
      if (!track) continue;
      strip.volumeDb = track.volumeDb;
      strip.pan = track.pan;
      strip.muted = track.muted;
      strip.solo = track.solo;

      // Match insert slots by position and push their live parameter values
      const slots = strip.chain.slots;
      for (let s = 0; s < slots.length && s < track.inserts.length; s++) {
        const slot = slots[s];
        const data = track.inserts[s];
        if (slot.pluginId !== data.pluginId) continue;
        slot.enabled = data.enabled;
        slot.inputDb = data.inputDb;
        slot.outputDb = data.outputDb;
        slot.wet = data.wet;
        for (let p = 0; p < data.params.length; p++) {
          slot.processor.setParam(p, data.params[p]);
        }
        slot.params = [...data.params];
      }
    }

    const masterSlots = this.master.chain.slots;
    for (let s = 0; s < masterSlots.length && s < project.settings.masterInserts.length; s++) {
      const slot = masterSlots[s];
      const data = project.settings.masterInserts[s];
      if (slot.pluginId !== data.pluginId) continue;
      slot.enabled = data.enabled;
      slot.inputDb = data.inputDb;
      slot.outputDb = data.outputDb;
      slot.wet = data.wet;
      for (let p = 0; p < data.params.length; p++) {
        slot.processor.setParam(p, data.params[p]);
      }
      slot.params = [...data.params];
    }
    this.master.volumeDb = project.settings.masterVolumeDb;
  }

  /** Starts playback from the current position. */
  play(): void {
    this.playing = true;
    this.ctx.transport.isPlaying = true;
  }

  pause(): void {
    this.playing = false;
    this.ctx.transport.isPlaying = false;
  }

  stop(): void {
    this.playing = false;
    this.ctx.transport.isPlaying = false;
    this.position = 0;
    this.eventCursor = 0;
    for (const strip of this.strips) strip.instrument?.allNotesOff();
  }

  seek(sample: number): void {
    this.position = Math.max(0, sample);
    // Re-scan the event list to find the cursor for the new position
    this.eventCursor = 0;
    while (
      this.eventCursor < this.noteEvents.length &&
      this.noteEvents[this.eventCursor].sample < this.position
    ) {
      this.eventCursor++;
    }
  }

  /**
   * Renders one block. Called by the host audio callback.
   * Returns the master peak for the meter.
   */
  renderBlock(): number {
    const frames = this.blockSize;
    this.block.frames = frames;
    this.sum.frames = frames;
    this.ctx.transport.sampleTime = this.position;
    this.ctx.transport.isPlaying = this.playing;

    // Dispatch note events that fall inside this block
    if (this.playing) {
      const blockEnd = this.position + frames;
      while (
        this.eventCursor < this.noteEvents.length &&
        this.noteEvents[this.eventCursor].sample < blockEnd
      ) {
        const ev = this.noteEvents[this.eventCursor];
        if (ev.sample >= this.position) {
          const inst = this.strips[ev.trackIndex]?.instrument;
          if (inst) {
            if (ev.on) inst.noteOn(ev.note, ev.velocity);
            else inst.noteOff(ev.note);
          }
        }
        this.eventCursor++;
      }
    }

    this.sum.left.fill(0);
    this.sum.right.fill(0);

    const anySolo = this.project?.tracks.some((t) => t.solo) ?? false;
    for (let i = 0; i < this.strips.length; i++) {
      const strip = this.strips[i];
      const track = this.project?.tracks[i];
      const audible = anySolo ? (track?.solo ?? false) : !(track?.muted ?? false);
      if (!audible) {
        // Keep the instrument releasing its notes so tails do not hang
        if (strip.instrument) strip.instrument.process(this.block, this.block, this.ctx);
        continue;
      }
      strip.process(this.block, this.ctx);
      for (let s = 0; s < frames; s++) {
        this.sum.left[s] += this.block.left[s];
        this.sum.right[s] += this.block.right[s];
      }
    }

    this.master.process(this.sum, this.ctx);
    this.position += frames;
    this.lastLevel = Math.max(this.master.peakL, this.master.peakR);
    this.callbacks.onLevel?.(this.lastLevel);
    this.callbacks.onPosition?.(this.position);
    return this.lastLevel;
  }

  /** The rendered block, for the host to copy into its output buffer. */
  get output(): AudioBlock {
    return this.sum;
  }

  get level(): number {
    return this.lastLevel;
  }

  /** Renders the whole project to memory. Used for export and bounce. */
  renderOffline(project: ProjectData, onProgress?: (fraction: number) => void): {
    left: Float32Array;
    right: Float32Array;
    sampleRate: number;
    frames: number;
  } {
    const renderer = new OfflineRenderer(this.sampleRate, 512);
    const tracks = project.tracks.map((t) => {
      const strip = buildStrip(t, this.sampleRate);
      const notes = project.playlist
        .filter((c) => c.trackId === t.id)
        .flatMap((clip) => {
          const pattern = project.patterns.find((p) => p.id === clip.patternId);
          if (!pattern) return [];
          const length = Math.max(
            pattern.lengthBeats,
            ...pattern.notes.map((n) => n.start + n.length),
          );
          const out: Array<{ note: number; velocity: number; startBeat: number; lengthBeats: number }> = [];
          for (let repeat = 0; repeat < clip.repeats; repeat++) {
            for (const note of pattern.notes) {
              if (note.muted) continue;
              out.push({
                note: note.pitch,
                velocity: note.velocity,
                startBeat: clip.startBeat + repeat * length + note.start,
                lengthBeats: note.length,
              });
            }
          }
          return out;
        });
      return { strip, notes };
    });

    const master = new MasterBus();
    master.chain.restore(project.settings.masterInserts.map((i) => ({
      pluginId: i.pluginId,
      enabled: i.enabled,
      inputDb: i.inputDb,
      outputDb: i.outputDb,
      wet: i.wet,
      params: i.params,
    })));
    master.volumeDb = project.settings.masterVolumeDb;

    const barLength = (project.settings.timeSignatureNumerator * 4) / project.settings.timeSignatureDenominator;
    let totalBeats = project.lengthBars * barLength;
    for (const clip of project.playlist) {
      const pattern = project.patterns.find((p) => p.id === clip.patternId);
      if (!pattern) continue;
      const length = Math.max(pattern.lengthBeats, ...pattern.notes.map((n) => n.start + n.length));
      totalBeats = Math.max(totalBeats, clip.startBeat + length * clip.repeats);
    }

    const result = renderer.render(tracks, project.settings.bpm, totalBeats, master);
    onProgress?.(1);
    return result;
  }
}

/**
 * Encodes a rendered buffer as a 16-bit PCM WAV file.
 * Returns a base64 string so it can be written with the file system API.
 */
export function encodeWavBase64(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): string {
  const frames = left.length;
  const bytesPerSample = 2;
  const blockAlign = bytesPerSample * 2;
  const dataSize = frames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 4;
  }

  return arrayBufferToBase64(buffer);
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  // `btoa` exists on web; on native the global may be missing.
  const g = globalThis as unknown as { btoa?: (s: string) => string };
  if (typeof g.btoa === 'function') return g.btoa(binary);
  return Buffer.from(binary, 'binary').toString('base64');
}

/** Creates an audio asset from raw samples, for the sampler and drum machine. */
export function createAsset(
  name: string,
  sampleRate: number,
  left: Float32Array,
  right?: Float32Array,
): AudioAsset {
  return new AudioAsset(name, sampleRate, left, right);
}
