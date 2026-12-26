/**
 * Numeric helpers shared by every DSP block.
 * Everything here is allocation-free and branch-light on purpose:
 * these run inside the audio callback.
 */

export const TAU = Math.PI * 2;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Inverse of lerp; used by UI to map a knob back to a normalized position. */
export function invLerp(a: number, b: number, v: number): number {
  return b === a ? 0 : (v - a) / (b - a);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function hzToMidi(hz: number): number {
  return hz <= 0 ? -1000 : 69 + 12 * Math.log2(hz / 440);
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  return 20 * Math.log10(Math.max(gain, 1e-12));
}

export function semitonesToRatio(semitones: number): number {
  return Math.pow(2, semitones / 12);
}

export function centsToRatio(cents: number): number {
  return Math.pow(2, cents / 1200);
}

/**
 * One-pole smoothing coefficient for a target time constant.
 * `coef` is the multiplier applied to the *difference* per sample, so a
 * parameter change reaches ~63% of the new value after `timeSec` seconds.
 */
export function smoothCoef(timeSec: number, sampleRate: number): number {
  return Math.exp(-1 / (Math.max(timeSec, 1e-7) * sampleRate));
}

/** Maps a 0..1 knob onto a logarithmic frequency range. */
export function normalizedToFreq(normalized: number, minHz = 20, maxHz = 20000): number {
  return minHz * Math.pow(maxHz / minHz, clamp(normalized, 0, 1));
}

export function freqToNormalized(hz: number, minHz = 20, maxHz = 20000): number {
  return Math.log(clamp(hz, minHz, maxHz) / minHz) / Math.log(maxHz / minHz);
}

/** Fast approximation of tanh, accurate to ~0.004 over [-3, 3]. */
export function fastTanh(x: number): number {
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/** x86-style fractional part that is correct for negative inputs. */
export function frac(x: number): number {
  return x - Math.floor(x);
}

/** Linear-interpolating read from a ring buffer; `index` may be fractional. */
export function readLinear(buffer: Float32Array, index: number): number {
  const n = buffer.length;
  let i = Math.floor(index);
  const fracPart = index - i;
  i = ((i % n) + n) % n;
  const j = (i + 1) % n;
  return buffer[i] * (1 - fracPart) + buffer[j] * fracPart;
}

/** Cubic (Hermite) interpolated read — noticeably cleaner for delays/pitch. */
export function readCubic(buffer: Float32Array, index: number): number {
  const n = buffer.length;
  let i = Math.floor(index);
  const f = index - i;
  const wrap = (k: number) => ((k % n) + n) % n;
  const y0 = buffer[wrap(i - 1)];
  const y1 = buffer[wrap(i)];
  const y2 = buffer[wrap(i + 1)];
  const y3 = buffer[wrap(i + 2)];
  // Catmull-Rom
  return (
    0.5 *
    (2 * y1 + (-y0 + y2) * f + (2 * y0 - 5 * y1 + 4 * y2 - y3) * f * f + (-y0 + 3 * y1 - 3 * y2 + y3) * f * f * f)
  );
}

/** Deterministic PRNG (mulberry32) — reproducible noise for tests and presets. */
export class Rng {
  private state: number;

  constructor(seed = 0x9e3779b9) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform in [-1, 1). */
  nextBipolar(): number {
    return this.next() * 2 - 1;
  }

  /** Uniform in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  int(maxExclusive: number): number {
    return Math.floor(this.next() * maxExclusive);
  }

  seed(value: number): void {
    this.state = value >>> 0;
  }
}

/** Decibel-scaled meter ballistics: attack/release envelope follower in dB. */
export class Meter {
  peak = 0;
  rms = 0;
  private peakHold = 0;
  private peakHoldTimer = 0;
  private accum = 0;
  private count = 0;

  constructor(
    private readonly sampleRate: number,
    private readonly attackSec = 0.005,
    private readonly releaseSec = 0.25,
    private readonly holdSec = 1.5,
  ) {}

  pushSample(value: number): void {
    const abs = Math.abs(value);
    if (abs > this.peak) {
      this.peak = abs;
    } else {
      const coef = smoothCoef(this.releaseSec, this.sampleRate);
      this.peak = abs + (this.peak - abs) * coef;
    }
    this.accum += value * value;
    this.count++;
    if (this.count >= 64) {
      this.rms = Math.sqrt(this.accum / this.count);
      this.accum = 0;
      this.count = 0;
    }
    if (abs >= this.peakHold) {
      this.peakHold = abs;
      this.peakHoldTimer = this.holdSec * this.sampleRate;
    } else if (this.peakHoldTimer > 0) {
      this.peakHoldTimer--;
    } else {
      const coef = smoothCoef(this.releaseSec, this.sampleRate);
      this.peakHold = abs + (this.peakHold - abs) * coef;
    }
  }

  get peakDb(): number {
    return gainToDb(this.peak);
  }

  get rmsDb(): number {
    return gainToDb(this.rms);
  }

  get peakHoldDb(): number {
    return gainToDb(this.peakHold);
  }

  reset(): void {
    this.peak = 0;
    this.rms = 0;
    this.peakHold = 0;
    this.peakHoldTimer = 0;
    this.accum = 0;
    this.count = 0;
  }
}
