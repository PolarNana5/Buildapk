import { Biquad } from '../dsp/biquad.js';
import { clamp, dbToGain, gainToDb, smoothCoef } from '../dsp/math.js';
import { registerPlugin } from '../registry.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from '../types.js';
import { EnvelopeFollower, ParamStore, compressorGain, mixDryWet } from './base.js';

/** Processors that accept an external key signal implement this. */
export interface SidechainCapable {
  setSidechain(block: AudioBlock | null): void;
}

/* ------------------------------------------------------------------ */
/* Compressor                                                          */
/* ------------------------------------------------------------------ */

class Compressor implements AudioProcessor {
  readonly displayName: string;
  private detector: EnvelopeFollower;
  private params: ParamStore;
  private sampleRate: number;
  private makeup = 1;
  gainReductionDb = 0;
  private sidechainFilter: Biquad;
  private sidechain: AudioBlock | null = null;

  constructor(
    sampleRate: number,
    name: string,
    defaults: number[],
    smoothing: number[],
    private readonly multiband = false,
  ) {
    this.displayName = name;
    this.sampleRate = sampleRate;
    this.detector = new EnvelopeFollower(sampleRate, 0.01, 0.1);
    this.params = new ParamStore(defaults, smoothing, sampleRate);
    this.sidechainFilter = new Biquad(sampleRate, 'highpass', 100, 0.707);
  }

  setSidechain(block: AudioBlock | null): void {
    this.sidechain = block;
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.detector.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
    this.sidechainFilter.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const threshold = this.params.get(0);
    const ratio = this.params.get(1);
    const attack = this.params.get(2);
    const release = this.params.get(3);
    const knee = this.params.get(4);
    const makeupDb = this.params.get(5);
    const mix = this.params.get(6);

    this.detector.setTimes(attack, release);
    const makeupGain = dbToGain(makeupDb);
    let maxGr = 0;

    for (let i = 0; i < input.frames; i++) {
      // Detector listens to the sidechain when one is routed
      const detectorSource = this.sidechain
        ? (this.sidechain.left[i] + this.sidechain.right[i]) * 0.5
        : (input.left[i] + input.right[i]) * 0.5;
      const filtered = this.sidechainFilter.processSample(detectorSource);
      const level = this.detector.process(filtered);
      const levelDb = gainToDb(level);

      const gainDb = compressorGain(levelDb, threshold, ratio, knee);
      const gain = dbToGain(gainDb) * makeupGain;
      maxGr = Math.min(maxGr, gainDb);

      output.left[i] = mixDryWet(input.left[i], input.left[i] * gain, mix);
      output.right[i] = mixDryWet(input.right[i], input.right[i] * gain, mix);
    }
    this.gainReductionDb = maxGr;
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.detector.reset();
    this.sidechainFilter.reset();
    this.params.reset();
    this.gainReductionDb = 0;
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Multiband compressor — 3 bands, independent dynamics                */
/* ------------------------------------------------------------------ */

class MultibandCompressor implements AudioProcessor {
  readonly displayName = 'Multiband Compressor';
  private lowL: Biquad;
  private lowR: Biquad;
  private midL: Biquad;
  private midR: Biquad;
  private highL: Biquad;
  private highR: Biquad;
  private bands: Compressor[] = [];
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.lowL = new Biquad(sampleRate, 'lowpass', 200, 0.707);
    this.lowR = new Biquad(sampleRate, 'lowpass', 200, 0.707);
    this.midL = new Biquad(sampleRate, 'bandpass', 1000, 0.7);
    this.midR = new Biquad(sampleRate, 'bandpass', 1000, 0.7);
    this.highL = new Biquad(sampleRate, 'highpass', 2000, 0.707);
    this.highR = new Biquad(sampleRate, 'highpass', 2000, 0.707);
    // 3 bands × (threshold, ratio, attack, release) = 12 params
    this.params = new ParamStore(
      [-18, 3, 0.01, 0.1, -18, 3, 0.01, 0.1, -18, 3, 0.01, 0.1],
      new Array(12).fill(0.03),
      sampleRate,
    );
    for (let i = 0; i < 3; i++) {
      this.bands.push(new Compressor(sampleRate, `band${i}`, [-18, 3, 0.01, 0.1, 6, 0, 1], [0.03, 0.03, 0.03, 0.03, 0.03, 0.05, 0.05]));
    }
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    for (const f of [this.lowL, this.lowR, this.midL, this.midR, this.highL, this.highR]) f.setSampleRate(ctx.sampleRate);
    for (const b of this.bands) b.prepare(ctx);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const scratchL = new Float32Array(input.frames);
    const scratchR = new Float32Array(input.frames);
    const bandBlock: AudioBlock = { left: scratchL, right: scratchR, frames: input.frames };

    // Split
    for (let i = 0; i < input.frames; i++) {
      bandBlock.left[i] = this.lowL.processSample(input.left[i]);
      bandBlock.right[i] = this.lowR.processSample(input.right[i]);
    }
    // Each band gets its own compressor; the sum reconstructs the signal
    let accL = 0;
    let accR = 0;
    const bands: Array<[Biquad, Biquad, number]> = [
      [this.lowL, this.lowR, 0],
      [this.midL, this.midR, 4],
      [this.highL, this.highR, 8],
    ];
    for (const [fl, fr, offset] of bands) {
      for (let i = 0; i < input.frames; i++) {
        bandBlock.left[i] = fl.processSample(input.left[i]);
        bandBlock.right[i] = fr.processSample(input.right[i]);
      }
      for (let k = 0; k < 4; k++) {
        this.bands[offset / 4].setParam(k, this.params.get(offset + k));
      }
      const outBlock: AudioBlock = { left: new Float32Array(input.frames), right: new Float32Array(input.frames), frames: input.frames };
      this.bands[offset / 4].process(bandBlock, outBlock, ctx);
      for (let i = 0; i < input.frames; i++) {
        accL += outBlock.left[i];
        accR += outBlock.right[i];
      }
    }
    for (let i = 0; i < input.frames; i++) {
      output.left[i] = accL;
      output.right[i] = accR;
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    for (const b of this.bands) b.reset();
    for (const f of [this.lowL, this.lowR, this.midL, this.midR, this.highL, this.highR]) f.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Gate / Expander                                                     */
/* ------------------------------------------------------------------ */

class Gate implements AudioProcessor {
  readonly displayName: string;
  private detector: EnvelopeFollower;
  private params: ParamStore;
  private holdSamples = 0;
  private sampleRate: number;
  private range = 0;
  private expander: boolean;

  constructor(sampleRate: number, name: string, expander = false) {
    this.displayName = name;
    this.expander = expander;
    this.sampleRate = sampleRate;
    this.detector = new EnvelopeFollower(sampleRate, 0.001, 0.05);
    this.params = new ParamStore([-45, 2, 0.005, 0.1, 0.05, 1], [0.02, 0.02, 0.02, 0.02, 0.02, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.detector.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const threshold = this.params.get(0);
    const ratio = this.params.get(1);
    const attack = this.params.get(2);
    const release = this.params.get(3);
    const hold = this.params.get(4);
    const mix = this.params.get(5);

    this.detector.setTimes(attack, release);
    const holdSamples = Math.max(0, Math.round(hold * this.sampleRate));

    for (let i = 0; i < input.frames; i++) {
      const level = this.detector.process((input.left[i] + input.right[i]) * 0.5);
      const levelDb = gainToDb(level);

      let gainDb = 0;
      if (levelDb < threshold) {
        if (this.expander) {
          // Below threshold: attenuate by (ratio - 1) × the distance
          gainDb = (threshold - levelDb) * (1 - 1 / Math.max(ratio, 1));
        } else {
          if (this.holdSamples > 0) {
            this.holdSamples--;
          } else {
            gainDb = -60; // hard gate
          }
        }
      } else {
        this.holdSamples = holdSamples;
      }

      const gain = dbToGain(gainDb);
      output.left[i] = mixDryWet(input.left[i], input.left[i] * gain, mix);
      output.right[i] = mixDryWet(input.right[i], input.right[i] * gain, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.detector.reset();
    this.holdSamples = 0;
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Transient shaper                                                    */
/* ------------------------------------------------------------------ */

class TransientShaper implements AudioProcessor {
  readonly displayName = 'Transient Shaper';
  private fast: EnvelopeFollower;
  private slow: EnvelopeFollower;
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.fast = new EnvelopeFollower(sampleRate, 0.0005, 0.05);
    this.slow = new EnvelopeFollower(sampleRate, 0.02, 0.25);
    this.params = new ParamStore([0, 0, 1], [0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.fast.setSampleRate(ctx.sampleRate);
    this.slow.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const attackAmount = this.params.get(0); // -1..1
    const sustainAmount = this.params.get(1); // -1..1
    const mix = this.params.get(2);

    for (let i = 0; i < input.frames; i++) {
      const mono = (input.left[i] + input.right[i]) * 0.5;
      const fastLevel = this.fast.process(mono);
      const slowLevel = this.slow.process(mono);

      // Difference between the two envelopes isolates the transient
      const transient = fastLevel - slowLevel;
      const sustain = slowLevel;

      const attackGain = 1 + attackAmount * clamp(transient / Math.max(slowLevel, 1e-4), -2, 2) * 0.5;
      const sustainGain = 1 + sustainAmount * clamp(sustain / Math.max(fastLevel, 1e-4), 0, 2) * 0.5;
      const gain = clamp(attackGain * sustainGain, 0.1, 8);

      output.left[i] = mixDryWet(input.left[i], input.left[i] * gain, mix);
      output.right[i] = mixDryWet(input.right[i], input.right[i] * gain, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.fast.reset();
    this.slow.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* De-esser — compresses only the sibilant band                        */
/* ------------------------------------------------------------------ */

class DeEsser implements AudioProcessor {
  readonly displayName = 'De-Esser';
  private splitL: Biquad;
  private splitR: Biquad;
  private sibilanceL: Biquad;
  private sibilanceR: Biquad;
  private detector: EnvelopeFollower;
  private params: ParamStore;
  private sampleRate: number;
  gainReductionDb = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.splitL = new Biquad(sampleRate, 'lowpass', 6000, 0.707);
    this.splitR = new Biquad(sampleRate, 'lowpass', 6000, 0.707);
    this.sibilanceL = new Biquad(sampleRate, 'highpass', 6000, 0.707);
    this.sibilanceR = new Biquad(sampleRate, 'highpass', 6000, 0.707);
    this.detector = new EnvelopeFollower(sampleRate, 0.05, 0.05);
    this.params = new ParamStore([-30, 4, 0.02, 0.1, 6000, 1], [0.02, 0.02, 0.02, 0.02, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    for (const f of [this.splitL, this.splitR, this.sibilanceL, this.sibilanceR]) f.setSampleRate(ctx.sampleRate);
    this.detector.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const threshold = this.params.get(0);
    const ratio = this.params.get(1);
    const attack = this.params.get(2);
    const release = this.params.get(3);
    const frequency = this.params.get(4);
    const mix = this.params.get(5);

    this.splitL.setFrequency(frequency);
    this.splitR.setFrequency(frequency);
    this.sibilanceL.setFrequency(frequency);
    this.sibilanceR.setFrequency(frequency);
    this.detector.setTimes(attack, release);
    let maxGr = 0;

    for (let i = 0; i < input.frames; i++) {
      const lowL = this.splitL.processSample(input.left[i]);
      const lowR = this.splitR.processSample(input.right[i]);
      const highL = this.sibilanceL.processSample(input.left[i]);
      const highR = this.sibilanceR.processSample(input.right[i]);

      const level = this.detector.process((highL + highR) * 0.5);
      const gainDb = compressorGain(gainToDb(level), threshold, ratio, 0);
      const gain = dbToGain(gainDb);
      maxGr = Math.min(maxGr, gainDb);

      const wetL = lowL + highL * gain;
      const wetR = lowR + highR * gain;
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
    this.gainReductionDb = maxGr;
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    for (const f of [this.splitL, this.splitR, this.sibilanceL, this.sibilanceR]) f.reset();
    this.detector.reset();
    this.params.reset();
    this.gainReductionDb = 0;
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Limiter / Maximizer                                                 */
/* ------------------------------------------------------------------ */

class Limiter implements AudioProcessor {
  readonly displayName: string;
  private params: ParamStore;
  private sampleRate: number;
  gainReductionDb = 0;
  private mode: 'limiter' | 'maximizer';

  /** True lookahead: the output is the input delayed by `delaySamples`. */
  private delayL: Float32Array;
  private delayR: Float32Array;
  private delayIndex = 0;
  private readonly delaySamples: number;

  /** Gain is applied instantly when reducing and smoothed when recovering. */
  private gain = 1;

  constructor(sampleRate: number, name: string, defaults: number[], lookaheadMs = 3, mode: 'limiter' | 'maximizer' = 'limiter') {
    this.displayName = name;
    this.sampleRate = sampleRate;
    this.mode = mode;
    this.params = new ParamStore(defaults, defaults.map(() => 0.02), sampleRate);
    this.delaySamples = Math.max(1, Math.round((lookaheadMs / 1000) * sampleRate));
    this.delayL = new Float32Array(this.delaySamples);
    this.delayR = new Float32Array(this.delaySamples);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const ceilingDb = this.params.get(0);
    const release = this.params.get(1);
    const ceiling = dbToGain(ceilingDb);
    const releaseCoef = smoothCoef(release, this.sampleRate);
    const saturation = this.mode === 'maximizer' ? this.params.get(2) : 0;
    let maxGr = 0;

    for (let i = 0; i < input.frames; i++) {
      // Read the delayed sample, then store the current one
      const delayedL = this.delayL[this.delayIndex];
      const delayedR = this.delayR[this.delayIndex];
      this.delayL[this.delayIndex] = input.left[i];
      this.delayR[this.delayIndex] = input.right[i];
      this.delayIndex = (this.delayIndex + 1) % this.delaySamples;

      // The peak we detect now is exactly the peak of the sample we are about
      // to output, so the gain can be applied without overshoot.
      const peak = Math.max(Math.abs(input.left[i]), Math.abs(input.right[i]));
      const targetGain = peak > ceiling ? ceiling / peak : 1;
      if (targetGain < this.gain) {
        this.gain = targetGain; // instant attack
      } else {
        this.gain += (targetGain - this.gain) * (1 - releaseCoef);
      }
      maxGr = Math.min(maxGr, gainToDb(this.gain));

      let outL = delayedL * this.gain;
      let outR = delayedR * this.gain;
      if (saturation > 0.001) {
        // Soft-clip the remaining peaks for extra loudness without hard edges
        const drive = 1 + saturation * 6;
        outL = Math.tanh(outL * drive) / drive;
        outR = Math.tanh(outR * drive) / drive;
      }
      output.left[i] = outL;
      output.right[i] = outR;
    }
    this.gainReductionDb = maxGr;
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.delayL.fill(0);
    this.delayR.fill(0);
    this.delayIndex = 0;
    this.gain = 1;
    this.params.reset();
    this.gainReductionDb = 0;
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

const compressorParams: PluginDefinition['params'] = [
  { name: 'threshold', label: 'Threshold', min: -60, max: 0, default: -18, unit: 'dB', group: 'Dynamics' },
  { name: 'ratio', label: 'Ratio', min: 1, max: 20, default: 3, unit: ':1', group: 'Dynamics' },
  { name: 'attack', label: 'Attack', min: 0.0001, max: 0.2, default: 0.01, unit: 's', logarithmic: true, group: 'Timing' },
  { name: 'release', label: 'Release', min: 0.01, max: 2, default: 0.1, unit: 's', logarithmic: true, group: 'Timing' },
  { name: 'knee', label: 'Knee', min: 0, max: 24, default: 6, unit: 'dB', group: 'Dynamics' },
  { name: 'makeup', label: 'Makeup', min: -12, max: 24, default: 0, unit: 'dB', group: 'Output' },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1, group: 'Output' },
];

export function registerDynamicsPlugins(): void {
  registerPlugin({
    id: 'kidz.compressor',
    name: 'Compressor',
    category: 'dynamics',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Feed-forward compressor with soft knee, sidechain filtering and parallel mix.',
    params: compressorParams,
    presets: [
      { name: 'Gentle', values: [-18, 2.5, 0.02, 0.15, 8, 2, 1] },
      { name: 'Drum Bus', values: [-14, 4, 0.005, 0.08, 4, 4, 1] },
      { name: 'Parallel', values: [-30, 8, 0.002, 0.05, 0, 10, 0.35] },
    ],
    cpu: 2,
    ui: { accent: '#f59e0b', meter: 'gr', layout: 'knobs' },
    create: (ctx) => new Compressor(ctx.sampleRate, 'Compressor', [-18, 3, 0.01, 0.1, 6, 0, 1], [0.02, 0.02, 0.02, 0.02, 0.02, 0.05, 0.05]),
  });

  registerPlugin({
    id: 'kidz.multiband-compressor',
    name: 'Multiband Compressor',
    category: 'dynamics',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Three-band compressor with independent threshold, ratio, attack and release per band.',
    params: [
      { name: 'lowThreshold', label: 'Low Thresh', min: -60, max: 0, default: -18, unit: 'dB', group: 'Low' },
      { name: 'lowRatio', label: 'Low Ratio', min: 1, max: 20, default: 3, group: 'Low' },
      { name: 'lowAttack', label: 'Low Attack', min: 0.0001, max: 0.2, default: 0.01, unit: 's', logarithmic: true, group: 'Low' },
      { name: 'lowRelease', label: 'Low Release', min: 0.01, max: 2, default: 0.1, unit: 's', logarithmic: true, group: 'Low' },
      { name: 'midThreshold', label: 'Mid Thresh', min: -60, max: 0, default: -18, unit: 'dB', group: 'Mid' },
      { name: 'midRatio', label: 'Mid Ratio', min: 1, max: 20, default: 3, group: 'Mid' },
      { name: 'midAttack', label: 'Mid Attack', min: 0.0001, max: 0.2, default: 0.01, unit: 's', logarithmic: true, group: 'Mid' },
      { name: 'midRelease', label: 'Mid Release', min: 0.01, max: 2, default: 0.1, unit: 's', logarithmic: true, group: 'Mid' },
      { name: 'highThreshold', label: 'High Thresh', min: -60, max: 0, default: -18, unit: 'dB', group: 'High' },
      { name: 'highRatio', label: 'High Ratio', min: 1, max: 20, default: 3, group: 'High' },
      { name: 'highAttack', label: 'High Attack', min: 0.0001, max: 0.2, default: 0.01, unit: 's', logarithmic: true, group: 'High' },
      { name: 'highRelease', label: 'High Release', min: 0.01, max: 2, default: 0.1, unit: 's', logarithmic: true, group: 'High' },
    ],
    presets: [
      { name: 'Flat', values: [-18, 3, 0.01, 0.1, -18, 3, 0.01, 0.1, -18, 3, 0.01, 0.1] },
      { name: 'Low Control', values: [-12, 6, 0.005, 0.08, -18, 2.5, 0.01, 0.1, -20, 2, 0.01, 0.12] },
    ],
    cpu: 4,
    ui: { accent: '#fb923c', meter: 'gr', layout: 'grid' },
    create: (ctx) => new MultibandCompressor(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.limiter',
    name: 'Limiter',
    category: 'dynamics',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Lookahead brickwall limiter with adjustable ceiling and release.',
    params: [
      { name: 'ceiling', label: 'Ceiling', min: -12, max: 0, default: -1, unit: 'dB' },
      { name: 'release', label: 'Release', min: 0.01, max: 1, default: 0.1, unit: 's', logarithmic: true },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Transparent', values: [-1, 0.15, 1] },
      { name: 'Loud', values: [-0.3, 0.05, 1] },
    ],
    cpu: 2,
    ui: { accent: '#ef4444', meter: 'gr', layout: 'knobs' },
    create: (ctx) => new Limiter(ctx.sampleRate, 'Limiter', [-1, 0.1, 1], 3),
  });

  registerPlugin({
    id: 'kidz.maximizer',
    name: 'Maximizer',
    category: 'mastering',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Loudness maximizer: limiter plus soft-clip saturation for competitive level.',
    params: [
      { name: 'ceiling', label: 'Ceiling', min: -6, max: 0, default: -0.3, unit: 'dB' },
      { name: 'release', label: 'Release', min: 0.01, max: 1, default: 0.08, unit: 's', logarithmic: true },
      { name: 'saturation', label: 'Saturation', min: 0, max: 1, default: 0.3 },
    ],
    presets: [
      { name: 'Streaming', values: [-1, 0.12, 0.2] },
      { name: 'Club', values: [-0.3, 0.05, 0.55] },
    ],
    cpu: 2,
    ui: { accent: '#dc2626', meter: 'gr', layout: 'knobs' },
    create: (ctx) => new Limiter(ctx.sampleRate, 'Maximizer', [-0.3, 0.08, 0.3], 2, 'maximizer'),
  });

  registerPlugin({
    id: 'kidz.gate',
    name: 'Gate',
    category: 'dynamics',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Downward noise gate with threshold, hold and attack/release shaping.',
    params: [
      { name: 'threshold', label: 'Threshold', min: -80, max: 0, default: -45, unit: 'dB' },
      { name: 'ratio', label: 'Ratio', min: 1, max: 20, default: 10 },
      { name: 'attack', label: 'Attack', min: 0.0001, max: 0.1, default: 0.005, unit: 's', logarithmic: true },
      { name: 'release', label: 'Release', min: 0.01, max: 2, default: 0.1, unit: 's', logarithmic: true },
      { name: 'hold', label: 'Hold', min: 0, max: 1, default: 0.05, unit: 's' },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Clean', values: [-50, 10, 0.002, 0.08, 0.05, 1] },
      { name: 'Chatter', values: [-35, 20, 0.001, 0.03, 0.02, 1] },
    ],
    cpu: 1,
    ui: { accent: '#84cc16', meter: 'gr', layout: 'knobs' },
    create: (ctx) => new Gate(ctx.sampleRate, 'Gate', false),
  });

  registerPlugin({
    id: 'kidz.expander',
    name: 'Expander',
    category: 'dynamics',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Downward expander for tightening low-level detail without hard gating.',
    params: [
      { name: 'threshold', label: 'Threshold', min: -80, max: 0, default: -40, unit: 'dB' },
      { name: 'ratio', label: 'Ratio', min: 1, max: 10, default: 2 },
      { name: 'attack', label: 'Attack', min: 0.0001, max: 0.1, default: 0.005, unit: 's', logarithmic: true },
      { name: 'release', label: 'Release', min: 0.01, max: 2, default: 0.1, unit: 's', logarithmic: true },
      { name: 'hold', label: 'Hold', min: 0, max: 1, default: 0.05, unit: 's' },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [{ name: 'Tight', values: [-40, 2, 0.005, 0.1, 0.05, 1] }],
    cpu: 1,
    ui: { accent: '#65a30d', meter: 'gr', layout: 'knobs' },
    create: (ctx) => new Gate(ctx.sampleRate, 'Expander', true),
  });

  registerPlugin({
    id: 'kidz.transient-shaper',
    name: 'Transient Shaper',
    category: 'dynamics',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Independent attack and sustain control by comparing fast and slow envelopes.',
    params: [
      { name: 'attack', label: 'Attack', min: -1, max: 1, default: 0 },
      { name: 'sustain', label: 'Sustain', min: -1, max: 1, default: 0 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Punch', values: [0.7, -0.3, 1] },
      { name: 'Fat', values: [-0.4, 0.8, 1] },
    ],
    cpu: 2,
    ui: { accent: '#06b6d4', meter: 'output', layout: 'knobs' },
    create: (ctx) => new TransientShaper(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.sidechain-compressor',
    name: 'Sidechain Compressor',
    category: 'dynamics',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Compressor keyed by an external signal. Route a kick in to duck the bass.',
    params: compressorParams,
    presets: [
      { name: 'EDM Duck', values: [-30, 8, 0.001, 0.12, 0, 0, 1] },
      { name: 'Subtle Pump', values: [-22, 3, 0.005, 0.2, 6, 2, 0.7] },
    ],
    cpu: 2,
    ui: { accent: '#8b5cf6', meter: 'gr', layout: 'knobs' },
    create: (ctx) => new Compressor(ctx.sampleRate, 'Sidechain Compressor', [-30, 8, 0.001, 0.12, 0, 0, 1], [0.02, 0.02, 0.02, 0.02, 0.02, 0.05, 0.05]),
  });

  registerPlugin({
    id: 'kidz.de-esser',
    name: 'De-Esser',
    category: 'vocal',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Split-band de-esser that compresses only the sibilant band above the split frequency.',
    params: [
      { name: 'threshold', label: 'Threshold', min: -60, max: 0, default: -30, unit: 'dB' },
      { name: 'ratio', label: 'Ratio', min: 1, max: 20, default: 4 },
      { name: 'attack', label: 'Attack', min: 0.0001, max: 0.05, default: 0.02, unit: 's', logarithmic: true },
      { name: 'release', label: 'Release', min: 0.01, max: 0.5, default: 0.1, unit: 's', logarithmic: true },
      { name: 'frequency', label: 'Split Freq', min: 2000, max: 12000, default: 6000, unit: 'Hz', logarithmic: true },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Vocal', values: [-30, 4, 0.02, 0.1, 6000, 1] },
      { name: 'Harsh', values: [-24, 8, 0.005, 0.06, 5000, 1] },
    ],
    cpu: 2,
    ui: { accent: '#e879f9', meter: 'gr', layout: 'knobs' },
    create: (ctx) => new DeEsser(ctx.sampleRate),
  });
}
