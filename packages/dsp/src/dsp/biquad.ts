import type { BiquadKind } from '../types.js';
import { TAU, clamp } from './math.js';

/**
 * RBJ Audio EQ Cookbook biquad, direct form II transposed.
 * One instance per channel; coefficients are recomputed only when a
 * parameter actually changes, so `processBlock` never touches Math.tan.
 */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;

  private z1 = 0;
  private z2 = 0;

  private sampleRate = 44100;
  private kind: BiquadKind = 'lowpass';
  private freq = 1000;
  private q = 0.707;
  private gainDb = 0;
  private dirty = false;

  constructor(sampleRate = 44100, kind: BiquadKind = 'lowpass', freq = 1000, q = 0.707, gainDb = 0) {
    this.sampleRate = sampleRate;
    this.kind = kind;
    this.freq = freq;
    this.q = q;
    this.gainDb = gainDb;
    this.update();
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
    this.update();
  }

  configure(kind: BiquadKind, freq: number, q: number, gainDb = 0): void {
    if (kind !== this.kind) this.kind = kind;
    if (freq !== this.freq) this.freq = freq;
    if (q !== this.q) this.q = q;
    if (gainDb !== this.gainDb) this.gainDb = gainDb;
    this.update();
  }

  setFrequency(freq: number): void {
    if (freq !== this.freq) {
      this.freq = freq;
      this.update();
    }
  }

  setQ(q: number): void {
    if (q !== this.q) {
      this.q = q;
      this.update();
    }
  }

  setGainDb(gainDb: number): void {
    if (gainDb !== this.gainDb) {
      this.gainDb = gainDb;
      this.update();
    }
  }

  private update(): void {
    const fs = this.sampleRate;
    const f0 = clamp(this.freq, 1, fs * 0.499);
    const Q = clamp(this.q, 0.0001, 40);
    const w0 = (TAU * f0) / fs;
    const cosw0 = Math.cos(w0);
    const sinw0 = Math.sin(w0);
    const alpha = sinw0 / (2 * Q);
    const A = Math.pow(10, this.gainDb / 40);

    let b0 = 1;
    let b1 = 0;
    let b2 = 0;
    let a0 = 1;
    let a1 = 0;
    let a2 = 0;

    switch (this.kind) {
      case 'lowpass':
        b0 = (1 - cosw0) / 2;
        b1 = 1 - cosw0;
        b2 = (1 - cosw0) / 2;
        a0 = 1 + alpha;
        a1 = -2 * cosw0;
        a2 = 1 - alpha;
        break;
      case 'highpass':
        b0 = (1 + cosw0) / 2;
        b1 = -(1 + cosw0);
        b2 = (1 + cosw0) / 2;
        a0 = 1 + alpha;
        a1 = -2 * cosw0;
        a2 = 1 - alpha;
        break;
      case 'bandpass':
        b0 = sinw0 / 2;
        b1 = 0;
        b2 = -sinw0 / 2;
        a0 = 1 + alpha;
        a1 = -2 * cosw0;
        a2 = 1 - alpha;
        break;
      case 'notch':
        b0 = 1;
        b1 = -2 * cosw0;
        b2 = 1;
        a0 = 1 + alpha;
        a1 = -2 * cosw0;
        a2 = 1 - alpha;
        break;
      case 'allpass':
        b0 = 1 - alpha;
        b1 = -2 * cosw0;
        b2 = 1 + alpha;
        a0 = 1 + alpha;
        a1 = -2 * cosw0;
        a2 = 1 - alpha;
        break;
      case 'peaking':
        b0 = 1 + alpha * A;
        b1 = -2 * cosw0;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a1 = -2 * cosw0;
        a2 = 1 - alpha / A;
        break;
      case 'lowshelf': {
        const sqrtA = Math.sqrt(A);
        b0 = A * (A + 1 - (A - 1) * cosw0 + 2 * sqrtA * alpha);
        b1 = 2 * A * (A - 1 - (A + 1) * cosw0);
        b2 = A * (A + 1 - (A - 1) * cosw0 - 2 * sqrtA * alpha);
        a0 = A + 1 + (A - 1) * cosw0 + 2 * sqrtA * alpha;
        a1 = -2 * (A - 1 + (A + 1) * cosw0);
        a2 = A + 1 + (A - 1) * cosw0 - 2 * sqrtA * alpha;
        break;
      }
      case 'highshelf': {
        const sqrtA = Math.sqrt(A);
        b0 = A * (A + 1 + (A - 1) * cosw0 + 2 * sqrtA * alpha);
        b1 = -2 * A * (A - 1 + (A + 1) * cosw0);
        b2 = A * (A + 1 + (A - 1) * cosw0 - 2 * sqrtA * alpha);
        a0 = A + 1 - (A - 1) * cosw0 + 2 * sqrtA * alpha;
        a1 = 2 * (A - 1 - (A + 1) * cosw0);
        a2 = A + 1 - (A - 1) * cosw0 - 2 * sqrtA * alpha;
        break;
      }
    }

    const invA0 = 1 / a0;
    this.b0 = b0 * invA0;
    this.b1 = b1 * invA0;
    this.b2 = b2 * invA0;
    this.a1 = a1 * invA0;
    this.a2 = a2 * invA0;
    this.dirty = false;
  }

  processSample(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  processInPlace(buffer: Float32Array, frames = buffer.length): void {
    const { b0, b1, b2, a1, a2 } = this;
    let z1 = this.z1;
    let z2 = this.z2;
    for (let i = 0; i < frames; i++) {
      const x = buffer[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      buffer[i] = y;
    }
    this.z1 = z1;
    this.z2 = z2;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  get isDirty(): boolean {
    return this.dirty;
  }
}
