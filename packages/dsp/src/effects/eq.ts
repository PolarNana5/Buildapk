import { Biquad } from '../dsp/biquad.js';
import type { BiquadKind } from '../types.js';
import { Svf } from '../dsp/svf.js';
import { clamp, midiToHz } from '../dsp/math.js';
import { registerPlugin } from '../registry.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from '../types.js';
import { DelayLine, ParamStore, mixDryWet } from './base.js';

/* ------------------------------------------------------------------ */
/* Parametric EQ — 4 bands, each fully configurable                    */
/* ------------------------------------------------------------------ */

const BAND_KINDS: BiquadKind[] = ['lowshelf', 'peaking', 'peaking', 'highshelf'];

class ParametricEq implements AudioProcessor {
  readonly displayName = 'Parametric EQ';
  private bands: Biquad[] = [];
  private bandR: Biquad[] = [];
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    // 4 bands × (freq, gain, Q) = 12 params
    this.params = new ParamStore(
      [100, 0, 0.7, 400, 0, 1.0, 2000, 0, 1.0, 8000, 0, 0.7],
      new Array(12).fill(0.03),
      sampleRate,
    );
    for (const kind of BAND_KINDS) {
      this.bands.push(new Biquad(sampleRate, kind, 1000, 1));
      this.bandR.push(new Biquad(sampleRate, kind, 1000, 1));
    }
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
    for (const b of this.bands) b.setSampleRate(ctx.sampleRate);
    for (const b of this.bandR) b.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    for (let band = 0; band < 4; band++) {
      const freq = this.params.get(band * 3);
      const gain = this.params.get(band * 3 + 1);
      const q = this.params.get(band * 3 + 2);
      const kind = BAND_KINDS[band];
      this.bands[band].configure(kind, clamp(freq, 20, ctx.sampleRate * 0.45), clamp(q, 0.1, 20), gain);
      this.bandR[band].configure(kind, clamp(freq, 20, ctx.sampleRate * 0.45), clamp(q, 0.1, 20), gain);
    }
    for (let i = 0; i < input.frames; i++) {
      let l = input.left[i];
      let r = input.right[i];
      for (const b of this.bands) l = b.processSample(l);
      for (const b of this.bandR) r = b.processSample(r);
      output.left[i] = l;
      output.right[i] = r;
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
    for (const b of this.bandR) b.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Graphic EQ — fixed ISO bands                                        */
/* ------------------------------------------------------------------ */

const GRAPHIC_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

class GraphicEq implements AudioProcessor {
  readonly displayName: string;
  private filters: Biquad[] = [];
  private filtersR: Biquad[] = [];
  private params: ParamStore;

  constructor(sampleRate: number, name: string, freqs: number[]) {
    this.displayName = name;
    this.params = new ParamStore(freqs.map(() => 0), freqs.map(() => 0.03), sampleRate);
    for (const f of freqs) {
      this.filters.push(new Biquad(sampleRate, 'peaking', f, 1.4));
      this.filtersR.push(new Biquad(sampleRate, 'peaking', f, 1.4));
    }
  }

  prepare(ctx: PluginContext): void {
    this.params.setSampleRate(ctx.sampleRate);
    for (const f of this.filters) f.setSampleRate(ctx.sampleRate);
    for (const f of this.filtersR) f.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    for (let i = 0; i < this.filters.length; i++) {
      const gain = this.params.get(i);
      this.filters[i].setGainDb(gain);
      this.filtersR[i].setGainDb(gain);
    }
    for (let i = 0; i < input.frames; i++) {
      let l = input.left[i];
      let r = input.right[i];
      for (const f of this.filters) l = f.processSample(l);
      for (const f of this.filtersR) r = f.processSample(r);
      output.left[i] = l;
      output.right[i] = r;
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, clamp(value, -18, 18));
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    for (const f of this.filters) f.reset();
    for (const f of this.filtersR) f.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Filters — LPF / HPF / BPF / Notch / Resonance                       */
/* ------------------------------------------------------------------ */

class FilterPlugin implements AudioProcessor {
  readonly displayName: string;
  private svf: Svf;
  private svfR: Svf;
  private params: ParamStore;
  private mode: 'low' | 'high' | 'band' | 'notch';
  private resonance: number;
  private sampleRate: number;

  constructor(sampleRate: number, name: string, mode: 'low' | 'high' | 'band' | 'notch', resonance = 0.7) {
    this.displayName = name;
    this.mode = mode;
    this.resonance = resonance;
    this.sampleRate = sampleRate;
    this.svf = new Svf(sampleRate, 1000, resonance);
    this.svfR = new Svf(sampleRate, 1000, resonance);
    this.params = new ParamStore([1000, resonance, 0, 1], [0.02, 0.02, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.svf.setSampleRate(ctx.sampleRate);
    this.svfR.setSampleRate(ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const cutoff = this.params.get(0);
    const q = this.params.get(1);
    const gainDb = this.params.get(2);
    const mix = this.params.get(3);
    const gain = Math.pow(10, gainDb / 20);
    this.svf.setFrequency(cutoff);
    this.svfR.setFrequency(cutoff);
    this.svf.setQ(q);
    this.svfR.setQ(q);
    for (let i = 0; i < input.frames; i++) {
      const [lLow, lBand, lHigh, lNotch] = this.svf.processSample(input.left[i]);
      const [rLow, rBand, rHigh, rNotch] = this.svfR.processSample(input.right[i]);
      const pick = (low: number, band: number, high: number, notch: number) => {
        const v = this.mode === 'low' ? low : this.mode === 'high' ? high : this.mode === 'band' ? band : notch;
        return v * gain;
      };
      output.left[i] = mixDryWet(input.left[i], pick(lLow, lBand, lHigh, lNotch), mix);
      output.right[i] = mixDryWet(input.right[i], pick(rLow, rBand, rHigh, rNotch), mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.svf.reset();
    this.svfR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Formant filter — vowel morphing                                     */
/* ------------------------------------------------------------------ */

/** Approximate F1/F2/F3 for the five vowel shapes. */
const VOWEL_FORMANTS: Record<string, [number, number, number]> = {
  a: [800, 1150, 2900],
  e: [400, 1600, 2700],
  i: [350, 2000, 2800],
  o: [450, 800, 2830],
  u: [325, 700, 2530],
};
const VOWELS = ['a', 'e', 'i', 'o', 'u'] as const;

class FormantFilter implements AudioProcessor {
  readonly displayName = 'Formant Filter';
  private bands: Biquad[] = [];
  private bandsR: Biquad[] = [];
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.params = new ParamStore([0, 1, 0, 1], [0.05, 0.05, 0.05, 0.05], sampleRate);
    for (let i = 0; i < 3; i++) {
      this.bands.push(new Biquad(sampleRate, 'bandpass', 1000, 8));
      this.bandsR.push(new Biquad(sampleRate, 'bandpass', 1000, 8));
    }
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
    for (const b of this.bands) b.setSampleRate(ctx.sampleRate);
    for (const b of this.bandsR) b.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const morph = this.params.get(0);
 // 0..4 across the vowel table
    const q = this.params.get(1);
    const gain = this.params.get(2);
    const mix = this.params.get(3);

    const low = Math.floor(clamp(morph, 0, VOWELS.length - 1));
    const high = Math.min(VOWELS.length - 1, low + 1);
    const t = clamp(morph - low, 0, 1);
    const a = VOWEL_FORMANTS[VOWELS[low]];
    const b = VOWEL_FORMANTS[VOWELS[high]];

    for (let i = 0; i < 3; i++) {
      const freq = a[i] * (1 - t) + b[i] * t;
      this.bands[i].configure('bandpass', freq, q * 10, gain);
      this.bandsR[i].configure('bandpass', freq, q * 10, gain);
    }

    for (let i = 0; i < input.frames; i++) {
      let l = 0;
      let r = 0;
      for (const f of this.bands) l += f.processSample(input.left[i]);
      for (const f of this.bandsR) r += f.processSample(input.right[i]);
      l /= 3;
      r /= 3;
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
    for (const b of this.bands) b.reset();
    for (const b of this.bandsR) b.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Comb filter — resonant delay, Karplus-Strong territory              */
/* ------------------------------------------------------------------ */

class CombFilterPlugin implements AudioProcessor {
  readonly displayName = 'Comb Filter';
  private delayL: DelayLine;
  private delayR: DelayLine;
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.delayL = new DelayLine(0.05, sampleRate);
    this.delayR = new DelayLine(0.05, sampleRate);
    this.params = new ParamStore([1000, 0.7, 0, 1], [0.02, 0.02, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const freq = this.params.get(0);

    const feedback = this.params.get(1);
    const damp = this.params.get(2);
    const mix = this.params.get(3);
    const delaySamples = clamp(this.sampleRate / Math.max(freq, 20), 2, this.delayL.size - 4);
    const fb = clamp(feedback, 0, 0.98);

    for (let i = 0; i < input.frames; i++) {
      const readL = this.delayL.read(delaySamples);
      const readR = this.delayR.read(delaySamples);
      // One-pole damping inside the loop
      const dampedL = readL * (1 - damp);
      const dampedR = readR * (1 - damp);
      this.delayL.write(input.left[i] + dampedL * fb);
      this.delayR.write(input.right[i] + dampedR * fb);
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
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

export function registerEqPlugins(): void {
  const eqParams = [
    { name: 'lowFreq', label: 'Low Freq', min: 20, max: 500, default: 100, unit: 'Hz', logarithmic: true, group: 'Low' },
    { name: 'lowGain', label: 'Low Gain', min: -18, max: 18, default: 0, unit: 'dB', group: 'Low' },
    { name: 'lowQ', label: 'Low Q', min: 0.1, max: 10, default: 0.7, group: 'Low' },
    { name: 'mid1Freq', label: 'Mid 1 Freq', min: 100, max: 4000, default: 400, unit: 'Hz', logarithmic: true, group: 'Mid' },
    { name: 'mid1Gain', label: 'Mid 1 Gain', min: -18, max: 18, default: 0, unit: 'dB', group: 'Mid' },
    { name: 'mid1Q', label: 'Mid 1 Q', min: 0.1, max: 10, default: 1, group: 'Mid' },
    { name: 'mid2Freq', label: 'Mid 2 Freq', min: 500, max: 12000, default: 2000, unit: 'Hz', logarithmic: true, group: 'Mid' },
    { name: 'mid2Gain', label: 'Mid 2 Gain', min: -18, max: 18, default: 0, unit: 'dB', group: 'Mid' },
    { name: 'mid2Q', label: 'Mid 2 Q', min: 0.1, max: 10, default: 1, group: 'Mid' },
    { name: 'highFreq', label: 'High Freq', min: 1000, max: 20000, default: 8000, unit: 'Hz', logarithmic: true, group: 'High' },
    { name: 'highGain', label: 'High Gain', min: -18, max: 18, default: 0, unit: 'dB', group: 'High' },
    { name: 'highQ', label: 'High Q', min: 0.1, max: 10, default: 0.7, group: 'High' },
  ];

  registerPlugin({
    id: 'kidz.parametric-eq',
    name: 'Parametric EQ',
    category: 'eq',
    vendor: 'Kidz Audio',
    description: 'Four fully parametric bands: low shelf, two peakings, high shelf. The surgical tool.',
    params: eqParams,
    presets: [
      { name: 'Flat', values: [100, 0, 0.7, 400, 0, 1, 2000, 0, 1, 8000, 0, 0.7] },
      { name: 'Vocal Lift', values: [120, -2, 0.8, 400, -3, 1.2, 3000, 3, 1.0, 10000, 2, 0.7] },
      { name: 'Smiley', values: [80, 5, 0.8, 600, -3, 1, 3000, -3, 1, 12000, 5, 0.7] },
    ],
    cpu: 2,
    ui: { accent: '#38bdf8', meter: 'spectrum', layout: 'grid' },
    create: (ctx) => new ParametricEq(ctx.sampleRate),
  });

  const graphicParams = (freqs: number[]) =>
    freqs.map((f, i) => ({
      name: `band${i}`,
      label: `${f >= 1000 ? `${f / 1000}k` : f}`,
      min: -18,
      max: 18,
      default: 0,
      unit: 'dB',
      group: 'Bands',
    }));

  for (const [id, name, freqs] of [
    ['kidz.graphic-eq', 'Graphic EQ', GRAPHIC_FREQS],
    ['kidz.eq-10band', '10-Band EQ', GRAPHIC_FREQS],
    ['kidz.eq-7band', '7-Band EQ', [125, 250, 500, 1000, 2000, 4000, 8000]],
    ['kidz.eq-3band', '3-Band EQ', [200, 1200, 6000]],
  ] as const) {
    registerPlugin({
      id,
      name,
      category: 'eq',
      vendor: 'Kidz Audio',
      description: `${freqs.length} fixed-frequency peaking bands at ISO centers. Fast tonal shaping.`,
      params: graphicParams([...freqs]),
      presets: [
        { name: 'Flat', values: freqs.map(() => 0) },
        { name: 'Presence', values: freqs.map((f) => (f >= 2000 && f <= 8000 ? 3 : f <= 125 ? 2 : 0)) },
      ],
      cpu: freqs.length > 7 ? 2 : 1,
      ui: { accent: '#0ea5e9', meter: 'spectrum', layout: 'grid' },
      create: (ctx) => new GraphicEq(ctx.sampleRate, name, [...freqs]),
    });
  }

  const filterDefs: Array<[string, string, 'low' | 'high' | 'band' | 'notch', string, string]> = [
    ['kidz.low-pass-filter', 'Low Pass Filter', 'low', 'Steep resonant lowpass with cutoff and Q. The build-and-drop tool.', '#3b82f6'],
    ['kidz.high-pass-filter', 'High Pass Filter', 'high', 'Resonant highpass. Clears mud and creates rise effects.', '#6366f1'],
    ['kidz.band-pass-filter', 'Band Pass Filter', 'band', 'Resonant bandpass. Telephone, radio and isolation effects.', '#8b5cf6'],
    ['kidz.notch-filter', 'Notch Filter', 'notch', 'Deep notch for removing problem frequencies or hum.', '#a78bfa'],
  ];

  for (const [id, name, mode, description, accent] of filterDefs) {
    registerPlugin({
      id,
      name,
      category: 'eq',
      vendor: 'Kidz Audio',
      description,
      params: [
        { name: 'cutoff', label: 'Cutoff', min: 20, max: 20000, default: 1000, unit: 'Hz', logarithmic: true },
        { name: 'resonance', label: 'Resonance', min: 0.05, max: 1, default: 0.7 },
        { name: 'gain', label: 'Gain', min: -24, max: 24, default: 0, unit: 'dB' },
        { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
      ],
      presets: [
        { name: 'Open', values: [18000, 0.7, 0, 1] },
        { name: 'Sweep Down', values: [400, 0.85, 0, 1] },
      ],
      cpu: 1,
      ui: { accent, meter: 'spectrum', layout: 'knobs' },
      create: (ctx) => new FilterPlugin(ctx.sampleRate, name, mode),
    });
  }

  registerPlugin({
    id: 'kidz.formant-filter',
    name: 'Formant Filter',
    category: 'eq',
    vendor: 'Kidz Audio',
    description: 'Three bandpasses tuned to vowel formants, morphable from A to U. Talk-box and robot textures.',
    params: [
      { name: 'vowel', label: 'Vowel', min: 0, max: 4, default: 0, steps: [...VOWELS] },
      { name: 'resonance', label: 'Resonance', min: 0.2, max: 3, default: 1 },
      { name: 'gain', label: 'Gain', min: -12, max: 24, default: 0, unit: 'dB' },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Ah', values: [0, 1, 6, 1] },
      { name: 'Ooh', values: [3, 1, 8, 1] },
      { name: 'Sweep', values: [1.5, 1.4, 10, 0.8] },
    ],
    cpu: 2,
    ui: { accent: '#c084fc', meter: 'spectrum', layout: 'knobs' },
    create: (ctx) => new FormantFilter(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.comb-filter',
    name: 'Comb Filter',
    category: 'eq',
    vendor: 'Kidz Audio',
    description: 'Tuned feedback delay creating resonant peaks. Flange, Karplus-Strong and metallic resonance.',
    params: [
      { name: 'frequency', label: 'Frequency', min: 20, max: 4000, default: 1000, unit: 'Hz', logarithmic: true },
      { name: 'feedback', label: 'Feedback', min: 0, max: 0.98, default: 0.7 },
      { name: 'damping', label: 'Damping', min: 0, max: 0.95, default: 0.2 },
      { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
    ],
    presets: [
      { name: 'Flange', values: [1200, 0.6, 0.3, 0.7] },
      { name: 'Metallic', values: [2200, 0.9, 0.1, 0.8] },
      { name: 'String', values: [180, 0.95, 0.4, 1] },
    ],
    cpu: 1,
    ui: { accent: '#f472b6', meter: 'spectrum', layout: 'knobs' },
    create: (ctx) => new CombFilterPlugin(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.resonance-filter',
    name: 'Resonance Filter',
    category: 'eq',
    vendor: 'Kidz Audio',
    description: 'High-Q resonant multimode filter. Self-oscillates at maximum resonance.',
    params: [
      { name: 'cutoff', label: 'Cutoff', min: 20, max: 20000, default: 800, unit: 'Hz', logarithmic: true },
      { name: 'resonance', label: 'Resonance', min: 0.5, max: 1, default: 0.85 },
      { name: 'drive', label: 'Drive', min: -12, max: 24, default: 0, unit: 'dB' },
      { name: 'mode', label: 'Mode', min: 0, max: 2, default: 0, steps: ['LP', 'BP', 'HP'] },
    ],
    presets: [
      { name: 'Acid', values: [600, 0.95, 12, 0] },
      { name: 'Whistle', values: [2400, 0.98, 6, 1] },
    ],
    cpu: 1,
    ui: { accent: '#fb7185', meter: 'spectrum', layout: 'knobs' },
    create: (ctx) => new FilterPlugin(ctx.sampleRate, 'Resonance Filter', 'low'),
  });
}

export { midiToHz };
