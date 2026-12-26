import { clamp, hzToMidi, midiToHz } from './math.js';

/**
 * YIN pitch detector (de Cheveigné & Kawahara, 2002), windowed and streaming.
 *
 * The three stages that matter:
 *   1. difference function  d(τ) = Σ (x[j] − x[j+τ])²
 *   2. cumulative mean normalised difference  d'(τ) = d(τ)·τ / Σ_{k≤τ} d(k)
 *   3. first τ below the threshold, refined by parabolic interpolation
 *
 * Stage 2 is what makes YIN robust: normalising by the running mean removes the
 * bias toward long periods that plain autocorrelation has.
 */
export class YinDetector {
  private readonly window: number;
  private readonly minPeriod: number;
  private readonly maxPeriod: number;
  private readonly threshold: number;
  private readonly buffer: Float32Array;
  private writeIndex = 0;
  private filled = 0;
  private readonly difference: Float32Array;
  private readonly cmnd: Float32Array;
  private lastConfidence = 0;

  constructor(
    private readonly sampleRate: number,
    minHz = 60,
    maxHz = 1200,
    threshold = 0.15,
  ) {
    this.minPeriod = Math.max(2, Math.floor(sampleRate / maxHz));
    this.maxPeriod = Math.min(Math.floor(sampleRate / minHz), 2048);
    this.window = this.maxPeriod * 2;
    this.threshold = threshold;
    this.buffer = new Float32Array(this.window);
    this.difference = new Float32Array(this.maxPeriod + 1);
    this.cmnd = new Float32Array(this.maxPeriod + 1);
  }

  /** Push one sample. Returns true once the window is full. */
  push(sample: number): boolean {
    this.buffer[this.writeIndex] = sample;
    this.writeIndex = (this.writeIndex + 1) % this.window;
    if (this.filled < this.window) this.filled++;
    return this.filled >= this.window;
  }

  reset(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
    this.filled = 0;
    this.lastConfidence = 0;
  }

  /** Confidence of the most recent estimate, 0..1 (1 = perfect periodicity). */
  get confidence(): number {
    return this.lastConfidence;
  }

  /** @returns detected frequency in Hz, or 0 when the frame is unvoiced. */
  detect(): number {
    if (this.filled < this.window) return 0;

    const w = this.window;
    const tauMax = this.maxPeriod;
    const buf = this.buffer;
    const base = this.writeIndex;

    // Stage 1 — difference function. Only the first half of the window is used
    // as the reference so every τ has a full period of data ahead of it.
    for (let tau = 0; tau <= tauMax; tau++) {
      let sum = 0;
      const limit = w - tauMax;
      for (let j = 0; j < limit; j++) {
        const a = buf[(base + j) % w];
        const b = buf[(base + j + tau) % w];
        const delta = a - b;
        sum += delta * delta;
      }
      this.difference[tau] = sum;
    }

    // Stage 2 — cumulative mean normalised difference
    let runningSum = 0;
    this.cmnd[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      runningSum += this.difference[tau];
      this.cmnd[tau] = runningSum > 0 ? (this.difference[tau] * tau) / runningSum : 1;
    }

    // Stage 3 — first minimum below the threshold, otherwise the global minimum
    let tauEstimate = -1;
    for (let tau = this.minPeriod; tau <= tauMax; tau++) {
      if (this.cmnd[tau] < this.threshold) {
        // Walk down to the local minimum so we do not stop on the shoulder
        while (tau + 1 <= tauMax && this.cmnd[tau + 1] < this.cmnd[tau]) tau++;
        tauEstimate = tau;
        break;
      }
    }
    if (tauEstimate < 0) {
      let best = Infinity;
      for (let tau = this.minPeriod; tau <= tauMax; tau++) {
        if (this.cmnd[tau] < best) {
          best = this.cmnd[tau];
          tauEstimate = tau;
        }
      }
      // A high residual means the frame is noise, not a pitched sound
      if (best > 0.6) {
        this.lastConfidence = 0;
        return 0;
      }
      this.lastConfidence = 1 - best;
    } else {
      this.lastConfidence = 1 - this.cmnd[tauEstimate];
    }

    // Parabolic interpolation around the minimum for sub-sample accuracy
    let refined = tauEstimate;
    if (tauEstimate > this.minPeriod && tauEstimate < tauMax) {
      const s0 = this.cmnd[tauEstimate - 1];
      const s1 = this.cmnd[tauEstimate];
      const s2 = this.cmnd[tauEstimate + 1];
      const denom = 2 * (2 * s1 - s0 - s2);
      if (Math.abs(denom) > 1e-12) refined = tauEstimate + (s2 - s0) / denom;
    }

    const hz = this.sampleRate / refined;
    return hz > 0 && Number.isFinite(hz) ? hz : 0;
  }
}

/** The 12 chromatic pitch classes, used to snap to a musical scale. */
export const PITCH_CLASSES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const SCALE_INTERVALS: Record<string, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  'natural minor': [0, 2, 3, 5, 7, 8, 10],
  'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  pentatonic: [0, 2, 4, 7, 9],
  blues: [0, 3, 5, 6, 7, 10],
  wholeTone: [0, 2, 4, 6, 8, 10],
};

/**
 * Snaps a frequency to the nearest note of a scale and returns the correction
 * in semitones. This is the core of the auto-tune plugins.
 */
export function snapToScale(hz: number, rootPitchClass: number, scale: string): number {
  if (hz <= 0) return 0;
  const intervals = SCALE_INTERVALS[scale] ?? SCALE_INTERVALS.chromatic;
  const midi = hzToMidi(hz);
  const nearest = Math.round(midi);

  // Search outward from the nearest MIDI note for the closest scale tone
  let best = nearest;
  let bestDistance = Infinity;
  for (let delta = -6; delta <= 6; delta++) {
    const candidate = nearest + delta;
    const pitchClass = ((candidate % 12) + 12) % 12;
    const relative = ((pitchClass - rootPitchClass) % 12 + 12) % 12;
    if (!intervals.includes(relative)) continue;
    const distance = Math.abs(candidate - midi);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best - midi;
}

/** Converts a semitone offset into the ratio a pitch shifter needs. */
export function correctionRatio(semitones: number): number {
  return midiToHz(69 + semitones) / midiToHz(69);
}

export function clampCorrection(semitones: number, maxSemitones: number): number {
  return clamp(semitones, -maxSemitones, maxSemitones);
}
