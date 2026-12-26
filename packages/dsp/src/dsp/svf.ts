import { clamp } from './math.js';

/**
 * Topology-Preserving Transform State Variable Filter (Zavalishin / Cytomic).
 *
 * Unlike a cascade of biquads this stays stable at high resonance and offers
 * lowpass, bandpass, highpass and notch outputs from a single structure —
 * which is what the resonant sweeps in the underground plugins need.
 */
export class Svf {
  private ic1eq = 0;
  private ic2eq = 0;
  private g = 0;
  private k = 2;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;

  private sampleRate = 44100;
  private freq = 1000;
  private q = 0.707;
  private dirty = false;

  constructor(sampleRate = 44100, freq = 1000, q = 0.707) {
    this.sampleRate = sampleRate;
    this.freq = freq;
    this.q = q;
    this.update();
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
    this.update();
  }

  setFrequency(freq: number): void {
    const f = clamp(freq, 10, this.sampleRate * 0.45);
    if (f !== this.freq) {
      this.freq = f;
      this.update();
    }
  }

  /** q in (0, 1]; 0.5 is maximally flat, approaching 1 gives a sharp peak. */
  setQ(q: number): void {
    const value = clamp(q, 0.05, 1);
    if (value !== this.q) {
      this.q = value;
      this.update();
    }
  }

  private update(): void {
    this.g = Math.tan((Math.PI * this.freq) / this.sampleRate);
    this.k = 1 / clamp(this.q, 0.05, 1);
    this.a1 = 1 / (1 + this.g * (this.g + this.k));
    this.a2 = this.g * this.a1;
    this.a3 = this.g * this.a2;
    this.dirty = false;
  }

  /** Returns [low, band, high, notch] for one input sample. */
  processSample(x: number): readonly [number, number, number, number] {
    const v3 = x - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    const low = v2;
    const band = v1;
    const high = x - this.k * v1 - v2;
    return [low, band, high, low + high];
  }

  processLow(x: number): number {
    return this.processSample(x)[0];
  }

  processHigh(x: number): number {
    return this.processSample(x)[2];
  }

  processBand(x: number): number {
    return this.processSample(x)[1];
  }

  /** Processes in place; `mode` selects which output replaces the input. */
  processInPlace(buffer: Float32Array, frames: number, mode: 'low' | 'band' | 'high' | 'notch' = 'low'): void {
    const a1 = this.a1;
    const a2 = this.a2;
    const a3 = this.a3;
    const k = this.k;
    let ic1 = this.ic1eq;
    let ic2 = this.ic2eq;
    for (let i = 0; i < frames; i++) {
      const x = buffer[i];
      const v3 = x - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      const low = v2;
      const high = x - k * v1 - v2;
      buffer[i] = mode === 'low' ? low : mode === 'high' ? high : mode === 'band' ? v1 : low + high;
    }
    this.ic1eq = ic1;
    this.ic2eq = ic2;
  }

  reset(): void {
    this.ic1eq = 0;
    this.ic2eq = 0;
  }

  get currentFrequency(): number {
    return this.freq;
  }
}
