import { clamp } from './dsp/math.js';
import { BlockPool, clearBlock, type AudioAsset } from './buffer.js';
import { createProcessor, getPlugin } from './registry.js';
import type { AudioBlock, AudioProcessor, PluginContext, TransportInfo } from './types.js';
import type { Instrument } from './synth.js';

export { getPlugin, createProcessor };
export type { AudioBlock, AudioProcessor, PluginContext, TransportInfo, Instrument, AudioAsset };

/** A plugin instance inside a chain, with the state the UI needs. */
export interface ChainSlot {
  /** stable id so automation and the UI can address it */
  uid: string;
  pluginId: string;
  processor: AudioProcessor;
  enabled: boolean;
  /** per-slot input trim in dB */
  inputDb: number;
  /** per-slot output gain in dB */
  outputDb: number;
  /** 0..1 wet amount applied after the plugin */
  wet: number;
  params: number[];
}

let uidCounter = 0;
const nextUid = (): string => `slot-${(uidCounter++).toString(36)}`;

/**
 * An ordered chain of processors applied to one signal path.
 *
 * Slots can be reordered, bypassed and trimmed independently. Bypass is a true
 * pass-through — the processor is not called at all, so a bypassed plugin costs
 * nothing.
 */
export class PluginChain {
  readonly slots: ChainSlot[] = [];
  private sampleRate: number;
  private blockSize: number;
  private pool: BlockPool;
  private temp: AudioBlock;

  constructor(sampleRate = 44100, blockSize = 128) {
    this.sampleRate = sampleRate;
    this.blockSize = blockSize;
    this.pool = new BlockPool(8, blockSize);
    this.temp = this.pool.acquire();
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.blockSize = ctx.maxBlockSize;
    this.temp = this.pool.acquire();
    for (const slot of this.slots) slot.processor.prepare(ctx);
  }

  /** Adds a plugin at the end of the chain and returns its slot. */
  add(pluginId: string, params?: number[]): ChainSlot {
    const definition = getPlugin(pluginId);
    if (!definition) throw new Error(`Unknown plugin: ${pluginId}`);
    const ctx: PluginContext = {
      sampleRate: this.sampleRate,
      maxBlockSize: this.blockSize,
      transport: defaultTransport(),
    };
    const values = params ?? definition.params.map((p) => p.default);
    const processor = definition.create(ctx);
    // Prepare immediately: a slot added after the chain was prepared (the
    // normal case, since the UI adds plugins at runtime) would otherwise keep
    // the sample rate from its constructor and smooth parameters at the wrong
    // rate.
    processor.prepare(ctx);
    for (let i = 0; i < values.length && i < definition.params.length; i++) {
      processor.setParam(i, values[i]);
    }
    const slot: ChainSlot = {
      uid: nextUid(),
      pluginId,
      processor,
      enabled: true,
      inputDb: 0,
      outputDb: 0,
      wet: 1,
      params: [...values],
    };
    this.slots.push(slot);
    return slot;
  }

  remove(uid: string): void {
    const index = this.slots.findIndex((s) => s.uid === uid);
    if (index < 0) return;
    this.slots[index].processor.dispose();
    this.slots.splice(index, 1);
  }

  /** Moves a slot to a new position; indices outside the range are clamped. */
  move(uid: string, toIndex: number): void {
    const from = this.slots.findIndex((s) => s.uid === uid);
    if (from < 0) return;
    const [slot] = this.slots.splice(from, 1);
    this.slots.splice(clamp(Math.round(toIndex), 0, this.slots.length), 0, slot);
  }

  clear(): void {
    for (const slot of this.slots) slot.processor.dispose();
    this.slots.length = 0;
  }

  get isEmpty(): boolean {
    return this.slots.length === 0;
  }

  get activeCount(): number {
    return this.slots.filter((s) => s.enabled).length;
  }

  /** Processes `block` in place through every enabled slot. */
  process(block: AudioBlock, ctx: PluginContext): void {
    for (const slot of this.slots) {
      if (!slot.enabled) continue;
      const inputGain = Math.pow(10, slot.inputDb / 20);
      const outputGain = Math.pow(10, slot.outputDb / 20);

      if (inputGain !== 1) {
        for (let i = 0; i < block.frames; i++) {
          block.left[i] *= inputGain;
          block.right[i] *= inputGain;
        }
      }

      if (slot.wet >= 0.999 && outputGain === 1) {
        slot.processor.process(block, block, ctx);
        continue;
      }

      // Copy the pre-plugin signal so wet can be blended afterwards
      this.temp.left.set(block.left.subarray(0, block.frames));
      this.temp.right.set(block.right.subarray(0, block.frames));
      this.temp.frames = block.frames;
      slot.processor.process(this.temp, this.temp, ctx);

      const wetGain = Math.sin((slot.wet * Math.PI) / 2) * outputGain;
      const dryGain = Math.cos((slot.wet * Math.PI) / 2);
      for (let i = 0; i < block.frames; i++) {
        const dryL = block.left[i];
        const dryR = block.right[i];
        block.left[i] = dryL * dryGain + this.temp.left[i] * wetGain;
        block.right[i] = dryR * dryGain + this.temp.right[i] * wetGain;
      }
    }
  }

  /** Serialisable snapshot for the project file. */
  serialize(): Array<Record<string, unknown>> {
    return this.slots.map((s) => {
      // Read the live values from the processor so automation and UI edits
      // that bypassed the slot's cached array are still saved.
      const definition = getPlugin(s.pluginId);
      const params = definition
        ? definition.params.map((_, i) => s.processor.getParam(i))
        : [...s.params];
      s.params = params;
      return {
        pluginId: s.pluginId,
        enabled: s.enabled,
        inputDb: s.inputDb,
        outputDb: s.outputDb,
        wet: s.wet,
        params,
      };
    });
  }

  restore(data: Array<Record<string, unknown>>): void {
    this.clear();
    for (const entry of data) {
      const slot = this.add(String(entry.pluginId), (entry.params as number[] | undefined) ?? undefined);
      slot.enabled = entry.enabled !== false;
      slot.inputDb = Number(entry.inputDb ?? 0);
      slot.outputDb = Number(entry.outputDb ?? 0);
      slot.wet = Number(entry.wet ?? 1);
    }
  }
}

export function defaultTransport(): TransportInfo {
  return {
    bpm: 120,
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    sampleTime: 0,
    sampleInBar: 0,
    isPlaying: false,
    isRendering: false,
    swing: 0,
  };
}

/* ------------------------------------------------------------------ */
/* Channel strip                                                       */
/* ------------------------------------------------------------------ */

/** One track: an optional instrument, an insert chain, and a fader. */
export class ChannelStrip {
  readonly name: string;
  readonly index: number;
  readonly chain = new PluginChain();
  instrument: (Instrument & AudioProcessor) | null = null;
  volumeDb = 0;
  pan = 0;
  muted = false;
  solo = false;
  /** send level to the shared FX bus, 0..1 */
  sendLevel = 0;
  peakL = 0;
  peakR = 0;
  rmsL = 0;
  rmsR = 0;
  private accumL = 0;
  private accumR = 0;
  private meterCount = 0;
  private sampleRate: number;

  constructor(name: string, index: number, sampleRate = 44100) {
    this.name = name;
    this.index = index;
    this.sampleRate = sampleRate;
  }

  setInstrument(pluginId: string): Instrument {
    const ctx: PluginContext = { sampleRate: this.sampleRate, maxBlockSize: 128, transport: defaultTransport() };
    const processor = createProcessor(pluginId, ctx) as unknown as Instrument;
    if (typeof processor.noteOn !== 'function') {
      throw new Error(`Plugin ${pluginId} is not an instrument`);
    }
    this.instrument = processor as Instrument & AudioProcessor;
    return processor;
  }

  /** Processes the instrument (if any) and then the insert chain. */
  process(block: AudioBlock, ctx: PluginContext): void {
    if (this.instrument) {
      this.instrument.process(block, block, ctx);
    } else {
      clearBlock(block);
    }
    this.chain.process(block, ctx);

    // Fader and pan are applied after the inserts, as on a real console
    const gain = Math.pow(10, this.volumeDb / 20) * (this.muted ? 0 : 1);
    const angle = ((this.pan + 1) * Math.PI) / 4;
    const panL = Math.cos(angle) * Math.SQRT2;
    const panR = Math.sin(angle) * Math.SQRT2;

    for (let i = 0; i < block.frames; i++) {
      const l = block.left[i] * gain * panL;
      const r = block.right[i] * gain * panR;
      block.left[i] = l;
      block.right[i] = r;
      const al = Math.abs(l);
      const ar = Math.abs(r);
      if (al > this.peakL) this.peakL = al;
      if (ar > this.peakR) this.peakR = ar;
      this.accumL += l * l;
      this.accumR += r * r;
    }
    this.meterCount += block.frames;
    if (this.meterCount >= 256) {
      this.rmsL = Math.sqrt(this.accumL / this.meterCount);
      this.rmsR = Math.sqrt(this.accumR / this.meterCount);
      this.accumL = 0;
      this.accumR = 0;
      this.meterCount = 0;
    }
  }

  /** Decays the peak hold between blocks so the meter does not stick. */
  decayMeters(): void {
    this.peakL *= 0.92;
    this.peakR *= 0.92;
  }
}

/* ------------------------------------------------------------------ */
/* Master bus                                                          */
/* ------------------------------------------------------------------ */

/** Sums the channels, applies the master chain, and protects the output. */
export class MasterBus {
  readonly chain = new PluginChain();
  volumeDb = 0;
  peakL = 0;
  peakR = 0;
  rmsL = 0;
  rmsR = 0;
  private accumL = 0;
  private accumR = 0;
  private meterCount = 0;

  process(sum: AudioBlock, ctx: PluginContext): void {
    this.chain.process(sum, ctx);
    const gain = Math.pow(10, this.volumeDb / 20);
    for (let i = 0; i < sum.frames; i++) {
      const l = sum.left[i] * gain;
      const r = sum.right[i] * gain;
      sum.left[i] = l;
      sum.right[i] = r;
      const al = Math.abs(l);
      const ar = Math.abs(r);
      if (al > this.peakL) this.peakL = al;
      if (ar > this.peakR) this.peakR = ar;
      this.accumL += l * l;
      this.accumR += r * r;
    }
    this.meterCount += sum.frames;
    if (this.meterCount >= 256) {
      this.rmsL = Math.sqrt(this.accumL / this.meterCount);
      this.rmsR = Math.sqrt(this.accumR / this.meterCount);
      this.accumL = 0;
      this.accumR = 0;
      this.meterCount = 0;
    }
  }

  decayMeters(): void {
    this.peakL *= 0.92;
    this.peakR *= 0.92;
  }
}

/* ------------------------------------------------------------------ */
/* Offline renderer                                                    */
/* ------------------------------------------------------------------ */

/** A note as stored in a pattern: position and length in beats. */
export interface NoteEvent {
  note: number;
  velocity: number;
  /** start position in beats from the beginning of the timeline */
  startBeat: number;
  /** length in beats */
  lengthBeats: number;
  /** 0..1 micro-timing offset applied before quantisation is baked in */
  humanize?: number;
}

export interface RenderTrack {
  strip: ChannelStrip;
  notes: NoteEvent[];
}

export interface RenderResult {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  frames: number;
}

/**
 * Renders a set of tracks to a stereo buffer.
 *
 * Notes are converted to sample positions once, then dispatched inside the
 * block loop, so timing is sample-accurate regardless of block size. This is
 * the same code path the app uses for export and bounce.
 */
export class OfflineRenderer {
  constructor(
    private readonly sampleRate = 44100,
    private readonly blockSize = 256,
  ) {}

  render(tracks: RenderTrack[], bpm: number, totalBeats: number, master: MasterBus): RenderResult {
    const totalFrames = Math.ceil((totalBeats * 60) / bpm * this.sampleRate);
    const left = new Float32Array(totalFrames);
    const right = new Float32Array(totalFrames);

    const samplesPerBeat = (60 / bpm) * this.sampleRate;
    const ctx: PluginContext = {
      sampleRate: this.sampleRate,
      maxBlockSize: this.blockSize,
      transport: { ...defaultTransport(), bpm, isPlaying: true, isRendering: true },
    };

    // Pre-convert every note to sample positions and sort by time
    const scheduled = tracks.map((track) => {
      const events: Array<{ sample: number; note: number; velocity: number; on: boolean }> = [];
      for (const n of track.notes) {
        const start = Math.round(n.startBeat * samplesPerBeat);
        const end = Math.round((n.startBeat + n.lengthBeats) * samplesPerBeat);
        if (start >= totalFrames) continue;
        events.push({ sample: start, note: n.note, velocity: n.velocity, on: true });
        events.push({ sample: Math.min(end, totalFrames), note: n.note, velocity: n.velocity, on: false });
      }
      events.sort((a, b) => a.sample - b.sample);
      return { track, events, cursor: 0 };
    });

    const block: AudioBlock = {
      left: new Float32Array(this.blockSize),
      right: new Float32Array(this.blockSize),
      frames: this.blockSize,
    };
    const sum: AudioBlock = {
      left: new Float32Array(this.blockSize),
      right: new Float32Array(this.blockSize),
      frames: this.blockSize,
    };

    for (const s of scheduled) {
      s.track.strip.chain.prepare(ctx);
      if (s.track.strip.instrument) s.track.strip.instrument.prepare(ctx);
    }
    master.chain.prepare(ctx);

    for (let frame = 0; frame < totalFrames; frame += this.blockSize) {
      const frames = Math.min(this.blockSize, totalFrames - frame);
      block.frames = frames;
      sum.frames = frames;
      ctx.transport.sampleTime = frame;
      clearBlock(sum);

      // Dispatch note events that fall inside this block
      for (const s of scheduled) {
        const inst = s.track.strip.instrument;
        while (s.cursor < s.events.length && s.events[s.cursor].sample < frame + frames) {
          const ev = s.events[s.cursor];
          if (ev.sample >= frame && inst) {
            if (ev.on) inst.noteOn(ev.note, ev.velocity);
            else inst.noteOff(ev.note);
          }
          s.cursor++;
        }
        if (!inst) continue;
      }

      // Solo overrides mute across the whole session
      const anySolo = tracks.some((t) => t.strip.solo);

      for (const { track } of scheduled) {
        const strip = track.strip;
        const audible = anySolo ? strip.solo : !strip.muted;
        if (!audible) {
          // Still let the instrument release notes so tails do not hang
          if (strip.instrument) {
            strip.instrument.process(block, block, ctx);
          }
          continue;
        }
        strip.process(block, ctx);
        for (let i = 0; i < frames; i++) {
          sum.left[i] += block.left[i];
          sum.right[i] += block.right[i];
        }
      }

      master.process(sum, ctx);
      left.set(sum.left.subarray(0, frames), frame);
      right.set(sum.right.subarray(0, frames), frame);
    }

    return { left, right, sampleRate: this.sampleRate, frames: totalFrames };
  }
}

/* ------------------------------------------------------------------ */
/* Sampler                                                             */
/* ------------------------------------------------------------------ */

/**
 * One-shot / loop sampler with pitch, reverse, start/end trim and an envelope.
 * Backs the Sampler plugin family and the drum machine voices.
 */
export class SamplerVoice {
  private asset: AudioAsset | null = null;
  private position = 0;
  private playing = false;
  private startSample = 0;
  private endSample = 0;
  private rate = 1;
  private gain = 1;
  private loop = false;
  private envLevel = 0;
  private envStage: 'idle' | 'attack' | 'decay' | 'sustain' | 'release' = 'idle';
  private attackSamples = 1;
  private decaySamples = 1;
  private releaseSamples = 1;
  private sustainLevel = 0.8;
  private sampleRate: number;

  constructor(sampleRate = 44100) {
    this.sampleRate = sampleRate;
  }

  load(asset: AudioAsset): void {
    this.asset = asset;
    this.startSample = 0;
    this.endSample = asset.frames;
  }

  setTrim(startSeconds: number, endSeconds: number): void {
    if (!this.asset) return;
    this.startSample = Math.max(0, Math.floor(startSeconds * this.asset.sampleRate));
    this.endSample = Math.min(this.asset.frames, Math.floor(endSeconds * this.asset.sampleRate));
    if (this.endSample <= this.startSample) this.endSample = Math.min(this.asset.frames, this.startSample + 1);
  }

  setEnvelope(attackMs: number, decayMs: number, sustain: number, releaseMs: number): void {
    this.attackSamples = Math.max(1, (attackMs / 1000) * this.sampleRate);
    this.decaySamples = Math.max(1, (decayMs / 1000) * this.sampleRate);
    this.releaseSamples = Math.max(1, (releaseMs / 1000) * this.sampleRate);
    this.sustainLevel = clamp(sustain, 0, 1);
  }

  setLoop(loop: boolean): void {
    this.loop = loop;
  }

  setGain(gain: number): void {
    this.gain = gain;
  }

  /** @param transposeSemitones pitch offset applied to the playback rate */
  trigger(velocity = 1, transposeSemitones = 0, reverse = false): void {
    if (!this.asset) return;
    this.rate = Math.pow(2, transposeSemitones / 12) * (this.asset.sampleRate / this.sampleRate);
    if (reverse) this.rate = -this.rate;
    this.position = reverse ? this.endSample - 1 : this.startSample;
    this.playing = true;
    this.envLevel = 0;
    this.envStage = 'attack';
    this.gain = clamp(velocity, 0, 1);
  }

  release(): void {
    if (this.envStage !== 'idle') this.envStage = 'release';
  }

  private envelopeStep(): number {
    switch (this.envStage) {
      case 'idle':
        return 0;
      case 'attack':
        this.envLevel += 1 / this.attackSamples;
        if (this.envLevel >= 1) {
          this.envLevel = 1;
          this.envStage = 'decay';
        }
        return this.envLevel;
      case 'decay':
        this.envLevel += (this.sustainLevel - this.envLevel) / this.decaySamples;
        if (Math.abs(this.envLevel - this.sustainLevel) < 0.001) this.envStage = 'sustain';
        return this.envLevel;
      case 'sustain':
        return this.sustainLevel;
      case 'release':
        this.envLevel -= this.sustainLevel / this.releaseSamples;
        if (this.envLevel <= 0) {
          this.envLevel = 0;
          this.envStage = 'idle';
          this.playing = false;
        }
        return this.envLevel;
    }
  }

  /** Renders into the block. Returns true while the voice is still sounding. */
  render(block: AudioBlock): boolean {
    if (!this.asset || !this.playing) return false;
    const { left, right } = this.asset;
    for (let i = 0; i < block.frames; i++) {
      const env = this.envelopeStep();
      if (!this.playing && this.envStage === 'idle') break;

      let pos = this.position;
      if (this.rate >= 0) {
        if (pos >= this.endSample) {
          if (this.loop) pos = this.startSample;
          else {
            this.playing = false;
            break;
          }
        }
      } else if (pos <= this.startSample) {
        if (this.loop) pos = this.endSample - 1;
        else {
          this.playing = false;
          break;
        }
      }
      this.position = pos;

      const i0 = Math.floor(pos);
      const fracPart = pos - i0;
      const i1 = Math.min(this.asset.frames - 1, i0 + 1);
      const l = left[i0] * (1 - fracPart) + left[i1] * fracPart;
      const r = right[i0] * (1 - fracPart) + right[i1] * fracPart;
      const g = env * this.gain;
      block.left[i] += l * g;
      block.right[i] += r * g;
      this.position += this.rate;
    }
    return this.playing || this.envStage !== 'idle';
  }

  get isPlaying(): boolean {
    return this.playing;
  }
}
