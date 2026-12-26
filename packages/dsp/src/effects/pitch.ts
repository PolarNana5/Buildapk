import { clamp, semitonesToRatio } from '../dsp/math.js';
import { DelayLine } from './base.js';

/**
 * Dual-tap crossfading pitch shifter.
 *
 * Reading a delay line at a constantly changing delay produces a Doppler
 * shift — that is the pitch change. A single ramp clicks at every wrap, so
 * two taps run half a period apart and crossfade with raised-cosine windows.
 * The result is click-free over the ±24 semitone range we expose.
 */
export class PitchShifter {
  private delay: DelayLine;
  private phase = 0;
  private maxDelaySamples: number;
  private sampleRate: number;
  private smoothedRatio = 1;

  constructor(sampleRate: number, maxDelaySeconds = 0.08) {
    this.sampleRate = sampleRate;
    this.delay = new DelayLine(maxDelaySeconds, sampleRate);
    this.maxDelaySamples = this.delay.size - 8;
    this.smoothedRatio = 1;
  }

  setSampleRate(sampleRate: number): void {
    // The delay line is allocated for the old rate, so it must be rebuilt
    if (sampleRate === this.sampleRate) return;
    this.sampleRate = sampleRate;
    this.delay = new DelayLine(0.08, sampleRate);
    this.maxDelaySamples = this.delay.size - 8;
    this.reset();
  }

  /** @param semitones -24..24 */
  processSample(input: number, semitones: number): number {
    const target = semitonesToRatio(semitones);
    // Smooth the ratio so knob moves do not smear the pitch
    const coef = 0.0005;
    this.smoothedRatio += (target - this.smoothedRatio) * coef;

    this.delay.write(input);

    const ratio = this.smoothedRatio;
    // Phase advances at (1 - ratio); ratio > 1 → phase decreases → shorter delay → pitch up
    this.phase -= ratio - 1;
    while (this.phase < 0) this.phase += 1;
    while (this.phase >= 1) this.phase -= 1;

    const p1 = this.phase;
    const p2 = this.phase < 0.5 ? this.phase + 0.5 : this.phase - 0.5;

    const w1 = 0.5 - 0.5 * Math.cos(2 * Math.PI * p1);
    const w2 = 0.5 - 0.5 * Math.cos(2 * Math.PI * p2);

    const y1 = this.delay.read(p1 * this.maxDelaySamples + 1);
    const y2 = this.delay.read(p2 * this.maxDelaySamples + 1);

    return y1 * w1 + y2 * w2;
  }

  reset(): void {
    this.delay.reset();
    this.phase = 0;
    this.smoothedRatio = 1;
  }
}

/**
 * Formant shifter: a bank of four peaking filters whose center frequencies
 * are scaled by the formant ratio. This moves the spectral envelope without
 * moving the fundamental, which is exactly what makes a voice sound bigger
 * or smaller rather than merely higher or lower.
 */
export class FormantShifter {
  private freqs = [500, 1500, 2500, 3200];
  private gains = [6, 4, 2, 0];

  /** @param ratio 0.5..2 — below 1 makes the voice smaller/thinner */
  getScaledFreqs(ratio: number): number[] {
    return this.freqs.map((f) => clamp(f * ratio, 80, 18000));
  }

  getGains(): number[] {
    return this.gains;
  }
}
