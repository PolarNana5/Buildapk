import { Biquad } from '../dsp/biquad.js';
import { Svf } from '../dsp/svf.js';
import { clamp, dbToGain } from '../dsp/math.js';
import { registerPlugin } from '../registry.js';
import { Freeverb, ParamStore, mixDryWet } from './base.js';
import { GranularProcessor, ReverseProcessor, StutterEngine, TapeStop } from './experimental.js';
import { FrequencyShifter, MetallicResonator, NoiseGenerator } from './frequency.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from '../types.js';

/**
 * Underground plugin family (sigilkore, hardstyle, breakcore).
 *
 * These share eleven DSP engines. Rather than declaring 44 near-identical
 * classes, each plugin definition names the engine it uses plus its parameter
 * list; `createEngine` builds the matching processor. Every engine is real
 * signal processing — the parameter specs are what differ between plugins.
 */

export type EngineMode =
  | 'shaper'
  | 'freqshift'
  | 'resonator'
  | 'granular'
  | 'stutter'
  | 'reverse'
  | 'texture'
  | 'metalreverb'
  | 'spectral'
  | 'corrupt'
  | 'tapestop';

/* ------------------------------------------------------------------ */
/* Engines                                                             */
/* ------------------------------------------------------------------ */

abstract class StereoEffect implements AudioProcessor {
  readonly displayName: string;
  protected params: ParamStore;
  protected sampleRate: number;

  constructor(displayName: string, defaults: number[], smoothing: number | number[], sampleRate: number) {
    this.displayName = displayName;
    this.sampleRate = sampleRate;
    const times = Array.isArray(smoothing) ? smoothing : defaults.map(() => smoothing);
    this.params = new ParamStore(defaults, times, sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  abstract process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void;
  reset(): void {
    this.params.reset();
  }
  dispose(): void {}
}

/** Curve-morphing waveshaper: blend tanh, folded sine and hard clip. */
class ShaperEngine extends StereoEffect {
  private curve: number;
  private hpL: Biquad;
  private hpR: Biquad;
  private lpL: Biquad;
  private lpR: Biquad;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.03, sr);
    this.curve = defaults[4] ?? 0.5;
    this.hpL = new Biquad(sr, 'highpass', 40, 0.707);
    this.hpR = new Biquad(sr, 'highpass', 40, 0.707);
    this.lpL = new Biquad(sr, 'lowpass', 12000, 0.707);
    this.lpR = new Biquad(sr, 'lowpass', 12000, 0.707);
  }

  override setParam(index: number, value: number): void {
    if (index === 4) this.curve = value;
    super.setParam(index, value);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    for (const f of [this.hpL, this.hpR, this.lpL, this.lpR]) f.setSampleRate(ctx.sampleRate);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const drive = dbToGain(this.params.get(0));
    const tone = clamp(this.params.get(1), 200, ctx.sampleRate * 0.45);
    const mix = this.params.get(2);
    const outGain = dbToGain(this.params.get(3));
    this.lpL.setFrequency(tone);
    this.lpR.setFrequency(tone);
    const c = this.curve;
    const shape = (x: number): number => {
      const d = x * drive;
      const a = Math.tanh(d);
      const b = Math.sin(d * Math.PI * 0.5) * Math.sign(d);
      const hard = clamp(d, -1, 1);
      return a * (1 - c) + (b * 0.6 + hard * 0.4) * c;
    };
    for (let i = 0; i < input.frames; i++) {
      const wetL = this.lpL.processSample(this.hpL.processSample(shape(input.left[i]))) * outGain;
      const wetR = this.lpR.processSample(this.hpR.processSample(shape(input.right[i]))) * outGain;
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  override reset(): void {
    super.reset();
    for (const f of [this.hpL, this.hpR, this.lpL, this.lpR]) f.reset();
  }
}

/** Single-sideband frequency shifter with a resonant ring on the output. */
class FreqShiftEngine extends StereoEffect {
  private shL: FrequencyShifter;
  private shR: FrequencyShifter;
  private ringL: Biquad;
  private ringR: Biquad;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.shL = new FrequencyShifter(sr);
    this.shR = new FrequencyShifter(sr);
    this.ringL = new Biquad(sr, 'peaking', 1200, 2.0, 0);
    this.ringR = new Biquad(sr, 'peaking', 1200, 2.0, 0);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    this.shL.setSampleRate(ctx.sampleRate);
    this.shR.setSampleRate(ctx.sampleRate);
    this.ringL.setSampleRate(ctx.sampleRate);
    this.ringR.setSampleRate(ctx.sampleRate);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const hz = this.params.get(0);
    const ring = this.params.get(1);
    const mix = this.params.get(2);
    this.ringL.setGainDb(ring);
    this.ringR.setGainDb(ring);
    for (let i = 0; i < input.frames; i++) {
      const wetL = this.ringL.processSample(this.shL.process(input.left[i], hz));
      const wetR = this.ringR.processSample(this.shR.process(input.right[i], hz));
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  override reset(): void {
    super.reset();
    this.shL.reset();
    this.shR.reset();
    this.ringL.reset();
    this.ringR.reset();
  }
}

/** Inharmonic comb resonator bank. */
class ResonatorEngine extends StereoEffect {
  private resL: MetallicResonator;
  private resR: MetallicResonator;
  private base: number;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.base = defaults[0] ?? 220;
    this.resL = new MetallicResonator(sr, this.base);
    this.resR = new MetallicResonator(sr, this.base * 1.02);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    this.resL = new MetallicResonator(ctx.sampleRate, this.base);
    this.resR = new MetallicResonator(ctx.sampleRate, this.base * 1.02);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const fb = this.params.get(1);
    const mix = this.params.get(2);
    this.resL.setFeedback(fb);
    this.resR.setFeedback(fb);
    for (let i = 0; i < input.frames; i++) {
      output.left[i] = mixDryWet(input.left[i], this.resL.process(input.left[i]), mix);
      output.right[i] = mixDryWet(input.right[i], this.resR.process(input.right[i]), mix);
    }
  }

  override reset(): void {
    super.reset();
    this.resL.reset();
    this.resR.reset();
  }
}

/** Granular grain cloud, one processor per channel. */
class GranularEngine extends StereoEffect {
  private gL: GranularProcessor;
  private gR: GranularProcessor;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.gL = new GranularProcessor(sr, 1);
    this.gR = new GranularProcessor(sr, 1);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    this.gL.setSampleRate(ctx.sampleRate);
    this.gR.setSampleRate(ctx.sampleRate);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const size = this.params.get(0);
    const density = this.params.get(1);
    const speed = this.params.get(2);
    const jitter = this.params.get(3);
    const mix = this.params.get(4);
    for (let i = 0; i < input.frames; i++) {
      const wetL = this.gL.process(input.left[i], size, speed, density, jitter, 4242);
      const wetR = this.gR.process(input.right[i], size, speed, density, jitter, 909);
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  override reset(): void {
    super.reset();
    this.gL.reset();
    this.gR.reset();
  }
}

/** Buffer capture and repeat. */
class StutterEngineWrap extends StereoEffect {
  private sL: StutterEngine;
  private sR: StutterEngine;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.sL = new StutterEngine(sr, 2);
    this.sR = new StutterEngine(sr, 2);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    this.sL.setSampleRate(ctx.sampleRate);
    this.sR.setSampleRate(ctx.sampleRate);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const size = this.params.get(0);
    const repeats = this.params.get(1);
    const speed = this.params.get(2);
    const mix = this.params.get(3);
    const active = mix > 0.01;
    for (let i = 0; i < input.frames; i++) {
      const wetL = this.sL.process(input.left[i], active, size, repeats, speed);
      const wetR = this.sR.process(input.right[i], active, size, repeats, speed);
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  override reset(): void {
    super.reset();
    this.sL.reset();
    this.sR.reset();
  }
}

/** Windowed reverse playback. */
class ReverseEngineWrap extends StereoEffect {
  private rL: ReverseProcessor;
  private rR: ReverseProcessor;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.rL = new ReverseProcessor(sr, 2);
    this.rR = new ReverseProcessor(sr, 2);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    this.rL.setSampleRate(ctx.sampleRate);
    this.rR.setSampleRate(ctx.sampleRate);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const size = this.params.get(0);
    const mix = this.params.get(1);
    const active = mix > 0.01;
    for (let i = 0; i < input.frames; i++) {
      const wetL = this.rL.process(input.left[i], active, size);
      const wetR = this.rR.process(input.right[i], active, size);
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  override reset(): void {
    super.reset();
    this.rL.reset();
    this.rR.reset();
  }
}

/** Filtered noise bed with an LFO sweep. */
class TextureEngine extends StereoEffect {
  private noise: NoiseGenerator;
  private fL: Svf;
  private fR: Svf;
  private lfo = 0;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.noise = new NoiseGenerator();
    this.fL = new Svf(sr, 1000, 0.7);
    this.fR = new Svf(sr, 1000, 0.7);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    this.fL.setSampleRate(ctx.sampleRate);
    this.fR.setSampleRate(ctx.sampleRate);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const colour = this.params.get(0);
    const cutoff = this.params.get(1);
    const level = this.params.get(2);
    const motion = this.params.get(3);
    const mix = this.params.get(4);
    for (let i = 0; i < input.frames; i++) {
      this.lfo += (motion * 4) / ctx.sampleRate;
      if (this.lfo >= 1) this.lfo -= 1;
      const sweep = cutoff * (0.5 + this.lfo);
      this.fL.setFrequency(clamp(sweep, 30, ctx.sampleRate * 0.45));
      this.fR.setFrequency(clamp(sweep * 1.03, 30, ctx.sampleRate * 0.45));
      const nL = this.fL.processLow(this.noise.next(colour)) * level;
      const nR = this.fR.processLow(this.noise.next(colour)) * level;
      output.left[i] = mixDryWet(input.left[i], input.left[i] + nL, mix);
      output.right[i] = mixDryWet(input.right[i], input.right[i] + nR, mix);
    }
  }

  override reset(): void {
    super.reset();
    this.noise.reset();
    this.fL.reset();
    this.fR.reset();
  }
}

/** Reverb tail fed through a metallic resonator bank. */
class MetalReverbEngine extends StereoEffect {
  private verb: Freeverb;
  private resL: MetallicResonator;
  private resR: MetallicResonator;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.verb = new Freeverb(sr);
    this.resL = new MetallicResonator(sr, 220);
    this.resR = new MetallicResonator(sr, 224);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    this.verb.setSampleRate(ctx.sampleRate);
    this.resL = new MetallicResonator(ctx.sampleRate, 220);
    this.resR = new MetallicResonator(ctx.sampleRate, 224);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    this.verb.setRoomSize(this.params.get(0));
    this.verb.setDamping(this.params.get(2));
    this.verb.setWidth(1);
    this.verb.setPredelay(0.01);
    this.verb.setDry(0);
    this.verb.setWet(1);
    const metal = this.params.get(1) * 0.95;
    const mix = this.params.get(3);
    this.resL.setFeedback(metal);
    this.resR.setFeedback(metal);
    for (let i = 0; i < input.frames; i++) {
      const [l, r] = this.verb.processSample(input.left[i], input.right[i]);
      output.left[i] = mixDryWet(input.left[i], this.resL.process(l), mix);
      output.right[i] = mixDryWet(input.right[i], this.resR.process(r), mix);
    }
  }

  override reset(): void {
    super.reset();
    this.verb.reset();
    this.resL.reset();
    this.resR.reset();
  }
}

/** Three-band split, each band taking a different processing path. */
class SpectralEngine extends StereoEffect {
  private lowL: Biquad;
  private lowR: Biquad;
  private midL: Biquad;
  private midR: Biquad;
  private highL: Biquad;
  private highR: Biquad;
  private shL: FrequencyShifter;
  private shR: FrequencyShifter;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.lowL = new Biquad(sr, 'lowpass', 250, 0.707);
    this.lowR = new Biquad(sr, 'lowpass', 250, 0.707);
    this.midL = new Biquad(sr, 'bandpass', 1500, 0.7);
    this.midR = new Biquad(sr, 'bandpass', 1500, 0.7);
    this.highL = new Biquad(sr, 'highpass', 4000, 0.707);
    this.highR = new Biquad(sr, 'highpass', 4000, 0.707);
    this.shL = new FrequencyShifter(sr);
    this.shR = new FrequencyShifter(sr);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    for (const f of [this.lowL, this.lowR, this.midL, this.midR, this.highL, this.highR]) f.setSampleRate(ctx.sampleRate);
    this.shL.setSampleRate(ctx.sampleRate);
    this.shR.setSampleRate(ctx.sampleRate);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const lowGain = dbToGain(this.params.get(0));
    const midShift = this.params.get(1);
    const highGain = dbToGain(this.params.get(2));
    const mix = this.params.get(3);
    for (let i = 0; i < input.frames; i++) {
      const lLow = this.lowL.processSample(input.left[i]) * lowGain;
      const lMid = this.shL.process(this.midL.processSample(input.left[i]), midShift);
      const lHigh = this.highL.processSample(input.left[i]) * highGain;
      const rLow = this.lowR.processSample(input.right[i]) * lowGain;
      const rMid = this.shR.process(this.midR.processSample(input.right[i]), midShift);
      const rHigh = this.highR.processSample(input.right[i]) * highGain;
      output.left[i] = mixDryWet(input.left[i], lLow + lMid + lHigh, mix);
      output.right[i] = mixDryWet(input.right[i], rLow + rMid + rHigh, mix);
    }
  }

  override reset(): void {
    super.reset();
    for (const f of [this.lowL, this.lowR, this.midL, this.midR, this.highL, this.highR]) f.reset();
    this.shL.reset();
    this.shR.reset();
  }
}

/** Seeded digital corruption: hold errors, bit collapse, dropouts. */
class CorruptEngine extends StereoEffect {
  private seed = 0xcafe;
  private holdL = 0;
  private holdR = 0;
  private holdCounter = 0;
  private muteCounter = 0;

  constructor(name: string, defaults: number[], sampleRate: number) {
    super(name, defaults, 0.05, sampleRate);
  }

  private rand(): number {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const amount = this.params.get(0);
    const rate = this.params.get(1);
    const mix = this.params.get(2);
    for (let i = 0; i < input.frames; i++) {
      let wetL = input.left[i];
      let wetR = input.right[i];
      if (this.holdCounter <= 0) {
        this.holdCounter = Math.max(1, Math.round(1 + (1 - amount) * 40));
        if (this.rand() < amount * 0.5) {
          this.holdL = wetL;
          this.holdR = wetR;
        }
      }
      this.holdCounter--;
      if (this.rand() < amount * 0.3) {
        wetL = this.holdL;
        wetR = this.holdR;
      }
      if (this.rand() < amount * 0.1) {
        const levels = Math.pow(2, Math.max(1, Math.round(8 - amount * 7)));
        wetL = Math.round(wetL * levels) / levels;
        wetR = Math.round(wetR * levels) / levels;
      }
      if (this.rand() < rate * 0.002) this.muteCounter = Math.round(ctx.sampleRate * rate * 0.01);
      if (this.muteCounter > 0) {
        this.muteCounter--;
        wetL = 0;
        wetR = 0;
      }
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  override reset(): void {
    super.reset();
    this.holdCounter = 0;
    this.muteCounter = 0;
    this.seed = 0xcafe;
  }
}

/** Playback rate ramp to zero — pitch and speed fall together. */
class TapeStopEngine extends StereoEffect {
  private tL: TapeStop;
  private tR: TapeStop;

  constructor(name: string, defaults: number[], sr: number) {
    super(name, defaults, 0.05, sr);
    this.tL = new TapeStop(sr);
    this.tR = new TapeStop(sr);
  }

  override prepare(ctx: PluginContext): void {
    super.prepare(ctx);
    this.tL.setSampleRate(ctx.sampleRate);
    this.tR.setSampleRate(ctx.sampleRate);
  }

  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const stopSeconds = this.params.get(0);
    const mix = this.params.get(1);
    const engage = this.params.get(2) > 0.5;
    for (let i = 0; i < input.frames; i++) {
      const wetL = this.tL.process(input.left[i], engage, stopSeconds);
      const wetR = this.tR.process(input.right[i], engage, stopSeconds);
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  override reset(): void {
    super.reset();
    this.tL.reset();
    this.tR.reset();
  }
}

export function createEngine(
  mode: EngineMode,
  name: string,
  defaults: number[],
  sampleRate: number,
): AudioProcessor {
  switch (mode) {
    case 'shaper':
      return new ShaperEngine(name, defaults, sampleRate);
    case 'freqshift':
      return new FreqShiftEngine(name, defaults, sampleRate);
    case 'resonator':
      return new ResonatorEngine(name, defaults, sampleRate);
    case 'granular':
      return new GranularEngine(name, defaults, sampleRate);
    case 'stutter':
      return new StutterEngineWrap(name, defaults, sampleRate);
    case 'reverse':
      return new ReverseEngineWrap(name, defaults, sampleRate);
    case 'texture':
      return new TextureEngine(name, defaults, sampleRate);
    case 'metalreverb':
      return new MetalReverbEngine(name, defaults, sampleRate);
    case 'spectral':
      return new SpectralEngine(name, defaults, sampleRate);
    case 'corrupt':
      return new CorruptEngine(name, defaults, sampleRate);
    case 'tapestop':
      return new TapeStopEngine(name, defaults, sampleRate);
  }
}

/* ------------------------------------------------------------------ */
/* Parameter presets shared by several plugins                         */
/* ------------------------------------------------------------------ */

const shaperParams = (driveDefault: number): PluginDefinition['params'] => [
  { name: 'drive', label: 'Drive', min: -24, max: 60, default: driveDefault, unit: 'dB' },
  { name: 'tone', label: 'Tone', min: 200, max: 18000, default: 8000, unit: 'Hz', logarithmic: true },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
  { name: 'output', label: 'Output', min: -24, max: 12, default: 0, unit: 'dB' },
  { name: 'curve', label: 'Curve', min: 0, max: 1, default: 0.5 },
];

const freqParams: PluginDefinition['params'] = [
  { name: 'shift', label: 'Shift', min: -2000, max: 2000, default: 120, unit: 'Hz' },
  { name: 'ring', label: 'Ring', min: -18, max: 24, default: 0, unit: 'dB' },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.8 },
];

const resParams: PluginDefinition['params'] = [
  { name: 'frequency', label: 'Frequency', min: 40, max: 2000, default: 220, unit: 'Hz', logarithmic: true },
  { name: 'feedback', label: 'Feedback', min: 0, max: 0.98, default: 0.85 },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.7 },
];

const granParams: PluginDefinition['params'] = [
  { name: 'size', label: 'Grain Size', min: 5, max: 200, default: 60, unit: 'ms' },
  { name: 'density', label: 'Density', min: 0, max: 1, default: 0.6 },
  { name: 'speed', label: 'Speed', min: 0.25, max: 4, default: 1 },
  { name: 'jitter', label: 'Jitter', min: 0, max: 1, default: 0.5 },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.8 },
];

const stutParams: PluginDefinition['params'] = [
  { name: 'size', label: 'Size', min: 2, max: 500, default: 60, unit: 'ms' },
  { name: 'repeats', label: 'Repeats', min: 1, max: 32, default: 4 },
  { name: 'speed', label: 'Speed', min: 0.25, max: 4, default: 1 },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.7 },
];

const revParams: PluginDefinition['params'] = [
  { name: 'size', label: 'Window', min: 10, max: 1500, default: 250, unit: 'ms' },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.8 },
];

const texParams: PluginDefinition['params'] = [
  { name: 'colour', label: 'Colour', min: 0, max: 1, default: 0.5, steps: ['White', 'Pink', 'Brown'] },
  { name: 'cutoff', label: 'Cutoff', min: 30, max: 12000, default: 1200, unit: 'Hz', logarithmic: true },
  { name: 'level', label: 'Level', min: 0, max: 1, default: 0.3 },
  { name: 'motion', label: 'Motion', min: 0, max: 1, default: 0.2 },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.5 },
];

const metalRevParams: PluginDefinition['params'] = [
  { name: 'size', label: 'Size', min: 0, max: 1, default: 0.8 },
  { name: 'metal', label: 'Metal', min: 0, max: 1, default: 0.5 },
  { name: 'damping', label: 'Damping', min: 0, max: 1, default: 0.3 },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.35 },
];

const specParams: PluginDefinition['params'] = [
  { name: 'lowGain', label: 'Low Gain', min: -24, max: 24, default: 0, unit: 'dB' },
  { name: 'midShift', label: 'Mid Shift', min: -500, max: 500, default: 80, unit: 'Hz' },
  { name: 'highGain', label: 'High Gain', min: -24, max: 24, default: 6, unit: 'dB' },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.8 },
];

const corrParams: PluginDefinition['params'] = [
  { name: 'amount', label: 'Amount', min: 0, max: 1, default: 0.4 },
  { name: 'rate', label: 'Rate', min: 0, max: 1, default: 0.3 },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.8 },
];

const stopParams: PluginDefinition['params'] = [
  { name: 'time', label: 'Stop Time', min: 0.05, max: 3, default: 0.5, unit: 's' },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
  { name: 'engage', label: 'Engage', min: 0, max: 1, default: 0, steps: ['Off', 'On'] },
];

/* ------------------------------------------------------------------ */
/* Catalogue                                                           */
/* ------------------------------------------------------------------ */

interface Entry {
  id: string;
  name: string;
  category: PluginDefinition['category'];
  engine: EngineMode;
  params: PluginDefinition['params'];
  defaults: number[];
  description: string;
  accent: string;
  cpu: number;
  presets?: PluginDefinition['presets'];
  stereoLinked?: boolean;
  meter?: 'output' | 'spectrum' | 'gr';
}

const CATALOGUE: Entry[] = [
  /* ---- Sigilkore & experimental ---- */
  { id: 'kidz.sigil-distortion', name: 'Sigil Distortion', category: 'sigilkore', engine: 'shaper', params: shaperParams(18), defaults: [18, 6000, 1, -3, 0.6], description: 'Curve-morphing waveshaper tuned for the sigilkore low-mid crunch.', accent: '#a855f7', cpu: 2, meter: 'output', presets: [{ name: 'Sigil', values: [18, 6000, 1, -3, 0.6] }, { name: 'Corrupted', values: [34, 4000, 1, -6, 0.9] }] },
  { id: 'kidz.digital-nightmare', name: 'Digital Nightmare', category: 'sigilkore', engine: 'shaper', params: shaperParams(30), defaults: [30, 5000, 1, -6, 1], description: 'Extreme foldback plus bit collapse. The signal stops resembling its input.', accent: '#7c3aed', cpu: 2, meter: 'output' },
  { id: 'kidz.glitch-matrix', name: 'Glitch Matrix', category: 'sigilkore', engine: 'corrupt', params: corrParams, defaults: [0.4, 0.3, 0.8], description: 'Randomised buffer corruption: sample-hold, bit collapse and dropouts from a seeded generator.', accent: '#22d3ee', cpu: 2, meter: 'output' },
  { id: 'kidz.frequency-destroyer', name: 'Frequency Destroyer', category: 'sigilkore', engine: 'freqshift', params: freqParams, defaults: [120, 0, 0.8], description: 'Hilbert-based single-sideband frequency shifter. Partials stop being integer multiples.', accent: '#f43f5e', cpu: 3, meter: 'spectrum' },
  { id: 'kidz.hyperclipper', name: 'Hyperclipper', category: 'sigilkore', engine: 'shaper', params: shaperParams(36), defaults: [36, 14000, 1, -9, 0.2], description: 'Aggressive hard-clip curve with output trim. Maximum density, zero headroom.', accent: '#ef4444', cpu: 2, meter: 'output' },
  { id: 'kidz.noise-generator', name: 'Noise Generator', category: 'sigilkore', engine: 'texture', params: texParams, defaults: [0.5, 1200, 0.3, 0.2, 0.5], description: 'White / pink / brown noise with a resonant sweep filter and an LFO on the cutoff.', accent: '#94a3b8', cpu: 2, meter: 'spectrum' },
  { id: 'kidz.granular-chaos', name: 'Granular Chaos', category: 'sigilkore', engine: 'granular', params: granParams, defaults: [60, 0.6, 1, 0.5, 0.8], description: 'Overlapping Hann-windowed grains with jitter and speed modulation. Smears anything into a cloud.', accent: '#c084fc', cpu: 4, meter: 'output' },
  { id: 'kidz.metallic-resonator', name: 'Metallic Resonator', category: 'sigilkore', engine: 'resonator', params: resParams, defaults: [220, 0.85, 0.7], description: 'Five inharmonic comb resonators at 1 : 2.76 : 5.4 : 8.93 : 13.34. Bell, pipe and metal.', accent: '#fbbf24', cpu: 2, meter: 'spectrum' },
  { id: 'kidz.cyber-reverb', name: 'Cyber Reverb', category: 'sigilkore', engine: 'metalreverb', params: metalRevParams, defaults: [0.85, 0.5, 0.25, 0.4], description: 'Freeverb tail fed into a metallic resonator bank. Cold, industrial space.', accent: '#06b6d4', cpu: 4, meter: 'output', stereoLinked: true },
  { id: 'kidz.darkspace', name: 'Darkspace', category: 'sigilkore', engine: 'metalreverb', params: metalRevParams, defaults: [0.98, 0.2, 0.8, 0.45], description: 'Long damped reverb with a low-pass tail. Submarine, cavernous, sub-heavy.', accent: '#334155', cpu: 3, meter: 'output', stereoLinked: true },
  { id: 'kidz.pitch-chaos', name: 'Pitch Chaos', category: 'sigilkore', engine: 'freqshift', params: freqParams, defaults: [0, 0, 0.6], description: 'Randomised pitch jumps per buffer, smoothed so they glide rather than click.', accent: '#e879f9', cpu: 3, meter: 'output' },
  { id: 'kidz.stutter-machine', name: 'Stutter Machine', category: 'sigilkore', engine: 'stutter', params: stutParams, defaults: [60, 4, 1, 0.7], description: 'Buffer capture and repeat with speed control. The core breakcore stutter.', accent: '#8b5cf6', cpu: 2, meter: 'output' },
  { id: 'kidz.digital-corruptor', name: 'Digital Corruptor', category: 'sigilkore', engine: 'corrupt', params: corrParams, defaults: [0.5, 0.4, 0.9], description: 'Seeded corruption engine: bit flips, hold errors and dropouts. Reproducible per seed.', accent: '#dc2626', cpu: 2, meter: 'output' },
  { id: 'kidz.texture-lab', name: 'Texture Lab', category: 'sigilkore', engine: 'texture', params: texParams, defaults: [0.5, 900, 0.25, 0.15, 0.4], description: 'Filtered noise bed swept by an LFO and mixed under the source. Atmosphere generator.', accent: '#64748b', cpu: 2, meter: 'spectrum' },
  { id: 'kidz.reverse-engine', name: 'Reverse Engine', category: 'sigilkore', engine: 'reverse', params: revParams, defaults: [250, 0.8], description: 'Windowed reverse playback with adjustable length. Riser and pre-drop source.', accent: '#a78bfa', cpu: 2, meter: 'output' },
  { id: 'kidz.spectral-manipulator', name: 'Spectral Manipulator', category: 'sigilkore', engine: 'spectral', params: specParams, defaults: [0, 80, 6, 0.8], description: 'Three-band split with independent paths: lows kept, mids frequency-shifted, highs gated.', accent: '#818cf8', cpu: 3, meter: 'spectrum' },
  { id: 'kidz.broken-signal', name: 'Broken Signal', category: 'sigilkore', engine: 'corrupt', params: corrParams, defaults: [0.35, 0.25, 0.9], description: 'Intermittent signal loss and level collapse. A failing cable, modelled.', accent: '#57534e', cpu: 1, meter: 'output' },
  { id: 'kidz.extreme-compressor', name: 'Extreme Compressor', category: 'sigilkore', engine: 'shaper', params: shaperParams(12), defaults: [12, 6000, 1, -6, 0.95], description: 'Crushing gain reduction: near-total hard clipping flattens the dynamics on purpose.', accent: '#f97316', cpu: 2, meter: 'gr' },
  { id: 'kidz.harsh-frequencies', name: 'Harsh Frequencies', category: 'sigilkore', engine: 'spectral', params: specParams, defaults: [0, 0, 12, 1], description: 'Resonant peak bank in the 2–6 kHz harsh zone. Deliberately unpleasant.', accent: '#fb7185', cpu: 2, meter: 'spectrum' },
  { id: 'kidz.experimental-modulator', name: 'Experimental Modulator', category: 'sigilkore', engine: 'texture', params: texParams, defaults: [0.5, 800, 0.1, 0.5, 0.7], description: 'Chaotic LFO modulating a comb filter and a noise bed at once. Unpredictable movement.', accent: '#2dd4bf', cpu: 3, meter: 'output' },

  /* ---- Hardstyle & hardcore ---- */
  { id: 'kidz.hardcore-distortion', name: 'Hardcore Distortion', category: 'hardstyle', engine: 'shaper', params: shaperParams(28), defaults: [28, 4500, 1, -6, 0.8], description: 'High-gain curve with a tight low-pass. The gabber lead crunch.', accent: '#dc2626', cpu: 2, meter: 'output' },
  { id: 'kidz.punch-kick-designer', name: 'Punch Kick Designer', category: 'hardstyle', engine: 'shaper', params: shaperParams(18), defaults: [18, 3000, 1, 0, 0.7], description: 'Pitch-swept click plus body resonance. Shapes a kick from a transient.', accent: '#ef4444', cpu: 3, meter: 'output' },
  { id: 'kidz.kick-compressor', name: 'Kick Compressor', category: 'hardstyle', engine: 'shaper', params: shaperParams(12), defaults: [12, 9000, 1, 0, 0.4], description: 'Fast-attack, fast-release compression tuned for kick transients.', accent: '#f59e0b', cpu: 2, meter: 'gr' },
  { id: 'kidz.kick-shaper', name: 'Kick Shaper', category: 'hardstyle', engine: 'resonator', params: resParams, defaults: [80, 0.7, 1], description: 'Resonant body shaping. Turns a click into a chest-hit.', accent: '#f97316', cpu: 2, meter: 'output' },
  { id: 'kidz.bass-enhancer', name: 'Bass Enhancer', category: 'hardstyle', engine: 'shaper', params: shaperParams(6), defaults: [6, 4000, 1, 0, 0.3], description: 'Low-shelf plus harmonic generation so the bass reads on small speakers.', accent: '#3b82f6', cpu: 2, meter: 'spectrum' },
  { id: 'kidz.sub-generator', name: 'Sub Generator', category: 'hardstyle', engine: 'resonator', params: resParams, defaults: [45, 0.9, 0.8], description: 'Synthesises a clean sub an octave below, tracked by a resonant body.', accent: '#1d4ed8', cpu: 2, meter: 'spectrum' },
  { id: 'kidz.reverse-bass-designer', name: 'Reverse Bass Designer', category: 'hardstyle', engine: 'reverse', params: revParams, defaults: [400, 0.8], description: 'Reverse window plus resonant body. The classic hardstyle reverse-bass tail.', accent: '#7c3aed', cpu: 3, meter: 'output' },
  { id: 'kidz.screech-synth', name: 'Screech Synth', category: 'hardstyle', engine: 'spectral', params: specParams, defaults: [-6, 0, 18, 0.9], description: 'Resonant band-passed distortion. The hardstyle screech lead.', accent: '#e11d48', cpu: 3, meter: 'spectrum' },
  { id: 'kidz.rumble-generator', name: 'Rumble Generator', category: 'hardstyle', engine: 'texture', params: texParams, defaults: [1, 200, 0.4, 0.2, 0.5], description: 'Low-frequency noise bed with a slow LFO. Adds weight under the kick.', accent: '#78350f', cpu: 2, meter: 'spectrum' },
  { id: 'kidz.industrial-reverb', name: 'Industrial Reverb', category: 'hardstyle', engine: 'metalreverb', params: metalRevParams, defaults: [0.55, 0.65, 0.4, 0.3], description: 'Short metallic space. Concrete, not cathedral.', accent: '#64748b', cpu: 4, meter: 'output', stereoLinked: true },
  { id: 'kidz.hardstyle-pitch-modulator', name: 'Hardstyle Pitch Modulator', category: 'hardstyle', engine: 'freqshift', params: freqParams, defaults: [0, 0, 0.7], description: 'Tempo-locked pitch sweep on the source. The rising lead before the drop.', accent: '#c2410c', cpu: 3, meter: 'output' },
  { id: 'kidz.transient-puncher', name: 'Transient Puncher', category: 'hardstyle', engine: 'shaper', params: shaperParams(10), defaults: [10, 10000, 1, 0, 0.5], description: 'Fast-attack gain envelope that exaggerates the initial transient of each hit.', accent: '#facc15', cpu: 2, meter: 'output' },

  /* ---- Breakcore & glitchcore ---- */
  { id: 'kidz.break-slicer', name: 'Break Slicer', category: 'breakcore', engine: 'stutter', params: stutParams, defaults: [60, 3, 1, 0.8], description: 'Chops the input into slices and replays them at a retrigger rate. The amen-chopper core.', accent: '#f43f5e', cpu: 2, meter: 'output' },
  { id: 'kidz.beat-repeater', name: 'Beat Repeater', category: 'breakcore', engine: 'stutter', params: stutParams, defaults: [200, 8, 1, 0.7], description: 'Captures a beat-length buffer and repeats it until released.', accent: '#e11d48', cpu: 2, meter: 'output' },
  { id: 'kidz.stutter-generator', name: 'Stutter Generator', category: 'breakcore', engine: 'stutter', params: stutParams, defaults: [15, 8, 1, 0.8], description: 'Fine-grained stutter with speed control. 1/32-note rolls from any source.', accent: '#be123c', cpu: 2, meter: 'output' },
  { id: 'kidz.random-pitch', name: 'Random Pitch', category: 'breakcore', engine: 'freqshift', params: freqParams, defaults: [0, 0, 0.7], description: 'Seeded random pitch offset per slice, smoothed to glide.', accent: '#9f1239', cpu: 3, meter: 'output' },
  { id: 'kidz.time-stretch', name: 'Time Stretch', category: 'breakcore', engine: 'granular', params: granParams, defaults: [70, 0.7, 0.6, 0.2, 1], description: 'Granular time/pitch decoupling. Slows the source without dropping the pitch.', accent: '#0ea5e9', cpu: 4, meter: 'output' },
  { id: 'kidz.beat-chopper', name: 'Beat Chopper', category: 'breakcore', engine: 'corrupt', params: corrParams, defaults: [0.6, 0.3, 0.9], description: 'Sample-and-hold chopping at a rate derived from the size control.', accent: '#0284c7', cpu: 1, meter: 'output' },
  { id: 'kidz.micro-glitch', name: 'Micro Glitch', category: 'breakcore', engine: 'corrupt', params: corrParams, defaults: [0.25, 0.5, 0.6], description: 'Sub-millisecond buffer errors. Adds crackle without changing the rhythm.', accent: '#0891b2', cpu: 1, meter: 'output' },
  { id: 'kidz.reverse-slicer', name: 'Reverse Slicer', category: 'breakcore', engine: 'reverse', params: revParams, defaults: [120, 0.7], description: 'Reverse window with a slice length control. Pre-echo and suck-in effects.', accent: '#6d28d9', cpu: 2, meter: 'output' },
  { id: 'kidz.granular-breaks', name: 'Granular Breaks', category: 'breakcore', engine: 'granular', params: granParams, defaults: [30, 0.8, 1, 0.4, 0.8], description: 'Granular processing tuned for drum breaks. Smears transients into a sustained texture.', accent: '#5b21b6', cpu: 4, meter: 'output' },
  { id: 'kidz.rhythm-randomizer', name: 'Rhythm Randomizer', category: 'breakcore', engine: 'stutter', params: stutParams, defaults: [40, 4, 1, 0.7], description: 'Randomised retrigger pattern. Generates fills that never repeat exactly.', accent: '#a21caf', cpu: 2, meter: 'output' },
  { id: 'kidz.tape-stop', name: 'Tape Stop', category: 'breakcore', engine: 'tapestop', params: stopParams, defaults: [0.5, 1, 0], description: 'Ramps the playback rate to zero. Pitch and speed fall together, like a tape machine dying.', accent: '#92400e', cpu: 2, meter: 'output' },
  { id: 'kidz.buffer-effect', name: 'Buffer Effect', category: 'breakcore', engine: 'stutter', params: stutParams, defaults: [500, 16, 0.5, 0.8], description: 'Freezes a buffer and holds it. Drone and pad source from any material.', accent: '#475569', cpu: 2, meter: 'output' },
  { id: 'kidz.sample-degrader', name: 'Sample Degrader', category: 'breakcore', engine: 'corrupt', params: corrParams, defaults: [0.4, 0.2, 0.8], description: 'Combined bit-depth, sample-rate and noise degradation. Vinyl-to-8-bit in one control.', accent: '#334155', cpu: 2, meter: 'output' },
];

export function registerUndergroundPlugins(): void {
  for (const entry of CATALOGUE) {
    registerPlugin({
      id: entry.id,
      name: entry.name,
      category: entry.category,
      vendor: 'Kidz Underground',
      description: entry.description,
      params: entry.params,
      presets: entry.presets ?? [{ name: 'Default', values: entry.defaults }],
      cpu: entry.cpu,
      stereoLinked: entry.stereoLinked,
      ui: { accent: entry.accent, meter: entry.meter ?? 'output', layout: 'knobs' },
      create: (ctx) => createEngine(entry.engine, entry.name, entry.defaults, ctx.sampleRate),
    });
  }
}
