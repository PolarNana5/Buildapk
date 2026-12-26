import { Biquad } from '../dsp/biquad.js';
import { dbToGain, clamp, gainToDb } from '../dsp/math.js';
import { registerPlugin } from '../registry.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from '../types.js';
import { DelayLine, Oversampler2x, ParamStore, mixDryWet } from './base.js';

/** Base class for every waveshaping plugin. Handles oversampling, tone and mix. */
abstract class ShaperBase implements AudioProcessor {
  readonly displayName: string;
  protected params: ParamStore;
  protected readonly oversamplerL: Oversampler2x;
  protected readonly oversamplerR: Oversampler2x;
  // One filter per channel: a stereo chain must never share filter state,
  // otherwise the right channel corrupts the left channel's history.
  protected readonly hpL: Biquad;
  protected readonly hpR: Biquad;
  protected readonly toneL: Biquad;
  protected readonly toneR: Biquad;
  protected upL: Float32Array;
  protected upR: Float32Array;
  protected downL: Float32Array;
  protected downR: Float32Array;
  private sampleRate: number;
  /** Group delay of the oversampler pair, in samples at the base rate. */
  private readonly latencySamples: number;
  /** Keeps the dry path time-aligned with the oversampled wet path. */
  private dryDelayL: DelayLine;
  private dryDelayR: DelayLine;

  constructor(
    name: string,
    protected defaults: number[],
    protected smoothing: number[],
    sampleRate: number,
    protected readonly paramCount: number,
  ) {
    this.displayName = name;
    this.sampleRate = sampleRate;
    this.params = new ParamStore(defaults, smoothing, sampleRate);
    this.oversamplerL = new Oversampler2x(31);
    this.oversamplerR = new Oversampler2x(31);
    this.hpL = new Biquad(sampleRate, 'highpass', 20, 0.707);
    this.hpR = new Biquad(sampleRate, 'highpass', 20, 0.707);
    this.toneL = new Biquad(sampleRate, 'lowpass', 8000, 0.707);
    this.toneR = new Biquad(sampleRate, 'lowpass', 8000, 0.707);
    // Two 31-tap halfbands at 2x → 15 samples of group delay at 1x
    this.latencySamples = 15;
    this.dryDelayL = new DelayLine((this.latencySamples + 8) / sampleRate, sampleRate);
    this.dryDelayR = new DelayLine((this.latencySamples + 8) / sampleRate, sampleRate);
    this.upL = new Float32Array(256 * 2);
    this.upR = new Float32Array(256 * 2);
    this.downL = new Float32Array(256 * 2);
    this.downR = new Float32Array(256 * 2);
  }

  abstract shape(x: number, drive: number, params: ParamStore): number;

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
    this.hpL.setSampleRate(ctx.sampleRate);
    this.hpR.setSampleRate(ctx.sampleRate);
    this.toneL.setSampleRate(ctx.sampleRate);
    this.toneR.setSampleRate(ctx.sampleRate);
    this.dryDelayL = new DelayLine((this.latencySamples + 8) / ctx.sampleRate, ctx.sampleRate);
    this.dryDelayR = new DelayLine((this.latencySamples + 8) / ctx.sampleRate, ctx.sampleRate);
    this.ensureCapacity(ctx.maxBlockSize);
  }

  /**
   * The oversampled buffers must hold 2× the block size. A host is allowed to
   * hand us a larger block than it advertised, so we grow on demand instead of
   * silently truncating (which would read as silence).
   */
  private ensureCapacity(frames: number): void {
    const size = frames * 2;
    if (this.upL.length >= size) return;
    this.upL = new Float32Array(size);
    this.upR = new Float32Array(size);
    this.downL = new Float32Array(size);
    this.downR = new Float32Array(size);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    const frames = input.frames;
    this.ensureCapacity(frames);
    this.params.stepBlock(input.frames);
    const driveDb = this.params.get(0);
    const drive = dbToGain(driveDb);
    const toneHz = this.params.get(1);
    const mix = this.params.get(2);
    const outputDb = this.params.get(3);
    const outputGain = dbToGain(outputDb);

    const toneHzClamped = clamp(toneHz, 200, this.sampleRate * 0.45);
    this.toneL.setFrequency(toneHzClamped);
    this.toneR.setFrequency(toneHzClamped);
    this.hpL.setFrequency(20);
    this.hpR.setFrequency(20);

    // Upsample → shape → downsample, per channel
    const upLen = this.oversamplerL.upsample(input.left.subarray(0, frames), frames, this.upL);
    for (let i = 0; i < upLen; i++) {
      this.upL[i] = this.shape(this.upL[i] * drive, drive, this.params);
    }
    this.oversamplerL.downsample(this.upL, frames, this.downL);

    const upLenR = this.oversamplerR.upsample(input.right.subarray(0, frames), frames, this.upR);
    for (let i = 0; i < upLenR; i++) {
      this.upR[i] = this.shape(this.upR[i] * drive, drive, this.params);
    }
    this.oversamplerR.downsample(this.upR, frames, this.downR);

    for (let i = 0; i < frames; i++) {
      let wetL = this.toneL.processSample(this.hpL.processSample(this.downL[i]));
      let wetR = this.toneR.processSample(this.hpR.processSample(this.downR[i]));
      wetL *= outputGain;
      wetR *= outputGain;
      // Delay the dry path by the same amount the oversampler delayed the wet
      // path, otherwise the two are out of phase and comb-filter each other.
      const dryL = this.dryDelayL.process(input.left[i], this.latencySamples);
      const dryR = this.dryDelayR.process(input.right[i], this.latencySamples);
      output.left[i] = mixDryWet(dryL, wetL, mix);
      output.right[i] = mixDryWet(dryR, wetR, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }

  getParam(index: number): number {
    return this.params.get(index);
  }

  reset(): void {
    this.oversamplerL.reset();
    this.oversamplerR.reset();
    this.hpL.reset();
    this.hpR.reset();
    this.toneL.reset();
    this.toneR.reset();
    this.dryDelayL.reset();
    this.dryDelayR.reset();
    this.params.reset();
  }

  /** Samples this processor delays the signal by; the host compensates for it. */
  get latency(): number {
    return this.latencySamples;
  }

  dispose(): void {
    /* no external resources */
  }
}

/* ------------------------------------------------------------------ */
/* Individual shapers                                                  */
/* ------------------------------------------------------------------ */

class AnalogDistortion extends ShaperBase {
  shape(x: number): number {
    // Asymmetric tanh: even harmonics, the "warm" analog character
    return Math.tanh(x) + 0.08 * Math.tanh(x * 2.3) * Math.sign(x);
  }
}

class DigitalDistortion extends ShaperBase {
  shape(x: number): number {
    // Hard quantization to 6 bits plus clipping — cold and aliased on purpose
    const steps = 64;
    const quantized = Math.round(x * steps) / steps;
    return clamp(quantized, -1, 1);
  }
}

class SoftClipper extends ShaperBase {
  shape(x: number): number {
    // Cubic soft clip, unity at 0, saturating smoothly
    const clipped = clamp(x, -1, 1);
    return clipped - (clipped * clipped * clipped) / 3;
  }
}

class HardClipper extends ShaperBase {
  private threshold = 0.7;
  override setParam(index: number, value: number): void {
    if (index === 4) this.threshold = value;
    super.setParam(index, value);
  }
  shape(x: number): number {
    return clamp(x, -this.threshold, this.threshold);
  }
}

class Overdrive extends ShaperBase {
  shape(x: number): number {
    // Diode-pair style: asymmetric soft clipping with a bit of sag
    const positive = x >= 0 ? x / (1 + x) : x * 1.2;
    return Math.tanh(positive * 1.4);
  }
}

class Fuzz extends ShaperBase {
  shape(x: number): number {
    // Aggressive square-law fuzz
    const a = Math.tanh(x * 3);
    return Math.sign(a) * Math.pow(Math.abs(a), 0.45);
  }
}

class TubeSaturation extends ShaperBase {
  shape(x: number): number {
    // Even-harmonic dominant, gentle at low level
    const biased = x + 0.12;
    return Math.tanh(biased * 1.1) - 0.12;
  }
}

class Waveshaper extends ShaperBase {
  private curve = 0.5;
  override setParam(index: number, value: number): void {
    if (index === 4) this.curve = value;
    super.setParam(index, value);
  }
  shape(x: number): number {
    // Morph between linear, tanh and a folded curve
    const a = Math.tanh(x * (1 + this.curve * 4));
    const b = x - (x * x * x) / 3;
    const c = Math.sin(x * Math.PI * 0.5);
    return a * (1 - this.curve) + (b * 0.5 + c * 0.5) * this.curve;
  }
}

class Bitcrusher extends ShaperBase {
  private bits = 8;
  private hold = 0;
  private lastValue = 0;
  override setParam(index: number, value: number): void {
    if (index === 4) this.bits = Math.round(value);
    super.setParam(index, value);
  }
  shape(x: number): number {
    const levels = Math.pow(2, this.bits);
    return Math.round(x * levels) / levels;
  }
  override reset(): void {
    super.reset();
    this.hold = 0;
    this.lastValue = 0;
  }
  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    // Bitcrusher adds sample-rate reduction on top of the shaper
    super.process(input, output, ctx);
    const rate = this.params.get(5); // 0..1 → hold factor
    if (rate <= 0.001) return;
    const holdSamples = Math.max(1, Math.round(rate * 32));
    for (let i = 0; i < output.frames; i++) {
      if (this.hold <= 0) {
        this.lastValue = output.left[i];
        this.hold = holdSamples;
      }
      this.hold--;
      output.left[i] = this.lastValue;
    }
  }
}

class Decimator extends ShaperBase {
  private holdL = 0;
  private holdR = 0;
  private lastL = 0;
  private lastR = 0;
  shape(x: number): number {
    return x;
  }
  override process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    super.process(input, output, ctx);
    const amount = this.params.get(4);
    const holdSamples = Math.max(1, Math.round(amount * 64));
    for (let i = 0; i < output.frames; i++) {
      if (this.holdL <= 0) {
        this.lastL = output.left[i];
        this.lastR = output.right[i];
        this.holdL = holdSamples;
      }
      this.holdL--;
      output.left[i] = this.lastL;
      output.right[i] = this.lastR;
    }
  }
  override reset(): void {
    super.reset();
    this.holdL = 0;
    this.holdR = 0;
  }
}

class FoldbackDistortion extends ShaperBase {
  private threshold = 0.5;
  override setParam(index: number, value: number): void {
    if (index === 4) this.threshold = value;
    super.setParam(index, value);
  }
  shape(x: number): number {
    let y = x;
    // Reflect the signal back into range instead of clipping it flat
    for (let i = 0; i < 4; i++) {
      if (y > this.threshold) y = 2 * this.threshold - y;
      else if (y < -this.threshold) y = -2 * this.threshold - y;
      else break;
    }
    return y;
  }
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

const commonParams = [
  { name: 'drive', label: 'Drive', min: -24, max: 48, default: 12, unit: 'dB', group: 'Shape' },
  { name: 'tone', label: 'Tone', min: 200, max: 18000, default: 8000, unit: 'Hz', logarithmic: true, group: 'Shape' },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 1, group: 'Output' },
  { name: 'output', label: 'Output', min: -24, max: 12, default: 0, unit: 'dB', group: 'Output' },
];

function make(
  id: string,
  name: string,
  description: string,
  ctor: new (sampleRate: number) => ShaperBase,
  extraParams: PluginDefinition['params'] = [],
  presets: PluginDefinition['presets'] = [],
  accent = '#8b5cf6',
): PluginDefinition {
  return registerPlugin({
    id,
    name,
    category: 'distortion',
    vendor: 'Kidz Audio',
    description,
    params: [...commonParams, ...extraParams],
    presets,
    cpu: 2,
    ui: { accent, meter: 'output', layout: 'knobs' },
    create: (ctx) => new ctor(ctx.sampleRate),
  });
}

const smoothing = [0.02, 0.05, 0.05, 0.05, 0.02, 0.02];

export function registerDistortionPlugins(): void {
  make(
    'kidz.analog-distortion',
    'Analog Distortion',
    'Asymmetric tanh waveshaper with even harmonics. The go-to warmth for drums and bass.',
    class extends AnalogDistortion {
      constructor(sr: number) {
        super('Analog Distortion', [12, 8000, 1, 0], smoothing, sr, 4);
      }
    },
    [],
    [
      { name: 'Warm', values: [6, 9000, 1, 0] },
      { name: 'Crushed', values: [30, 5000, 1, -3] },
    ],
  );

  make(
    'kidz.digital-distortion',
    'Digital Distortion',
    'Hard 6-bit quantization plus clipping. Cold, aliased, deliberately lo-fi.',
    class extends DigitalDistortion {
      constructor(sr: number) {
        super('Digital Distortion', [18, 12000, 1, 0], smoothing, sr, 4);
      }
    },
    [],
    [{ name: 'Bitcrushed', values: [24, 14000, 1, -2] }],
    '#ef4444',
  );

  make(
    'kidz.soft-clipper',
    'Soft Clipper',
    'Cubic soft clipping. Transparent peak control before it gets ugly.',
    class extends SoftClipper {
      constructor(sr: number) {
        super('Soft Clipper', [6, 14000, 1, 0], smoothing, sr, 4);
      }
    },
    [],
    [{ name: 'Safety', values: [3, 16000, 1, 0] }],
    '#22d3ee',
  );

  make(
    'kidz.hard-clipper',
    'Hard Clipper',
    'Brickwall hard clipping with an adjustable threshold. Zero overshoot.',
    class extends HardClipper {
      constructor(sr: number) {
        super('Hard Clipper', [12, 16000, 1, 0, 0.7], smoothing, sr, 5);
      }
    },
    [{ name: 'threshold', label: 'Threshold', min: 0.05, max: 1, default: 0.7, group: 'Shape' }],
    [{ name: 'Brickwall', values: [20, 18000, 1, 0, 0.5] }],
    '#f97316',
  );

  make(
    'kidz.overdrive',
    'Overdrive',
    'Diode-pair style asymmetric clipping with input sag. Guitar-pedal character.',
    class extends Overdrive {
      constructor(sr: number) {
        super('Overdrive', [10, 7000, 1, 0], smoothing, sr, 4);
      }
    },
    [],
    [
      { name: 'Tube Screamer', values: [16, 5000, 1, -2] },
      { name: 'Edge', values: [8, 9000, 0.7, 0] },
    ],
    '#eab308',
  );

  make(
    'kidz.fuzz',
    'Fuzz',
    'Square-law fuzz with gamma compression. Splits the speaker cone.',
    class extends Fuzz {
      constructor(sr: number) {
        super('Fuzz', [20, 6000, 1, -4], smoothing, sr, 4);
      }
    },
    [],
    [{ name: 'Spaced', values: [26, 4000, 0.8, -6] }],
    '#a855f7',
  );

  make(
    'kidz.tube-saturation',
    'Tube Saturation',
    'Even-harmonic dominant saturation with input bias. Adds density without grit.',
    class extends TubeSaturation {
      constructor(sr: number) {
        super('Tube Saturation', [4, 12000, 1, 0], smoothing, sr, 4);
      }
    },
    [],
    [
      { name: 'Subtle', values: [2, 14000, 1, 0] },
      { name: 'Hot', values: [10, 10000, 1, -1] },
    ],
    '#fbbf24',
  );

  make(
    'kidz.waveshaper',
    'Waveshaper',
    'Morphable transfer curve between linear, cubic and sinusoidal shaping.',
    class extends Waveshaper {
      constructor(sr: number) {
        super('Waveshaper', [10, 10000, 1, 0, 0.5], smoothing, sr, 5);
      }
    },
    [{ name: 'curve', label: 'Curve', min: 0, max: 1, default: 0.5, group: 'Shape' }],
    [{ name: 'Sine Fold', values: [14, 9000, 1, 0, 0.9] }],
    '#14b8a6',
  );

  make(
    'kidz.bitcrusher',
    'Bitcrusher',
    'Bit-depth reduction plus sample-and-hold decimation. The sigilkore staple.',
    class extends Bitcrusher {
      constructor(sr: number) {
        super('Bitcrusher', [12, 12000, 1, 0, 8, 0], smoothing, sr, 6);
      }
    },
    [
      { name: 'bits', label: 'Bits', min: 1, max: 16, default: 8, steps: undefined, group: 'Shape' },
      { name: 'decimate', label: 'Decimate', min: 0, max: 1, default: 0, group: 'Shape' },
    ],
    [
      { name: '8-bit', values: [12, 12000, 1, 0, 8, 0] },
      { name: 'Destroyed', values: [18, 9000, 1, -2, 3, 0.4] },
    ],
    '#22c55e',
  );

  make(
    'kidz.decimator',
    'Decimator',
    'Sample-rate reduction without bit crushing. Gritty, ring-modulated texture.',
    class extends Decimator {
      constructor(sr: number) {
        super('Decimator', [0, 18000, 1, 0, 0.2, 0], smoothing, sr, 6);
      }
    },
    [{ name: 'decimate', label: 'Decimate', min: 0, max: 1, default: 0.2, group: 'Shape' }],
    [{ name: 'Lo-Fi', values: [0, 14000, 1, 0, 0.35] }],
    '#84cc16',
  );

  make(
    'kidz.foldback-distortion',
    'Foldback Distortion',
    'Reflects the waveform back into range instead of clipping it flat. Metallic and aggressive.',
    class extends FoldbackDistortion {
      constructor(sr: number) {
        super('Foldback Distortion', [16, 10000, 1, -2, 0.5], smoothing, sr, 5);
      }
    },
    [{ name: 'threshold', label: 'Fold At', min: 0.02, max: 1, default: 0.5, group: 'Shape' }],
    [{ name: 'Metal', values: [24, 8000, 1, -4, 0.2] }],
    '#ec4899',
  );
}

export { gainToDb };
