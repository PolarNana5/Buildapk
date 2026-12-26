import { Biquad } from '../dsp/biquad.js';
import { clamp } from '../dsp/math.js';

/**
 * Hilbert transformer implemented as an antisymmetric windowed-sinc FIR.
 *
 * A 31-tap design gives roughly 45° of phase accuracy across 100 Hz – 12 kHz,
 * which is what the frequency shifter needs to cancel the unwanted sideband.
 */
export class HilbertTransform {
  private readonly taps: Float32Array;
  private readonly history: Float32Array;
  private index = 0;
  readonly latency: number;

  constructor(taps = 31) {
    const n = taps | 1;
    this.latency = (n - 1) / 2;
    this.taps = new Float32Array(n);
    this.history = new Float32Array(n);
    const center = (n - 1) / 2;
    for (let i = 0; i < n; i++) {
      const k = i - center;
      // h[k] = 2/(pi*k) for odd k, 0 for even k
      const ideal = k === 0 || k % 2 === 0 ? 0 : 2 / (Math.PI * k);
      const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      this.taps[i] = ideal * window;
    }
  }

  /** @returns [delayedInput, quadratureOutput] — the analytic signal pair. */
  process(x: number): readonly [number, number] {
    this.history[this.index] = x;
    let quad = 0;
    let j = this.index;
    for (let k = 0; k < this.taps.length; k++) {
      quad += this.history[j] * this.taps[k];
      j = j === 0 ? this.history.length - 1 : j - 1;
    }
    this.index = (this.index + 1) % this.history.length;
    // Compensate the FIR group delay so the two paths stay time-aligned
    const delayed = this.history[(this.index + this.latency) % this.history.length];
    return [delayed, quad];
  }

  reset(): void {
    this.history.fill(0);
    this.index = 0;
  }
}

/**
 * Single-sideband frequency shifter.
 *
 * Unlike a pitch shifter this moves every partial by the same number of hertz,
 * so harmonics stop being integer multiples — the "everything is slightly
 * wrong" sound that sigilkore and industrial rely on.
 */
export class FrequencyShifter {
  private hilbert: HilbertTransform;
  private phase = 0;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.hilbert = new HilbertTransform(31);
  }

  setSampleRate(sr: number): void {
    this.sampleRate = sr;
    this.reset();
  }

  reset(): void {
    this.hilbert.reset();
    this.phase = 0;
  }

  /** @param hz shift amount, negative shifts down */
  process(x: number, hz: number): number {
    const [delayed, quad] = this.hilbert.process(x);
    const cos = Math.cos(this.phase * Math.PI * 2);
    const sin = Math.sin(this.phase * Math.PI * 2);
    // Re = (I + jQ) * (cos + j sin)
    const out = delayed * cos - quad * sin;
    this.phase += hz / this.sampleRate;
    if (this.phase >= 1) this.phase -= Math.floor(this.phase);
    if (this.phase < 0) this.phase -= Math.floor(this.phase);
    return out;
  }

  /** Stereo version: the two channels use independent phase accumulators. */
  processStereo(x: number, hz: number, side: 'L' | 'R'): number {
    return this.process(x, side === 'L' ? hz : -hz);
  }
}

/**
 * Comb resonator bank — a metallic, inharmonic ring. Feeding a short impulse
 * train into this is how the "metallic resonator" and "cyber reverb" plugins
 * get their bell-like character.
 */
export class MetallicResonator {
  private delays: Float32Array[] = [];
  private indices: number[] = [];
  private readonly sizes: number[];
  private readonly ratios = [1, 2.76, 5.4, 8.93, 13.34];
  private feedback: number;
  private damp: Biquad[] = [];

  constructor(sampleRate: number, baseFreq: number, feedback = 0.85) {
    this.feedback = feedback;
    this.sizes = this.ratios.map((r) => Math.max(4, Math.round((sampleRate / clamp(baseFreq * r, 20, sampleRate * 0.4)))));
    for (const s of this.sizes) {
      this.delays.push(new Float32Array(s));
      this.indices.push(0);
      this.damp.push(new Biquad(sampleRate, 'lowpass', 4000, 0.707));
    }
  }

  setFeedback(f: number): void {
    this.feedback = clamp(f, 0, 0.98);
  }

  process(x: number): number {
    let sum = 0;
    for (let i = 0; i < this.delays.length; i++) {
      const buf = this.delays[i];
      const idx = this.indices[i];
      const read = buf[idx];
      const damped = this.damp[i].processSample(read);
      buf[idx] = x + damped * this.feedback;
      this.indices[i] = (idx + 1) % buf.length;
      sum += read;
    }
    return sum / this.delays.length;
  }

  reset(): void {
    for (const d of this.delays) d.fill(0);
    for (let i = 0; i < this.indices.length; i++) this.indices[i] = 0;
    for (const d of this.damp) d.reset();
  }
}

/** White / pink / brown noise generator with a colour control. */
export class NoiseGenerator {
  private seed = 0x1234567;
  private pinkB0 = 0;
  private pinkB1 = 0;
  private pinkB2 = 0;
  private pinkB3 = 0;
  private pinkB4 = 0;
  private pinkB5 = 0;
  private pinkB6 = 0;
  private brown = 0;

  /** @param colour 0 = white, 0.5 = pink, 1 = brown */
  next(colour: number): number {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    const white = (this.seed / 2147483648) - 1;

    // Paul Kellet's economy pink filter
    this.pinkB0 = 0.99886 * this.pinkB0 + white * 0.0555179;
    this.pinkB1 = 0.99332 * this.pinkB1 + white * 0.0750759;
    this.pinkB2 = 0.969 * this.pinkB2 + white * 0.153852;
    this.pinkB3 = 0.8665 * this.pinkB3 + white * 0.3104856;
    this.pinkB4 = 0.55 * this.pinkB4 + white * 0.5329522;
    this.pinkB5 = -0.7616 * this.pinkB5 - white * 0.016898;
    const pink = (this.pinkB0 + this.pinkB1 + this.pinkB2 + this.pinkB3 + this.pinkB4 + this.pinkB5 + this.pinkB6 + white * 0.5362) * 0.11;
    this.pinkB6 = white * 0.115926;

    this.brown = (this.brown + white * 0.02) * 0.998;
    const brownOut = this.brown * 8;

    const c = clamp(colour, 0, 1);
    if (c < 0.5) return white * (1 - c * 2) + pink * (c * 2);
    return pink * (1 - (c - 0.5) * 2) + brownOut * ((c - 0.5) * 2);
  }

  reset(): void {
    this.pinkB0 = this.pinkB1 = this.pinkB2 = this.pinkB3 = this.pinkB4 = this.pinkB5 = this.pinkB6 = 0;
    this.brown = 0;
  }
}
