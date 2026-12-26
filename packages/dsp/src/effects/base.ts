import { clamp, smoothCoef } from '../dsp/math.js';
import type { AudioBlock } from '../types.js';

/**
 * Parameter container with per-sample smoothing.
 *
 * Every plugin parameter goes through here so that moving a knob during
 * playback never produces a zipper noise. Values are read with `current`
 * (already smoothed) inside the audio loop.
 */
export class ParamStore {
  readonly targets: Float32Array;
  readonly current: Float32Array;
  private readonly coefs: Float32Array;
  private readonly smoothing: Float32Array;

  constructor(
    defaults: number[],
    /** smoothing time constant per parameter, in seconds */
    smoothingTimes: number[] = defaults.map(() => 0.02),
    private sampleRate = 44100,
  ) {
    this.targets = Float32Array.from(defaults);
    this.current = Float32Array.from(defaults);
    this.coefs = new Float32Array(defaults.length);
    this.smoothing = Float32Array.from(smoothingTimes);
    this.recomputeCoefs();
  }

  private recomputeCoefs(): void {
    for (let i = 0; i < this.targets.length; i++) {
      this.coefs[i] = smoothCoef(this.smoothing[i], this.sampleRate);
    }
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
    this.recomputeCoefs();
  }

  set(index: number, value: number): void {
    if (index >= 0 && index < this.targets.length) this.targets[index] = value;
  }

  get(index: number): number {
    return this.targets[index];
  }

  /** Advance one sample; returns the smoothed value. Use inside the sample loop. */
  step(index: number): number {
    const coef = this.coefs[index];
    const next = this.targets[index];
    const value = this.current[index] + (next - this.current[index]) * (1 - coef);
    this.current[index] = value;
    return value;
  }

  /**
   * Advances every parameter by `frames` samples in one shot.
   *
   * Plugins that read their parameters once per block must call this instead of
   * `step()`, otherwise the smoothing time constant is interpreted per block
   * rather than per sample and knobs appear to take seconds to respond.
   * The closed form is exact: current = target + (current - target) * coef^n.
   */
  stepBlock(frames: number): void {
    if (frames <= 0) return;
    for (let i = 0; i < this.targets.length; i++) {
      const decay = Math.pow(this.coefs[i], frames);
      this.current[i] = this.targets[i] + (this.current[i] - this.targets[i]) * decay;
    }
  }

  /** Advance the whole block once and return how far the first param moved. */
  stepAll(): void {
    for (let i = 0; i < this.targets.length; i++) {
      const coef = this.coefs[i];
      this.current[i] += (this.targets[i] - this.current[i]) * (1 - coef);
    }
  }

  reset(): void {
    this.current.set(this.targets);
  }
}

/** Equal-power dry/wet crossfade. */
export function mixDryWet(dry: number, wet: number, amount: number): number {
  const a = clamp(amount, 0, 1);
  const wetGain = Math.sin((a * Math.PI) / 2);
  const dryGain = Math.cos((a * Math.PI) / 2);
  return dry * dryGain + wet * wetGain;
}

/**
 * Circular delay line with cubic interpolation and a damped feedback path.
 * Used by every delay, chorus, flanger and reverb in the engine.
 */
export class DelayLine {
  private buffer: Float32Array;
  private writeIndex = 0;
  private readonly length: number;

  constructor(maxSeconds: number, sampleRate: number) {
    this.length = Math.max(4, Math.ceil(maxSeconds * sampleRate));
    this.buffer = new Float32Array(this.length);
  }

  get size(): number {
    return this.length;
  }

  reset(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
  }

  write(value: number): void {
    this.buffer[this.writeIndex] = value;
    this.writeIndex = (this.writeIndex + 1) % this.length;
  }

  /** Read `delaySamples` behind the write head, with cubic interpolation. */
  read(delaySamples: number): number {
    const d = clamp(delaySamples, 1, this.length - 4);
    let index = this.writeIndex - d;
    while (index < 0) index += this.length;
    const i0 = Math.floor(index);
    const fracPart = index - i0;
    const i1 = (i0 + 1) % this.length;
    const im1 = (i0 - 1 + this.length) % this.length;
    const i2 = (i0 + 2) % this.length;
    const y0 = this.buffer[im1];
    const y1 = this.buffer[i0];
    const y2 = this.buffer[i1];
    const y3 = this.buffer[i2];
    return (
      0.5 *
      (2 * y1 +
        (-y0 + y2) * fracPart +
        (2 * y0 - 5 * y1 + 4 * y2 - y3) * fracPart * fracPart +
        (-y0 + 3 * y1 - 3 * y2 + y3) * fracPart * fracPart * fracPart)
    );
  }

  /** Write + read in one call — the common case. */
  process(input: number, delaySamples: number): number {
    this.write(input);
    return this.read(delaySamples);
  }
}

/** Damped comb filter — the backbone of the reverb. */
export class CombFilter {
  private buffer: Float32Array;
  private index = 0;
  private store = 0;
  private readonly size: number;
  private feedback = 0.5;
  private damp = 0.2;

  constructor(size: number) {
    this.size = Math.max(1, size);
    this.buffer = new Float32Array(this.size);
  }

  setFeedback(value: number): void {
    this.feedback = clamp(value, 0, 0.98);
  }

  setDamp(value: number): void {
    this.damp = clamp(value, 0, 0.95);
  }

  getFeedback(): number {
    return this.feedback;
  }

  process(input: number): number {
    const output = this.buffer[this.index];
    // One-pole lowpass inside the feedback loop: air absorption.
    this.store = output * (1 - this.damp) + this.store * this.damp;
    this.buffer[this.index] = input + this.store * this.feedback;
    this.index = (this.index + 1) % this.size;
    return output;
  }

  reset(): void {
    this.buffer.fill(0);
    this.index = 0;
    this.store = 0;
  }
}

/** Schroeder allpass — diffuses the reverb tail without colouring it. */
export class AllpassFilter {
  private buffer: Float32Array;
  private index = 0;
  private readonly size: number;
  private feedback = 0.5;

  constructor(size: number) {
    this.size = Math.max(1, size);
    this.buffer = new Float32Array(this.size);
  }

  setFeedback(value: number): void {
    this.feedback = clamp(value, 0, 0.95);
  }

  process(input: number): number {
    const bufferOutput = this.buffer[this.index];
    const output = -input + bufferOutput;
    this.buffer[this.index] = input + bufferOutput * this.feedback;
    this.index = (this.index + 1) % this.size;
    return output;
  }

  reset(): void {
    this.buffer.fill(0);
    this.index = 0;
  }
}

/**
 * Freeverb-style stereo reverb: 8 damped combs + 4 allpasses per channel,
 * with predelay and a stereo spread control.
 *
 * This is the same topology used by the original Freeverb (and by most
 * hardware reverb units), which is why it sounds smooth rather than metallic.
 */
export class Freeverb {
  private readonly combsL: CombFilter[] = [];
  private readonly combsR: CombFilter[] = [];
  private readonly allpassesL: AllpassFilter[] = [];
  private readonly allpassesR: AllpassFilter[] = [];
  private readonly predelayL: DelayLine;
  private readonly predelayR: DelayLine;
  private sampleRate: number;

  private roomSize = 0.84;
  private damping = 0.2;
  private width = 1;
  private wet = 1;
  private dry = 0;
  private predelaySamples = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    const stereoSpread = 23;
    const scale = sampleRate / 44100;
    const combTunings = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
    const allpassTunings = [556, 441, 341, 225];

    for (const t of combTunings) {
      this.combsL.push(new CombFilter(Math.floor(t * scale)));
      this.combsR.push(new CombFilter(Math.floor((t + stereoSpread) * scale)));
    }
    for (const t of allpassTunings) {
      this.allpassesL.push(new AllpassFilter(Math.floor(t * scale)));
      this.allpassesR.push(new AllpassFilter(Math.floor((t + stereoSpread) * scale)));
    }
    this.predelayL = new DelayLine(0.25, sampleRate);
    this.predelayR = new DelayLine(0.25, sampleRate);
    this.apply();
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
    this.reset();
  }

  /** @param roomSize 0..1 */
  setRoomSize(roomSize: number): void {
    this.roomSize = clamp(roomSize, 0, 1);
    this.apply();
  }

  /** @param damping 0..1 — higher is darker */
  setDamping(damping: number): void {
    this.damping = clamp(damping, 0, 1);
    this.apply();
  }

  /** @param width 0..1 — 0 is mono, 1 is full stereo */
  setWidth(width: number): void {
    this.width = clamp(width, 0, 1);
  }

  setWet(wet: number): void {
    this.wet = clamp(wet, 0, 1);
  }

  setDry(dry: number): void {
    this.dry = clamp(dry, 0, 1);
  }

  /** @param seconds 0..0.25 */
  setPredelay(seconds: number): void {
    this.predelaySamples = clamp(seconds, 0, 0.25) * this.sampleRate;
  }

  private apply(): void {
    // Freeverb's fixed-point feedback scaling
    const feedback = this.roomSize * 0.28 + 0.7;
    for (const c of this.combsL) {
      c.setFeedback(feedback);
      c.setDamp(this.damping);
    }
    for (const c of this.combsR) {
      c.setFeedback(feedback);
      c.setDamp(this.damping);
    }
    for (const a of this.allpassesL) a.setFeedback(0.5);
    for (const a of this.allpassesR) a.setFeedback(0.5);
  }

  processSample(left: number, right: number): readonly [number, number] {
    const inputL = this.predelaySamples > 1 ? this.predelayL.process(left, this.predelaySamples) : left;
    const inputR = this.predelaySamples > 1 ? this.predelayR.process(right, this.predelaySamples) : right;

    let outL = 0;
    let outR = 0;
    for (const c of this.combsL) outL += c.process(inputL);
    for (const c of this.combsR) outR += c.process(inputR);
    for (const a of this.allpassesL) outL = a.process(outL);
    for (const a of this.allpassesR) outR = a.process(outR);

    // Stereo width via mid/side: 0 collapses to mono, 1 keeps the full
    // decorrelated pair coming out of the two comb banks.
    const mid = (outL + outR) * 0.5;
    const side = (outL - outR) * 0.5 * this.width;
    const wetL = mid + side;
    const wetR = mid - side;

    return [left * this.dry + wetL * this.wet, right * this.dry + wetR * this.wet];
  }

  processBlock(block: AudioBlock): void {
    for (let i = 0; i < block.frames; i++) {
      const [l, r] = this.processSample(block.left[i], block.right[i]);
      block.left[i] = l;
      block.right[i] = r;
    }
  }

  reset(): void {
    for (const c of this.combsL) c.reset();
    for (const c of this.combsR) c.reset();
    for (const a of this.allpassesL) a.reset();
    for (const a of this.allpassesR) a.reset();
    this.predelayL.reset();
    this.predelayR.reset();
  }
}

/**
 * 2x oversampler with a polyphase half-band FIR.
 *
 * Waveshaping generates harmonics above Nyquist; without oversampling those
 * fold back as inharmonic aliasing. Running the shaper at 2x and filtering
 * on the way down is what separates a usable distortion from a harsh one.
 */
export class Oversampler2x {
  private readonly upTaps: Float32Array;
  private readonly upHistory: Float32Array;
  private readonly downTaps: Float32Array;
  private readonly downHistory: Float32Array;
  private upIndex = 0;
  private downIndex = 0;
  private readonly taps: number;

  constructor(taps = 31) {
    this.taps = taps | 1; // force odd
    this.upTaps = this.designHalfband(this.taps);
    // The interpolation filter carries +6 dB to compensate for zero-stuffing.
    // A decimation filter must be unity-gain in the passband, otherwise every
    // shaped signal comes back twice as loud.
    this.downTaps = this.upTaps.map((t) => t * 0.5);
    this.upHistory = new Float32Array(this.taps * 2);
    this.downHistory = new Float32Array(this.taps * 2);
  }

  /** Windowed-sinc half-band lowpass at the original Nyquist. */
  private designHalfband(count: number): Float32Array {
    const taps = new Float32Array(count);
    const center = (count - 1) / 2;
    const fc = 0.25; // normalized to the *upsampled* rate (2x) → original Nyquist
    for (let i = 0; i < count; i++) {
      const n = i - center;
      const ideal = n === 0 ? 2 * fc : Math.sin((2 * Math.PI * fc * n) / 1) / (Math.PI * n);
      // Hann window
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (count - 1));
      taps[i] = ideal * w * 2; // gain compensation for zero-stuffing
    }
    return taps;
  }

  private filter(history: Float32Array, index: number, taps: Float32Array, input: number): number {
    history[index] = input;
    let acc = 0;
    let j = index;
    for (let k = 0; k < taps.length; k++) {
      acc += history[j] * taps[k];
      j = j === 0 ? history.length - 1 : j - 1;
    }
    return acc;
  }

  /** Upsample a mono run of `frames` samples into `out` (2*frames long). */
  upsample(input: Float32Array, frames: number, out: Float32Array): number {
    let outIndex = 0;
    for (let i = 0; i < frames; i++) {
      // Zero-stuff, then filter
      this.upIndex = (this.upIndex + 1) % this.upHistory.length;
      const even = this.filter(this.upHistory, this.upIndex, this.upTaps, input[i]);
      out[outIndex++] = even;
      this.upIndex = (this.upIndex + 1) % this.upHistory.length;
      const odd = this.filter(this.upHistory, this.upIndex, this.upTaps, 0);
      out[outIndex++] = odd;
    }
    return outIndex;
  }

  /** Downsample 2*frames samples back to `frames`, applying the anti-alias filter. */
  downsample(input: Float32Array, frames: number, out: Float32Array): number {
    let outIndex = 0;
    for (let i = 0; i < frames; i++) {
      this.downIndex = (this.downIndex + 1) % this.downHistory.length;
      this.filter(this.downHistory, this.downIndex, this.downTaps, input[i * 2]);
      this.downIndex = (this.downIndex + 1) % this.downHistory.length;
      out[outIndex++] = this.filter(this.downHistory, this.downIndex, this.downTaps, input[i * 2 + 1]);
    }
    return outIndex;
  }

  reset(): void {
    this.upHistory.fill(0);
    this.downHistory.fill(0);
    this.upIndex = 0;
    this.downIndex = 0;
  }
}

/** Stereo-linked RMS/peak detector with configurable attack and release. */
export class EnvelopeFollower {
  private envelope = 0;
  private attackCoef: number;
  private releaseCoef: number;

  constructor(
    private sampleRate: number,
    attackSec = 0.005,
    releaseSec = 0.1,
  ) {
    this.attackCoef = smoothCoef(attackSec, sampleRate);
    this.releaseCoef = smoothCoef(releaseSec, sampleRate);
  }

  setTimes(attackSec: number, releaseSec: number): void {
    this.attackCoef = smoothCoef(attackSec, this.sampleRate);
    this.releaseCoef = smoothCoef(releaseSec, this.sampleRate);
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
  }

  /** @returns detector level in linear amplitude */
  process(input: number): number {
    const abs = Math.abs(input);
    const coef = abs > this.envelope ? this.attackCoef : this.releaseCoef;
    this.envelope = abs + (this.envelope - abs) * coef;
    return this.envelope;
  }

  reset(): void {
    this.envelope = 0;
  }
}

/** Soft-knee compressor curve, shared by compressor/limiter/de-esser. */
export function compressorGain(
  inputDb: number,
  thresholdDb: number,
  ratio: number,
  kneeDb: number,
): number {
  const over = inputDb - thresholdDb;
  let gainDb = 0;

  if (kneeDb > 0) {
    if (inputDb < thresholdDb - kneeDb / 2) {
      gainDb = 0;
    } else if (inputDb > thresholdDb + kneeDb / 2) {
      gainDb = over * (1 / ratio - 1);
    } else {
      // Quadratic interpolation across the knee
      const x = over + kneeDb / 2;
      gainDb = ((1 / ratio - 1) * x * x) / (2 * kneeDb);
    }
  } else if (inputDb > thresholdDb) {
    gainDb = over * (1 / ratio - 1);
  }

  return gainDb;
}
