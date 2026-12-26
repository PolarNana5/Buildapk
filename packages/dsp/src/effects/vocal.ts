import { Biquad } from '../dsp/biquad.js';
import { clamp, dbToGain } from '../dsp/math.js';
import { createProcessor, getPlugin, registerPlugin } from '../registry.js';
import { PITCH_CLASSES, SCALE_INTERVALS, YinDetector, snapToScale } from '../dsp/pitch-detect.js';
import { PitchShifter } from './pitch.js';
import { Exciter, GranularProcessor, ReverseProcessor, RingModulator, StutterEngine } from './experimental.js';
import { DelayLine, ParamStore, mixDryWet } from './base.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from '../types.js';

const SCALES = Object.keys(SCALE_INTERVALS);

/* ------------------------------------------------------------------ */
/* Auto pitch correction                                               */
/* ------------------------------------------------------------------ */

/**
 * YIN-based auto-tune.
 *
 * Detects the incoming fundamental, snaps it to the nearest note of the chosen
 * scale, and drives a crossfading pitch shifter toward that correction.
 * `speed` controls how fast the correction is applied — 0 gives the hard
 * "Cher" effect, higher values sound like a careful comping engineer.
 */
class AutoTune implements AudioProcessor {
  readonly displayName: string;
  private detector: YinDetector;
  private shifter: PitchShifter;
  private params: ParamStore;
  private sampleRate: number;
  private hopCounter = 0;
  private readonly hopSize: number;
  private correction = 0;
  private targetCorrection = 0;
  private detectedHz = 0;
  private confidence = 0;
  private fast: boolean;

  constructor(sampleRate: number, name: string, fast: boolean) {
    this.displayName = name;
    this.fast = fast;
    this.sampleRate = sampleRate;
    this.detector = new YinDetector(sampleRate, 70, 1100, fast ? 0.2 : 0.15);
    this.shifter = new PitchShifter(sampleRate, 0.08);
    this.hopSize = fast ? 256 : 1024;
    this.params = new ParamStore(
      [0, 0.5, 1, 0],
      [0.02, 0.02, 0.05, 0.05],
      sampleRate,
    );
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.detector = new YinDetector(ctx.sampleRate, 70, 1100, this.fast ? 0.2 : 0.15);
    this.shifter.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const root = Math.round(this.params.get(0));
    const scaleIndex = Math.round(this.params.get(1) * (SCALES.length - 1));
    const amount = this.params.get(2);
    const mix = this.params.get(3);
    const scale = SCALES[clamp(scaleIndex, 0, SCALES.length - 1)];

    // Correction speed: 0 = instant snap, 1 = slow glide
    const speed = this.fast ? 0.02 : 0.05;

    for (let i = 0; i < input.frames; i++) {
      const mono = (input.left[i] + input.right[i]) * 0.5;
      const ready = this.detector.push(mono);
      this.hopCounter++;
      if (ready && this.hopCounter >= this.hopSize) {
        this.hopCounter = 0;
        const hz = this.detector.detect();
        this.confidence = this.detector.confidence;
        if (hz > 0 && this.confidence > 0.35) {
          this.detectedHz = hz;
          const semitones = snapToScale(hz, root, scale);
          this.targetCorrection = clamp(semitones, -2, 2) * amount;
        } else {
          // Unvoiced: hold the last correction rather than jumping
          this.targetCorrection *= 0.9;
        }
      }

      // Smooth toward the target; the smoothing time is the "speed" control
      this.correction += (this.targetCorrection - this.correction) * (this.fast ? 0.06 : 0.02) * (0.2 + speed * 4);

      const wetL = this.shifter.processSample(input.left[i], this.correction);
      const wetR = this.shifter.processSample(input.right[i], this.correction);
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  /** Exposed for the UI meter. */
  get detectedFrequency(): number {
    return this.detectedHz;
  }
  get detectedConfidence(): number {
    return this.confidence;
  }
  reset(): void {
    this.detector.reset();
    this.shifter.reset();
    this.params.reset();
    this.correction = 0;
    this.targetCorrection = 0;
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Pitch / formant                                                     */
/* ------------------------------------------------------------------ */

class PitchShiftPlugin implements AudioProcessor {
  readonly displayName: string;
  private shifterL: PitchShifter;
  private shifterR: PitchShifter;
  private formantFilters: Biquad[] = [];
  private formantFiltersR: Biquad[] = [];
  private params: ParamStore;
  private sampleRate: number;
  private withFormant: boolean;

  constructor(sampleRate: number, name: string, withFormant: boolean) {
    this.displayName = name;
    this.withFormant = withFormant;
    this.sampleRate = sampleRate;
    this.shifterL = new PitchShifter(sampleRate);
    this.shifterR = new PitchShifter(sampleRate);
    for (const freq of [500, 1500, 2500, 3200]) {
      this.formantFilters.push(new Biquad(sampleRate, 'peaking', freq, 1.2, 6));
      this.formantFiltersR.push(new Biquad(sampleRate, 'peaking', freq, 1.2, 6));
    }
    this.params = new ParamStore(withFormant ? [0, 1, 0, 1] : [0, 1, 1, 0], [0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.shifterL.setSampleRate(ctx.sampleRate);
    this.shifterR.setSampleRate(ctx.sampleRate);
    for (const f of [...this.formantFilters, ...this.formantFiltersR]) f.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const semitones = this.params.get(0);
    const formantRatio = this.params.get(1);
    const mix = this.params.get(2);

    if (this.withFormant) {
      const base = [500, 1500, 2500, 3200];
      for (let i = 0; i < 4; i++) {
        const f = clamp(base[i] * formantRatio, 80, ctx.sampleRate * 0.45);
        this.formantFilters[i].setFrequency(f);
        this.formantFiltersR[i].setFrequency(f);
      }
    }

    for (let i = 0; i < input.frames; i++) {
      let l = this.shifterL.processSample(input.left[i], semitones);
      let r = this.shifterR.processSample(input.right[i], semitones);
      if (this.withFormant) {
        for (const f of this.formantFilters) l = f.processSample(l);
        for (const f of this.formantFiltersR) r = f.processSample(r);
      }
      output.left[i] = mixDryWet(input.left[i], l, mix);
      output.right[i] = mixDryWet(input.right[i], r, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.shifterL.reset();
    this.shifterR.reset();
    for (const f of [...this.formantFilters, ...this.formantFiltersR]) f.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Doubler / harmonizer                                                */
/* ------------------------------------------------------------------ */

/** Two detuned, delayed copies panned hard left and right. */
class VocalDoubler implements AudioProcessor {
  readonly displayName = 'Vocal Doubler';
  private delayL: DelayLine;
  private delayR: DelayLine;
  private shifterL: PitchShifter;
  private shifterR: PitchShifter;
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.delayL = new DelayLine(0.1, sampleRate);
    this.delayR = new DelayLine(0.1, sampleRate);
    this.shifterL = new PitchShifter(sampleRate);
    this.shifterR = new PitchShifter(sampleRate);
    this.params = new ParamStore([12, 15, 0.7, 1], [0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.delayL = new DelayLine(0.1, ctx.sampleRate);
    this.delayR = new DelayLine(0.1, ctx.sampleRate);
    this.shifterL.setSampleRate(ctx.sampleRate);
    this.shifterR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const detuneCents = this.params.get(0);
    const delayMs = this.params.get(1);
    const amount = this.params.get(2);
    const mix = this.params.get(3);

    const delaySamples = clamp((delayMs / 1000) * this.sampleRate, 2, this.delayL.size - 4);
    const semitones = detuneCents / 100;

    for (let i = 0; i < input.frames; i++) {
      const delayedL = this.delayL.process(input.left[i], delaySamples);
      const delayedR = this.delayR.process(input.right[i], delaySamples);
      // Opposite detune per side is what makes the double sound wide rather
      // than merely chorused
      const wetL = this.shifterL.processSample(delayedL, semitones) * amount;
      const wetR = this.shifterR.processSample(delayedR, -semitones) * amount;
      output.left[i] = mixDryWet(input.left[i], input.left[i] + wetL, mix);
      output.right[i] = mixDryWet(input.right[i], input.right[i] + wetR, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.delayL.reset();
    this.delayR.reset();
    this.shifterL.reset();
    this.shifterR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/** Generates a harmony a chosen interval away from the detected pitch. */
class VocalHarmonizer implements AudioProcessor {
  readonly displayName = 'Vocal Harmonizer';
  private detector: YinDetector;
  private shifterL: PitchShifter;
  private shifterR: PitchShifter;
  private params: ParamStore;
  private sampleRate: number;
  private hopCounter = 0;
  private intervalSemitones = 0;
  private mixAmount = 0.5;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.detector = new YinDetector(sampleRate, 80, 1000, 0.18);
    this.shifterL = new PitchShifter(sampleRate);
    this.shifterR = new PitchShifter(sampleRate);
    this.params = new ParamStore([2, 0, 0.5, 0.8], [0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.detector = new YinDetector(ctx.sampleRate, 80, 1000, 0.18);
    this.shifterL.setSampleRate(ctx.sampleRate);
    this.shifterR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const interval = this.params.get(0);
    const keyOffset = this.params.get(1);
    this.mixAmount = this.params.get(2);
    const mix = this.params.get(3);

    // The interval is quantised to a scale step relative to the key
    const scaleIntervals = SCALE_INTERVALS.major;
    const snapped = scaleIntervals[Math.round(interval) % scaleIntervals.length] ?? interval;
    this.intervalSemitones = snapped + keyOffset;

    for (let i = 0; i < input.frames; i++) {
      const mono = (input.left[i] + input.right[i]) * 0.5;
      const ready = this.detector.push(mono);
      this.hopCounter++;
      if (ready && this.hopCounter >= 512) {
        this.hopCounter = 0;
        const hz = this.detector.detect();
        if (hz <= 0 || this.detector.confidence < 0.3) this.intervalSemitones *= 0.95;
      }
      const wetL = this.shifterL.processSample(input.left[i], this.intervalSemitones) * this.mixAmount;
      const wetR = this.shifterR.processSample(input.right[i], this.intervalSemitones) * this.mixAmount;
      output.left[i] = mixDryWet(input.left[i], input.left[i] + wetL, mix);
      output.right[i] = mixDryWet(input.right[i], input.right[i] + wetR, mix);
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
    this.shifterL.reset();
    this.shifterR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Character / destruction                                             */
/* ------------------------------------------------------------------ */

/** Robot voice: ring modulation plus a comb resonator for the metallic ring. */
class RobotVoice implements AudioProcessor {
  readonly displayName = 'Robot Voice';
  private ringL: RingModulator;
  private ringR: RingModulator;
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.ringL = new RingModulator(sampleRate);
    this.ringR = new RingModulator(sampleRate);
    this.params = new ParamStore([80, 0.8, 1], [0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.ringL.setSampleRate(ctx.sampleRate);
    this.ringR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const hz = this.params.get(0);
    const depth = this.params.get(1);
    const mix = this.params.get(2);
    for (let i = 0; i < input.frames; i++) {
      const carrierL = this.ringL.process(1, hz);
      const carrierR = this.ringR.process(1, hz);
      const wetL = input.left[i] * (1 - depth + depth * carrierL * 2);
      const wetR = input.right[i] * (1 - depth + depth * carrierR * 2);
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.ringL.reset();
    this.ringR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/** Telephone / radio: aggressive band-limiting plus compression and grit. */
class BandLimitedVoice implements AudioProcessor {
  readonly displayName: string;
  private hpL: Biquad;
  private hpR: Biquad;
  private lpL: Biquad;
  private lpR: Biquad;
  private compL: Biquad;
  private compR: Biquad;
  private params: ParamStore;
  private sampleRate: number;
  private grit: number;

  constructor(sampleRate: number, name: string, lowCut: number, highCut: number, grit: number, defaults: number[]) {
    this.displayName = name;
    this.sampleRate = sampleRate;
    this.grit = grit;
    this.hpL = new Biquad(sampleRate, 'highpass', lowCut, 0.8);
    this.hpR = new Biquad(sampleRate, 'highpass', lowCut, 0.8);
    this.lpL = new Biquad(sampleRate, 'lowpass', highCut, 0.8);
    this.lpR = new Biquad(sampleRate, 'lowpass', highCut, 0.8);
    this.compL = new Biquad(sampleRate, 'peaking', (lowCut + highCut) / 2, 1.0, 6);
    this.compR = new Biquad(sampleRate, 'peaking', (lowCut + highCut) / 2, 1.0, 6);
    this.params = new ParamStore(defaults, defaults.map(() => 0.05), sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    for (const f of [this.hpL, this.hpR, this.lpL, this.lpR, this.compL, this.compR]) f.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const driveDb = this.params.get(0);
    const presence = this.params.get(1);
    const mix = this.params.get(2);
    const drive = dbToGain(driveDb);

    this.compL.setGainDb(presence);
    this.compR.setGainDb(presence);

    for (let i = 0; i < input.frames; i++) {
      let l = this.hpL.processSample(input.left[i]);
      let r = this.hpR.processSample(input.right[i]);
      l = this.lpL.processSample(l);
      r = this.lpR.processSample(r);
      l = this.compL.processSample(l);
      r = this.compR.processSample(r);
      // Soft saturation gives the "small speaker" grit
      l = Math.tanh(l * drive * this.grit) / Math.max(drive * this.grit, 1e-6) * drive;
      r = Math.tanh(r * drive * this.grit) / Math.max(drive * this.grit, 1e-6) * drive;
      output.left[i] = mixDryWet(input.left[i], l, mix);
      output.right[i] = mixDryWet(input.right[i], r, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    for (const f of [this.hpL, this.hpR, this.lpL, this.lpR, this.compL, this.compR]) f.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/** Buffer-based vocal destruction: reverse, stutter, granular, chop, resample. */
class VocalBufferPlugin implements AudioProcessor {
  readonly displayName: string;
  private mode: 'reverse' | 'stutter' | 'granular' | 'chop' | 'resample';
  private reverseL: ReverseProcessor;
  private reverseR: ReverseProcessor;
  private stutterL: StutterEngine;
  private stutterR: StutterEngine;
  private granularL: GranularProcessor;
  private granularR: GranularProcessor;
  private params: ParamStore;
  private sampleRate: number;
  private holdL = 0;
  private holdR = 0;
  private holdCounter = 0;
  private seed = 987654321;

  constructor(sampleRate: number, name: string, mode: 'reverse' | 'stutter' | 'granular' | 'chop' | 'resample') {
    this.displayName = name;
    this.mode = mode;
    this.sampleRate = sampleRate;
    this.reverseL = new ReverseProcessor(sampleRate, 2);
    this.reverseR = new ReverseProcessor(sampleRate, 2);
    this.stutterL = new StutterEngine(sampleRate, 2);
    this.stutterR = new StutterEngine(sampleRate, 2);
    this.granularL = new GranularProcessor(sampleRate, 1);
    this.granularR = new GranularProcessor(sampleRate, 1);
    this.params = new ParamStore([120, 0.5, 1, 0.5], [0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.reverseL.setSampleRate(ctx.sampleRate);
    this.reverseR.setSampleRate(ctx.sampleRate);
    this.stutterL.setSampleRate(ctx.sampleRate);
    this.stutterR.setSampleRate(ctx.sampleRate);
    this.granularL.setSampleRate(ctx.sampleRate);
    this.granularR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const sizeMs = this.params.get(0);
    const amount = this.params.get(1);
    const speed = this.params.get(2);
    const mix = this.params.get(3);
    const active = amount > 0.01;

    for (let i = 0; i < input.frames; i++) {
      let wetL = input.left[i];
      let wetR = input.right[i];

      switch (this.mode) {
        case 'reverse':
          wetL = this.reverseL.process(input.left[i], active, sizeMs);
          wetR = this.reverseR.process(input.right[i], active, sizeMs);
          break;

        case 'stutter':
          wetL = this.stutterL.process(input.left[i], active, sizeMs, 1 + amount * 8, speed);
          wetR = this.stutterR.process(input.right[i], active, sizeMs, 1 + amount * 8, speed);
          break;

        case 'granular':
          wetL = this.granularL.process(input.left[i], sizeMs, speed, amount, amount * 0.5, this.seed);
          wetR = this.granularR.process(input.right[i], sizeMs, speed, amount, amount * 0.5, this.seed + 7);
          break;

        case 'chop': {
          // Sample-and-hold at a rate derived from the size control
          const holdSamples = Math.max(1, Math.round((sizeMs / 1000) * this.sampleRate * (0.1 + amount * 0.9)));
          if (this.holdCounter <= 0) {
            this.holdL = input.left[i];
            this.holdR = input.right[i];
            this.holdCounter = holdSamples;
          }
          this.holdCounter--;
          wetL = this.holdL;
          wetR = this.holdR;
          break;
        }

        case 'resample': {
          // Bitcrush-style resampling: quantise both amplitude and time
          const holdSamples = Math.max(1, Math.round(1 + amount * 40));
          if (this.holdCounter <= 0) {
            const bits = Math.max(1, Math.round(12 - amount * 10));
            const levels = Math.pow(2, bits);
            this.holdL = Math.round(input.left[i] * levels) / levels;
            this.holdR = Math.round(input.right[i] * levels) / levels;
            this.holdCounter = holdSamples;
          }
          this.holdCounter--;
          wetL = this.holdL;
          wetR = this.holdR;
          break;
        }
      }

      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.reverseL.reset();
    this.reverseR.reset();
    this.stutterL.reset();
    this.stutterR.reset();
    this.granularL.reset();
    this.granularR.reset();
    this.holdCounter = 0;
    this.params.reset();
  }
  dispose(): void {}
}

/** Exciter / enhancer: harmonic generation plus a presence lift. */
class VocalExciter implements AudioProcessor {
  readonly displayName = 'Vocal Exciter';
  private exciter: Exciter;
  private presenceL: Biquad;
  private presenceR: Biquad;
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.exciter = new Exciter(sampleRate);
    this.presenceL = new Biquad(sampleRate, 'peaking', 5000, 1.0, 0);
    this.presenceR = new Biquad(sampleRate, 'peaking', 5000, 1.0, 0);
    this.params = new ParamStore([0.4, 3000, 0, 1], [0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.exciter.setSampleRate(ctx.sampleRate);
    this.presenceL.setSampleRate(ctx.sampleRate);
    this.presenceR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const amount = this.params.get(0);
    const freq = this.params.get(1);
    const presenceDb = this.params.get(2);
    const mix = this.params.get(3);
    this.presenceL.configure('peaking', clamp(freq, 500, ctx.sampleRate * 0.45), 1.0, presenceDb);
    this.presenceR.configure('peaking', clamp(freq, 500, ctx.sampleRate * 0.45), 1.0, presenceDb);
    for (let i = 0; i < input.frames; i++) {
      const wetL = this.presenceL.processSample(this.exciter.process(input.left[i], amount, 'L'));
      const wetR = this.presenceR.processSample(this.exciter.process(input.right[i], amount, 'R'));
      output.left[i] = mixDryWet(input.left[i], wetL, mix);
      output.right[i] = mixDryWet(input.right[i], wetR, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.exciter.reset();
    this.presenceL.reset();
    this.presenceR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/**
 * A thin wrapper that reuses an existing effect processor with vocal-tuned
 * defaults. Keeps the vocal rack consistent without duplicating DSP.
 */
class WrappedProcessor implements AudioProcessor {
  readonly displayName: string;
  private inner: AudioProcessor;
  constructor(name: string, inner: AudioProcessor) {
    this.displayName = name;
    this.inner = inner;
  }
  prepare(ctx: PluginContext): void {
    this.inner.prepare(ctx);
  }
  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.inner.process(input, output, ctx);
  }
  setParam(index: number, value: number): void {
    this.inner.setParam(index, value);
  }
  getParam(index: number): number {
    return this.inner.getParam(index);
  }
  reset(): void {
    this.inner.reset();
  }
  dispose(): void {
    this.inner.dispose();
  }
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

const scaleSteps = SCALES;

export function registerVocalPlugins(): void {
  const autoTuneParams: PluginDefinition['params'] = [
    { name: 'key', label: 'Key', min: 0, max: 11, default: 0, steps: [...PITCH_CLASSES] },
    { name: 'scale', label: 'Scale', min: 0, max: scaleSteps.length - 1, default: 0, steps: [...scaleSteps] },
    { name: 'amount', label: 'Amount', min: 0, max: 1, default: 1 },
    { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
  ];

  registerPlugin({
    id: 'kidz.auto-pitch-correction',
    name: 'Auto Pitch Correction',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: 'YIN pitch detection snapped to a scale, driving a crossfading pitch shifter. The auto-tune engine.',
    params: autoTuneParams,
    presets: [
      { name: 'Hard Tune', values: [0, 0, 1, 1] },
      { name: 'Subtle', values: [0, 1, 0.6, 0.8] },
      { name: 'Natural', values: [0, 5, 0.4, 0.7] },
    ],
    cpu: 4,
    ui: { accent: '#f472b6', meter: 'output', layout: 'knobs' },
    create: (ctx) => new AutoTune(ctx.sampleRate, 'Auto Pitch Correction', false),
  });

  registerPlugin({
    id: 'kidz.realtime-pitch-correction',
    name: 'Real-Time Pitch Correction',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: 'Low-latency variant of the auto-tune with a shorter detection window for tracking fast runs.',
    params: autoTuneParams,
    presets: [
      { name: 'Tracking', values: [0, 0, 1, 1] },
      { name: 'Fast Runs', values: [0, 4, 0.9, 1] },
    ],
    cpu: 4,
    ui: { accent: '#ec4899', meter: 'output', layout: 'knobs' },
    create: (ctx) => new AutoTune(ctx.sampleRate, 'Real-Time Pitch Correction', true),
  });

  const pitchParams: PluginDefinition['params'] = [
    { name: 'semitones', label: 'Semitones', min: -24, max: 24, default: 0, unit: 'st' },
    { name: 'formant', label: 'Formant', min: 0.5, max: 2, default: 1 },
    { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
  ];

  registerPlugin({
    id: 'kidz.pitch-shifter',
    name: 'Pitch Shifter',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: 'Dual-tap crossfading pitch shift, ±24 semitones, click-free across the whole range.',
    params: pitchParams,
    presets: [
      { name: 'Octave Up', values: [12, 1, 1] },
      { name: 'Octave Down', values: [-12, 1, 1] },
      { name: 'Fifth', values: [7, 1, 0.8] },
    ],
    cpu: 3,
    ui: { accent: '#d946ef', meter: 'output', layout: 'knobs' },
    create: (ctx) => new PitchShiftPlugin(ctx.sampleRate, 'Pitch Shifter', false),
  });

  registerPlugin({
    id: 'kidz.formant-shifter',
    name: 'Formant Shifter',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: 'Shifts the spectral envelope independently of pitch using a four-band peaking bank. Bigger or smaller voice.',
    params: pitchParams,
    presets: [
      { name: 'Bigger', values: [0, 0.7, 1] },
      { name: 'Smaller', values: [0, 1.4, 1] },
      { name: 'Chipmunk', values: [5, 1.3, 1] },
    ],
    cpu: 3,
    ui: { accent: '#c026d3', meter: 'output', layout: 'knobs' },
    create: (ctx) => new PitchShiftPlugin(ctx.sampleRate, 'Formant Shifter', true),
  });

  registerPlugin({
    id: 'kidz.vocal-doubler',
    name: 'Vocal Doubler',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: 'Two oppositely-detuned delayed copies panned wide. Instant stacked-vocal thickness.',
    params: [
      { name: 'detune', label: 'Detune', min: 0, max: 50, default: 12, unit: 'cents' },
      { name: 'delay', label: 'Delay', min: 1, max: 60, default: 15, unit: 'ms' },
      { name: 'amount', label: 'Amount', min: 0, max: 1, default: 0.7 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Wide Double', values: [15, 18, 0.8, 1] },
      { name: 'Subtle', values: [8, 10, 0.4, 1] },
    ],
    cpu: 3,
    ui: { accent: '#e879f9', meter: 'output', layout: 'knobs' },
    create: (ctx) => new VocalDoubler(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.vocal-harmonizer',
    name: 'Vocal Harmonizer',
    category: 'vocal',
    vendor: 'Kidz Audio',
    // Pitch tracking runs on the mono sum, so the channels are linked by design
    stereoLinked: true,
    description: 'Detects the sung pitch and generates a harmony voice at a scale-relative interval.',
    params: [
      { name: 'interval', label: 'Interval', min: 0, max: 6, default: 2, steps: ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'] },
      { name: 'keyOffset', label: 'Key Offset', min: -12, max: 12, default: 0, unit: 'st' },
      { name: 'amount', label: 'Amount', min: 0, max: 1, default: 0.5 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.8 },
    ],
    presets: [
      { name: 'Third Up', values: [2, 0, 0.5, 0.8] },
      { name: 'Fifth', values: [4, 0, 0.45, 0.7] },
      { name: 'Octave', values: [0, 12, 0.35, 0.6] },
    ],
    cpu: 4,
    ui: { accent: '#f0abfc', meter: 'output', layout: 'knobs' },
    create: (ctx) => new VocalHarmonizer(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.robot-voice',
    name: 'Robot Voice',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: 'Ring modulation against a tunable carrier. Hard metallic robot character.',
    params: [
      { name: 'carrier', label: 'Carrier', min: 20, max: 2000, default: 80, unit: 'Hz', logarithmic: true },
      { name: 'depth', label: 'Depth', min: 0, max: 1, default: 0.8 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Dalek', values: [110, 1, 1] },
      { name: 'Subtle', values: [60, 0.4, 0.8] },
    ],
    cpu: 2,
    ui: { accent: '#94a3b8', meter: 'output', layout: 'knobs' },
    create: (ctx) => new RobotVoice(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.telephone-voice',
    name: 'Telephone Voice',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: '300 Hz – 3.4 kHz band-limit with presence lift and small-speaker saturation.',
    params: [
      { name: 'drive', label: 'Drive', min: 0, max: 30, default: 12, unit: 'dB' },
      { name: 'presence', label: 'Presence', min: -12, max: 18, default: 6, unit: 'dB' },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Landline', values: [12, 6, 1] },
      { name: 'Megaphone', values: [20, 10, 1] },
    ],
    cpu: 2,
    ui: { accent: '#64748b', meter: 'output', layout: 'knobs' },
    create: (ctx) => new BandLimitedVoice(ctx.sampleRate, 'Telephone Voice', 300, 3400, 1.5, [12, 6, 1]),
  });

  registerPlugin({
    id: 'kidz.vocal-radio',
    name: 'Vocal Radio',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: 'Narrower band than telephone with heavier compression and grit. Broadcast character.',
    params: [
      { name: 'drive', label: 'Drive', min: 0, max: 36, default: 18, unit: 'dB' },
      { name: 'presence', label: 'Presence', min: -12, max: 24, default: 10, unit: 'dB' },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'AM Radio', values: [18, 10, 1] },
      { name: 'Shortwave', values: [26, 14, 1] },
    ],
    cpu: 2,
    ui: { accent: '#78716c', meter: 'output', layout: 'knobs' },
    create: (ctx) => new BandLimitedVoice(ctx.sampleRate, 'Vocal Radio', 400, 2800, 2.5, [18, 10, 1]),
  });

  const bufferParams: PluginDefinition['params'] = [
    { name: 'size', label: 'Size', min: 10, max: 500, default: 120, unit: 'ms', logarithmic: true },
    { name: 'amount', label: 'Amount', min: 0, max: 1, default: 0.5 },
    { name: 'speed', label: 'Speed', min: 0.25, max: 4, default: 1 },
    { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.5 },
  ];

  const bufferPlugins: Array<[string, string, 'reverse' | 'stutter' | 'granular' | 'chop' | 'resample', string, string, number[]]> = [
    ['kidz.reverse-vocal', 'Reverse Vocal', 'reverse', 'Buffers a window and plays it backwards. Build the riser before the drop.', '#a78bfa', [250, 1, 1, 1]],
    ['kidz.stutter-vocal', 'Stutter Vocal', 'stutter', 'Captures a slice and replays it at a rate set by the repeats control.', '#8b5cf6', [90, 0.6, 1, 0.8]],
    ['kidz.granular-vocal', 'Granular Vocal', 'granular', 'Overlapping Hann-windowed grains with jitter. Smears the voice into a texture.', '#7c3aed', [70, 0.5, 1, 0.8]],
    ['kidz.vocal-chop', 'Vocal Chop', 'chop', 'Sample-and-hold chopping at a rate derived from the size control.', '#6d28d9', [120, 0.5, 1, 0.9]],
    ['kidz.vocal-resampler', 'Vocal Resampler', 'resample', 'Bit-depth and sample-rate reduction together. Lo-fi destruction.', '#5b21b6', [120, 0.5, 1, 1]],
  ];

  for (const [id, name, mode, description, accent, defaults] of bufferPlugins) {
    registerPlugin({
      id,
      name,
      category: 'vocal',
      vendor: 'Kidz Audio',
      description,
      params: bufferParams,
      presets: [
        { name: 'Default', values: defaults },
        { name: 'Heavy', values: [Math.min(400, defaults[0] * 2), 1, 0.5, 1] },
      ],
      cpu: 3,
      ui: { accent, meter: 'output', layout: 'knobs' },
      create: (ctx) => new VocalBufferPlugin(ctx.sampleRate, name, mode),
    });
  }

  registerPlugin({
    id: 'kidz.vocal-exciter',
    name: 'Vocal Exciter',
    category: 'vocal',
    vendor: 'Kidz Audio',
    description: 'Highpass, rectify and mix back to generate harmonics. Adds air without raising the level.',
    params: [
      { name: 'amount', label: 'Amount', min: 0, max: 1, default: 0.4 },
      { name: 'frequency', label: 'Frequency', min: 500, max: 12000, default: 3000, unit: 'Hz', logarithmic: true },
      { name: 'presence', label: 'Presence', min: -12, max: 18, default: 0, unit: 'dB' },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Air', values: [0.5, 6000, 2, 1] },
      { name: 'Presence', values: [0.3, 3500, 4, 1] },
    ],
    cpu: 2,
    ui: { accent: '#fbbf24', meter: 'output', layout: 'knobs' },
    create: (ctx) => new VocalExciter(ctx.sampleRate),
  });

  /* Composed vocal chains — reuse the core processors with vocal tuning. */
  const composed: Array<[string, string, string, string, string, number[]]> = [
    ['kidz.vocal-compressor', 'Vocal Compressor', 'kidz.compressor', 'Opto-style vocal levelling with soft knee and parallel mix.', '#fb923c', [-20, 3.5, 0.008, 0.12, 10, 3, 1]],
    ['kidz.vocal-gate', 'Vocal Gate', 'kidz.gate', 'Removes breaths and room noise between phrases.', '#84cc16', [-42, 8, 0.002, 0.08, 0.04, 1]],
    ['kidz.vocal-eq', 'Vocal EQ', 'kidz.parametric-eq', 'Four-band parametric tuned for the vocal range.', '#38bdf8', [150, -2, 0.8, 500, -2, 1.2, 3000, 3, 1.0, 11000, 2, 0.7]],
    ['kidz.vocal-saturation', 'Vocal Saturation', 'kidz.tube-saturation', 'Even-harmonic warmth that thickens without adding grit.', '#fbbf24', [5, 11000, 1, 0]],
    ['kidz.vocal-distortion', 'Vocal Distortion', 'kidz.overdrive', 'Asymmetric diode clipping for aggressive vocal character.', '#f97316', [14, 6000, 1, -3]],
    ['kidz.vocal-reverb', 'Vocal Reverb', 'kidz.plate-reverb', 'Dense plate tail tuned for lead vocals.', '#a78bfa', [0.8, 0.3, 0.9, 0.015, 0.28, 0.9]],
    ['kidz.vocal-delay', 'Vocal Delay', 'kidz.ping-pong-delay', 'Tempo-friendly ping-pong delay for throws and tails.', '#34d399', [280, 0.4, 0.22, 0.6, 0.7]],
    ['kidz.vocal-chorus', 'Vocal Chorus', 'kidz.chorus', 'Three-voice chorus for width on stacked harmonies.', '#22d3ee', [0.9, 0.005, 0.3, 0.6, 0.4]],
    ['kidz.vocal-flanger', 'Vocal Flanger', 'kidz.flanger', 'Short modulated delay for a jet-plane sweep.', '#67e8f9', [0.25, 0.0025, 0.7, 0.0015, 0.5]],
    ['kidz.vocal-phaser', 'Vocal Phaser', 'kidz.phaser', 'Six-stage allpass sweep for a liquid vocal texture.', '#a5b4fc', [0.4, 350, 2200, 0.55, 0.6]],
  ];

  for (const [id, name, sourceId, description, accent, defaults] of composed) {
    registerPlugin({
      id,
      name,
      category: 'vocal',
      vendor: 'Kidz Audio',
      stereoLinked: getPlugin(sourceId)?.stereoLinked === true,
      description,
      params: buildParamsFrom(sourceId),
      presets: [{ name: 'Vocal', values: defaults }],
      cpu: 2,
      ui: { accent, meter: 'output', layout: 'knobs' },
      create: (ctx) => new WrappedProcessor(name, createProcessor(sourceId, ctx)),
    });
  }
}

/** Reads the parameter list of an already-registered plugin. */
function buildParamsFrom(id: string): PluginDefinition['params'] {
  const def = getPlugin(id);
  if (!def) throw new Error(`Composed vocal plugin references unknown plugin: ${id}`);
  return def.params;
}
