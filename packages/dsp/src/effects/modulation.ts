import { AllpassFilter, DelayLine, ParamStore, mixDryWet } from './base.js';
import { Biquad } from '../dsp/biquad.js';
import { clamp } from '../dsp/math.js';
import { registerPlugin } from '../registry.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from '../types.js';

/** Shared LFO with several shapes and tempo sync. */
class Lfo {
  phase = 0;
  private sampleRate: number;
  shape: 'sine' | 'triangle' | 'square' | 'saw' = 'sine';

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
  }

  process(hz: number): number {
    const p = this.phase;
    this.phase += hz / this.sampleRate;
    if (this.phase >= 1) this.phase -= 1;
    switch (this.shape) {
      case 'sine':
        return Math.sin(p * Math.PI * 2);
      case 'triangle':
        return p < 0.5 ? 4 * p - 1 : 3 - 4 * p;
      case 'square':
        return p < 0.5 ? 1 : -1;
      case 'saw':
        return 2 * p - 1;
    }
  }

  reset(): void {
    this.phase = 0;
  }
}

/* ------------------------------------------------------------------ */
/* Chorus                                                              */
/* ------------------------------------------------------------------ */

class Chorus implements AudioProcessor {
  readonly displayName: string;
  /** One delay per voice per channel — never shared across L and R. */
  private delaysL: DelayLine[] = [];
  private delaysR: DelayLine[] = [];
  private lfos: Lfo[] = [];
  private params: ParamStore;
  private sampleRate: number;
  private voices: number;

  constructor(sampleRate: number, name: string, voices = 3) {
    this.displayName = name;
    this.sampleRate = sampleRate;
    this.voices = voices;
    for (let i = 0; i < voices; i++) {
      this.delaysL.push(new DelayLine(0.05, sampleRate));
      this.delaysR.push(new DelayLine(0.05, sampleRate));
      const lfo = new Lfo(sampleRate);
      lfo.phase = i / voices;
      this.lfos.push(lfo);
    }
    this.params = new ParamStore([1.2, 0.004, 0.4, 0, 0.5], [0.05, 0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    for (const d of this.delaysL) d.reset();
    for (const d of this.delaysR) d.reset();
    for (const l of this.lfos) l.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const rate = this.params.get(0);
    const depth = this.params.get(1);
    const feedback = this.params.get(2);
    const stereo = this.params.get(3);
    const mix = this.params.get(4);

    const baseDelay = 0.008 * this.sampleRate;
    const depthSamples = depth * this.sampleRate * 0.5;
    const fb = feedback * 0.3;

    for (let i = 0; i < input.frames; i++) {
      let sumL = 0;
      let sumR = 0;
      for (let v = 0; v < this.voices; v++) {
        const lfoL = this.lfos[v].process(rate);
        const lfoR = this.lfos[v].process(rate * (1 + stereo * 0.01));
        const readL = this.delaysL[v].read(baseDelay + lfoL * depthSamples);
        const readR = this.delaysR[v].read(baseDelay + lfoR * depthSamples);
        this.delaysL[v].write(input.left[i] + readL * fb);
        this.delaysR[v].write(input.right[i] + readR * fb);
        sumL += readL;
        sumR += readR;
      }
      const inv = 1 / this.voices;
      output.left[i] = mixDryWet(input.left[i], sumL * inv, mix);
      output.right[i] = mixDryWet(input.right[i], sumR * inv, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    for (const d of this.delaysL) d.reset();
    for (const d of this.delaysR) d.reset();
    for (const l of this.lfos) l.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Flanger                                                             */
/* ------------------------------------------------------------------ */

class Flanger implements AudioProcessor {
  readonly displayName: string = 'Flanger';
  private delayL: DelayLine;
  private delayR: DelayLine;
  private lfo: Lfo;
  private lfoR: Lfo;
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.delayL = new DelayLine(0.02, sampleRate);
    this.delayR = new DelayLine(0.02, sampleRate);
    this.lfo = new Lfo(sampleRate);
    this.lfoR = new Lfo(sampleRate);
    this.lfoR.phase = 0.5;
    this.params = new ParamStore([0.3, 0.002, 0.6, 0.002, 0.5], [0.05, 0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.lfo.setSampleRate(ctx.sampleRate);
    this.lfoR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const rate = this.params.get(0);
    const depth = this.params.get(1);
    const feedback = clamp(this.params.get(2), 0, 0.95);
    const baseDelay = this.params.get(3);
    const mix = this.params.get(4);

    const base = baseDelay * this.sampleRate;
    const depthSamples = depth * this.sampleRate;

    for (let i = 0; i < input.frames; i++) {
      const modL = base + (this.lfo.process(rate) * 0.5 + 0.5) * depthSamples;
      const modR = base + (this.lfoR.process(rate) * 0.5 + 0.5) * depthSamples;
      const readL = this.delayL.read(modL);
      const readR = this.delayR.read(modR);
      this.delayL.write(input.left[i] + readL * feedback);
      this.delayR.write(input.right[i] + readR * feedback);
      output.left[i] = mixDryWet(input.left[i], readL, mix);
      output.right[i] = mixDryWet(input.right[i], readR, mix);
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
    this.lfo.reset();
    this.lfoR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Phaser                                                              */
/* ------------------------------------------------------------------ */

class Phaser implements AudioProcessor {
  readonly displayName: string = 'Phaser';
  private stagesL: AllpassFilter[] = [];
  private stagesR: AllpassFilter[] = [];
  private lfo: Lfo;
  private params: ParamStore;
  private sampleRate: number;
  private stageCount: number;

  constructor(sampleRate: number, stages = 6) {
    this.sampleRate = sampleRate;
    this.stageCount = stages;
    for (let i = 0; i < stages; i++) {
      const size = Math.round((300 + i * 90) * (sampleRate / 44100));
      this.stagesL.push(new AllpassFilter(Math.max(2, size)));
      this.stagesR.push(new AllpassFilter(Math.max(2, size)));
    }
    this.lfo = new Lfo(sampleRate);
    this.params = new ParamStore([0.5, 400, 1600, 0.5, 0.6], [0.05, 0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.lfo.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const rate = this.params.get(0);
    const minFreq = this.params.get(1);
    const maxFreq = this.params.get(2);
    const feedback = clamp(this.params.get(3), 0, 0.9);
    const mix = this.params.get(4);

    for (let i = 0; i < input.frames; i++) {
      const lfo = this.lfo.process(rate);
      const freq = minFreq + ((lfo * 0.5 + 0.5) * (maxFreq - minFreq));
      // Map frequency to allpass feedback coefficient
      const feedbackCoef = clamp((freq / this.sampleRate) * 2 - 0.5, 0, 0.9);
      for (const stage of this.stagesL) stage.setFeedback(feedbackCoef);
      for (const stage of this.stagesR) stage.setFeedback(feedbackCoef);

      let l = input.left[i];
      let r = input.right[i];
      for (const stage of this.stagesL) l = stage.process(l);
      for (const stage of this.stagesR) r = stage.process(r);

      // Positive feedback around the chain adds resonance
      l += input.left[i] * feedback * 0.3;
      r += input.right[i] * feedback * 0.3;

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
    for (const s of this.stagesL) s.reset();
    for (const s of this.stagesR) s.reset();
    this.lfo.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Tremolo                                                             */
/* ------------------------------------------------------------------ */

class Tremolo implements AudioProcessor {
  readonly displayName: string = 'Tremolo';
  private lfo: Lfo;
  private lfoR: Lfo;
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.lfo = new Lfo(sampleRate);
    this.lfoR = new Lfo(sampleRate);
    this.lfoR.phase = 0.5;
    this.params = new ParamStore([5, 0.6, 0, 0.5, 1], [0.05, 0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.lfo.setSampleRate(ctx.sampleRate);
    this.lfoR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const rate = this.params.get(0);
    const depth = this.params.get(1);
    const shapeIndex = Math.round(this.params.get(2));
    const phaseOffset = this.params.get(3);
    const mix = this.params.get(4);

    const shapes: Array<'sine' | 'triangle' | 'square' | 'saw'> = ['sine', 'triangle', 'square', 'saw'];
    this.lfo.shape = shapes[clamp(shapeIndex, 0, 3)];
    this.lfoR.shape = this.lfo.shape;

    for (let i = 0; i < input.frames; i++) {
      const lfoL = this.lfo.process(rate);
      const lfoR = this.lfoR.process(rate);
      // Convert bipolar LFO to unipolar amplitude modulation
      const modL = 1 - depth * 0.5 * (1 - lfoL);
      const modR = 1 - depth * 0.5 * (1 - lfoR * (phaseOffset > 0 ? 1 : 1));
      output.left[i] = mixDryWet(input.left[i], input.left[i] * modL, mix);
      output.right[i] = mixDryWet(input.right[i], input.right[i] * modR, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.lfo.reset();
    this.lfoR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Vibrato                                                             */
/* ------------------------------------------------------------------ */

class Vibrato implements AudioProcessor {
  readonly displayName: string = 'Vibrato';
  private delayL: DelayLine;
  private delayR: DelayLine;
  private lfo: Lfo;
  private lfoR: Lfo;
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.delayL = new DelayLine(0.02, sampleRate);
    this.delayR = new DelayLine(0.02, sampleRate);
    this.lfo = new Lfo(sampleRate);
    this.lfoR = new Lfo(sampleRate);
    this.lfoR.phase = 0.5;
    this.params = new ParamStore([5.5, 0.003, 0.3, 1], [0.05, 0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.lfo.setSampleRate(ctx.sampleRate);
    this.lfoR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const rate = this.params.get(0);
    const depth = this.params.get(1);
    const phaseOffset = this.params.get(2);
    const mix = this.params.get(3);

    const base = 0.004 * this.sampleRate;
    const depthSamples = depth * this.sampleRate;

    for (let i = 0; i < input.frames; i++) {
      const lfoL = this.lfo.process(rate);
      const lfoR = this.lfoR.process(rate * (1 + phaseOffset * 0.05));
      const readL = this.delayL.read(base + lfoL * depthSamples);
      const readR = this.delayR.read(base + lfoR * depthSamples);
      this.delayL.write(input.left[i]);
      this.delayR.write(input.right[i]);
      output.left[i] = mixDryWet(input.left[i], readL, mix);
      output.right[i] = mixDryWet(input.right[i], readR, mix);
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
    this.lfo.reset();
    this.lfoR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

export function registerModulationPlugins(): void {
  registerPlugin({
    id: 'kidz.chorus',
    name: 'Chorus',
    category: 'modulation',
    vendor: 'Kidz Audio',
    description: 'Three-voice modulated delay chorus with per-voice LFO phase offset.',
    params: [
      { name: 'rate', label: 'Rate', min: 0.05, max: 10, default: 1.2, unit: 'Hz', logarithmic: true },
      { name: 'depth', label: 'Depth', min: 0.0005, max: 0.02, default: 0.004, unit: 's' },
      { name: 'feedback', label: 'Feedback', min: 0, max: 0.9, default: 0.4 },
      { name: 'stereo', label: 'Stereo', min: 0, max: 1, default: 0 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.5 },
    ],
    presets: [
      { name: 'Lush', values: [0.8, 0.006, 0.3, 0.6, 0.5] },
      { name: 'Slow', values: [0.3, 0.008, 0.2, 0.3, 0.4] },
    ],
    cpu: 2,
    ui: { accent: '#22d3ee', meter: 'output', layout: 'knobs' },
    create: (ctx) => new Chorus(ctx.sampleRate, 'Chorus', 3),
  });

  registerPlugin({
    id: 'kidz.flanger',
    name: 'Flanger',
    category: 'modulation',
    vendor: 'Kidz Audio',
    description: 'Short modulated delay with feedback. Jet-plane sweeps and metallic comb filtering.',
    params: [
      { name: 'rate', label: 'Rate', min: 0.05, max: 10, default: 0.3, unit: 'Hz', logarithmic: true },
      { name: 'depth', label: 'Depth', min: 0.0002, max: 0.01, default: 0.002, unit: 's' },
      { name: 'feedback', label: 'Feedback', min: 0, max: 0.95, default: 0.6 },
      { name: 'delay', label: 'Base Delay', min: 0.0002, max: 0.01, default: 0.002, unit: 's' },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.5 },
    ],
    presets: [
      { name: 'Jet', values: [0.2, 0.004, 0.8, 0.001, 0.6] },
      { name: 'Tape', values: [0.8, 0.002, 0.4, 0.003, 0.4] },
    ],
    cpu: 2,
    ui: { accent: '#67e8f9', meter: 'output', layout: 'knobs' },
    create: (ctx) => new Flanger(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.phaser',
    name: 'Phaser',
    category: 'modulation',
    vendor: 'Kidz Audio',
    description: 'Six-stage allpass phaser with LFO-swept notch frequencies and feedback.',
    params: [
      { name: 'rate', label: 'Rate', min: 0.05, max: 10, default: 0.5, unit: 'Hz', logarithmic: true },
      { name: 'minFreq', label: 'Min Freq', min: 100, max: 2000, default: 400, unit: 'Hz', logarithmic: true },
      { name: 'maxFreq', label: 'Max Freq', min: 500, max: 8000, default: 1600, unit: 'Hz', logarithmic: true },
      { name: 'feedback', label: 'Feedback', min: 0, max: 0.9, default: 0.5 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.6 },
    ],
    presets: [
      { name: 'Sweep', values: [0.3, 300, 2400, 0.6, 0.7] },
      { name: 'Slow', values: [0.1, 200, 1200, 0.4, 0.5] },
    ],
    cpu: 2,
    ui: { accent: '#a5b4fc', meter: 'output', layout: 'knobs' },
    create: (ctx) => new Phaser(ctx.sampleRate, 6),
  });

  registerPlugin({
    id: 'kidz.tremolo',
    name: 'Tremolo',
    category: 'modulation',
    vendor: 'Kidz Audio',
    description: 'Amplitude modulation with four LFO shapes and stereo phase offset.',
    params: [
      { name: 'rate', label: 'Rate', min: 0.1, max: 30, default: 5, unit: 'Hz', logarithmic: true },
      { name: 'depth', label: 'Depth', min: 0, max: 1, default: 0.6 },
      { name: 'shape', label: 'Shape', min: 0, max: 3, default: 0, steps: ['Sine', 'Triangle', 'Square', 'Saw'] },
      { name: 'phase', label: 'Phase', min: 0, max: 1, default: 0.5 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Classic', values: [5, 0.6, 0, 0.5, 1] },
      { name: 'Hard Gate', values: [8, 0.9, 2, 0, 1] },
    ],
    cpu: 1,
    ui: { accent: '#fcd34d', meter: 'output', layout: 'knobs' },
    create: (ctx) => new Tremolo(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.vibrato',
    name: 'Vibrato',
    category: 'modulation',
    vendor: 'Kidz Audio',
    description: 'Pitch modulation via a swept delay line. Adds movement without chorus smear.',
    params: [
      { name: 'rate', label: 'Rate', min: 0.5, max: 20, default: 5.5, unit: 'Hz', logarithmic: true },
      { name: 'depth', label: 'Depth', min: 0.0002, max: 0.01, default: 0.003, unit: 's' },
      { name: 'phase', label: 'Phase', min: 0, max: 1, default: 0.3 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Subtle', values: [5, 0.0015, 0.2, 0.8] },
      { name: 'Wobbly', values: [8, 0.006, 0.5, 1] },
    ],
    cpu: 1,
    ui: { accent: '#fbbf24', meter: 'output', layout: 'knobs' },
    create: (ctx) => new Vibrato(ctx.sampleRate),
  });
}
