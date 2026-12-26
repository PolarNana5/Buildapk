import { Biquad } from '../dsp/biquad.js';
import { clamp } from '../dsp/math.js';
import { DelayLine } from './base.js';

/**
 * Shared building blocks for the vocal, sigilkore, hardstyle and breakcore
 * plugin families. Each of these is real signal processing, not a preset.
 */

/** Ring modulator — the classic robot / Dalek voice. */
export class RingModulator {
  private phase = 0;
  constructor(private sampleRate: number) {}
  setSampleRate(sr: number): void {
    this.sampleRate = sr;
  }
  process(x: number, hz: number): number {
    const out = x * Math.sin((this.phase * Math.PI * 2) / 1);
    this.phase += hz / this.sampleRate;
    if (this.phase >= 1) this.phase -= 1;
    return out;
  }
  reset(): void {
    this.phase = 0;
  }
}

/**
 * Granular processor.
 *
 * Splits the incoming signal into overlapping grains of `sizeMs`, plays them
 * back at `speed` (which is also the pitch), randomly offsets each grain's
 * start position by `jitter`, and sums them through a Hann window.
 * Used by Granular Vocal, Granular Chaos, Texture Lab and Granular Breaks.
 */
export class GranularProcessor {
  private buffer: Float32Array;
  private writeIndex = 0;
  private readonly size: number;
  private grains: Grain[] = [];
  private spawnCounter = 0;
  private sampleRate: number;

  constructor(sampleRate: number, maxSeconds = 1.0) {
    this.sampleRate = sampleRate;
    this.size = Math.max(64, Math.ceil(maxSeconds * sampleRate));
    this.buffer = new Float32Array(this.size);
  }

  setSampleRate(sr: number): void {
    this.sampleRate = sr;
    this.buffer = new Float32Array(this.size);
    this.reset();
  }

  reset(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
    this.grains = [];
    this.spawnCounter = 0;
  }

  /**
   * @param grainSizeMs 10..200
   * @param speed 0.25..4 — playback rate, also the pitch
   * @param density 0..1 — how often grains spawn
   * @param jitter 0..1 — random read-offset spread
   * @param seed deterministic seed so a preset reproduces exactly
   */
  process(
    input: number,
    grainSizeMs: number,
    speed: number,
    density: number,
    jitter: number,
    seed = 12345,
  ): number {
    this.buffer[this.writeIndex] = input;
    this.writeIndex = (this.writeIndex + 1) % this.size;

    const grainSamples = Math.max(16, Math.round((grainSizeMs / 1000) * this.sampleRate));
    // Spawn rate: density 1 spawns a grain every quarter grain length
    const interval = Math.max(1, Math.round(grainSamples / (0.25 + density * 4)));
    this.spawnCounter--;
    if (this.spawnCounter <= 0) {
      this.spawnCounter = interval;
      const maxOffset = Math.max(0, this.size - grainSamples - 2);
      const offset = jitter * maxOffset * rand(seed + this.grains.length);
      this.grains.push(new Grain(this.writeIndex - offset, grainSamples, speed));
      // Cap the voice count; more grains than this is inaudible and costs CPU
      if (this.grains.length > 24) this.grains.shift();
    }

    let sum = 0;
    const alive: Grain[] = [];
    for (const g of this.grains) {
      const sample = g.next(this.buffer, this.size);
      if (sample !== null) {
        sum += sample;
        alive.push(g);
      }
    }
    this.grains = alive;
    return sum * 0.5;
  }
}

class Grain {
  private position: number;
  private elapsed = 0;
  constructor(
    start: number,
    private readonly length: number,
    private readonly speed: number,
  ) {
    this.position = start;
  }

  /** @returns null once the grain has finished. */
  next(buffer: Float32Array, size: number): number | null {
    if (this.elapsed >= this.length) return null;
    const t = this.elapsed / this.length;
    // Hann window keeps the grain edges click-free
    const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * t);
    let idx = this.position;
    while (idx < 0) idx += size;
    idx = idx % size;
    const i0 = Math.floor(idx);
    const fracPart = idx - i0;
    const i1 = (i0 + 1) % size;
    const value = buffer[i0] * (1 - fracPart) + buffer[i1] * fracPart;
    this.position += this.speed;
    this.elapsed++;
    return value * window;
  }
}

/** Cheap deterministic hash in [0,1) — keeps grain jitter reproducible. */
function rand(seed: number): number {
  let x = (seed * 1664525 + 1013904223) >>> 0;
  x ^= x << 13;
  x ^= x >>> 17;
  return (x >>> 0) / 4294967296;
}

/**
 * Stutter / buffer-repeat engine.
 *
 * Captures a slice of `sizeMs` and replays it at a rate set by `repeats`,
 * optionally pitch-shifted. This is what drives Stutter Machine, Beat Repeater
 * and Stutter Vocal.
 */
export class StutterEngine {
  private buffer: Float32Array;
  private writeIndex = 0;
  private playIndex = 0;
  private remaining = 0;
  private readonly capacity: number;
  private sampleRate: number;

  constructor(sampleRate: number, maxSeconds = 2.0) {
    this.sampleRate = sampleRate;
    this.capacity = Math.max(64, Math.ceil(maxSeconds * sampleRate));
    this.buffer = new Float32Array(this.capacity);
  }

  setSampleRate(sr: number): void {
    this.sampleRate = sr;
    this.reset();
  }

  reset(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
    this.playIndex = 0;
    this.remaining = 0;
  }

  /**
   * @param active when false the engine passes audio straight through
   * @param sizeMs slice length to capture and repeat
   * @param repeats how many times to replay the slice
   * @param speed playback rate (>1 = higher and faster)
   */
  process(input: number, active: boolean, sizeMs: number, repeats: number, speed: number): number {
    this.buffer[this.writeIndex] = input;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;

    if (!active) {
      this.remaining = 0;
      return input;
    }

    if (this.remaining <= 0) {
      const slice = Math.max(8, Math.min(this.capacity - 2, Math.round((sizeMs / 1000) * this.sampleRate)));
      this.playIndex = (this.writeIndex - slice + this.capacity) % this.capacity;
      this.remaining = Math.round(slice * Math.max(1, repeats));
    }

    // `speed` makes playIndex fractional, so read with linear interpolation.
    // Indexing a typed array with a float yields undefined, which is how this
    // used to produce NaN whenever the speed control was not exactly 1.
    const idx = ((this.playIndex % this.capacity) + this.capacity) % this.capacity;
    const i0 = Math.floor(idx);
    const fracPart = idx - i0;
    const i1 = (i0 + 1) % this.capacity;
    const value = this.buffer[i0] * (1 - fracPart) + this.buffer[i1] * fracPart;
    this.playIndex += Math.max(0.05, speed);
    this.remaining--;
    return value;
  }

  /** True while a slice is being replayed. */
  get isActive(): boolean {
    return this.remaining > 0;
  }
}

/**
 * Reverse processor: buffers a window and plays it backwards.
 * Used by Reverse Engine and Reverse Vocal.
 */
export class ReverseProcessor {
  private buffer: Float32Array;
  private writeIndex = 0;
  private playIndex = 0;
  private remaining = 0;
  private readonly capacity: number;
  private sampleRate: number;

  constructor(sampleRate: number, maxSeconds = 2.0) {
    this.sampleRate = sampleRate;
    this.capacity = Math.max(64, Math.ceil(maxSeconds * sampleRate));
    this.buffer = new Float32Array(this.capacity);
  }

  setSampleRate(sr: number): void {
    this.sampleRate = sr;
    this.reset();
  }

  reset(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
    this.playIndex = 0;
    this.remaining = 0;
  }

  process(input: number, active: boolean, windowMs: number): number {
    this.buffer[this.writeIndex] = input;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;

    if (!active) {
      this.remaining = 0;
      return input;
    }
    if (this.remaining <= 0) {
      const window = Math.max(8, Math.min(this.capacity - 2, Math.round((windowMs / 1000) * this.sampleRate)));
      // Start reading from the oldest sample in the window and walk backwards
      this.playIndex = (this.writeIndex - 1 + this.capacity) % this.capacity;
      this.remaining = window;
    }
    const value = this.buffer[this.playIndex % this.capacity];
    this.playIndex = (this.playIndex - 1 + this.capacity) % this.capacity;
    this.remaining--;
    return value;
  }
}

/**
 * Tape stop: ramps the playback rate of a delay line down to zero.
 * The pitch and the speed fall together, which is what makes it read as a
 * tape machine losing power rather than as a simple filter sweep.
 */
export class TapeStop {
  private delay: DelayLine;
  private rate = 1;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.delay = new DelayLine(0.5, sampleRate);
  }

  setSampleRate(sr: number): void {
    this.sampleRate = sr;
    this.delay = new DelayLine(0.5, sr);
    this.reset();
  }

  reset(): void {
    this.delay.reset();
    this.rate = 1;
  }

  /**
   * @param engage when true the rate falls toward zero
   * @param stopSeconds time to reach a full stop
   */
  process(input: number, engage: boolean, stopSeconds: number): number {
    if (engage) {
      this.rate = Math.max(0, this.rate - 1 / (stopSeconds * this.sampleRate));
    } else {
      this.rate = Math.min(1, this.rate + 1 / (0.05 * this.sampleRate));
    }
    const read = this.delay.read(2 + (1 - this.rate) * 2000);
    this.delay.write(input);
    return read * clamp(this.rate * 1.5, 0, 1);
  }
}

/**
 * Harmonic exciter: highpass the signal, rectify/shape it to generate
 * harmonics, then mix that back with the dry signal. Adds air and presence
 * without raising the level of the original band.
 */
export class Exciter {
  private hp: Biquad;
  private hpR: Biquad;

  constructor(sampleRate: number) {
    this.hp = new Biquad(sampleRate, 'highpass', 3000, 0.707);
    this.hpR = new Biquad(sampleRate, 'highpass', 3000, 0.707);
  }

  setSampleRate(sr: number): void {
    this.hp.setSampleRate(sr);
    this.hpR.setSampleRate(sr);
  }

  reset(): void {
    this.hp.reset();
    this.hpR.reset();
  }

  process(x: number, amount: number, side: 'L' | 'R' = 'L'): number {
    const filter = side === 'L' ? this.hp : this.hpR;
    const high = filter.processSample(x);
    // Full-wave rectification folds the highs down an octave, which is what
    // gives an exciter its "air" rather than just brightness
    const harmonics = Math.abs(high) * 2 - 0.5;
    return x + harmonics * amount;
  }
}
