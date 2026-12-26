import { clamp } from './math.js';

export type EnvelopeStage = 'idle' | 'attack' | 'decay' | 'sustain' | 'release';

export interface AdsrSettings {
  /** seconds */
  attack: number;
  /** seconds */
  decay: number;
  /** 0..1 */
  sustain: number;
  /** seconds */
  release: number;
}

/**
 * Exponential-curve ADSR.
 *
 * Exponential segments (rather than linear) match how analog VCAs behave and
 * avoid the audible "knee" at the end of a decay stage. Each segment is
 * normalized so the envelope reaches its target exactly, which keeps
 * `value` in [0, 1] and makes release-from-anywhere click-free.
 */
export class AdsrEnvelope {
  private stage: EnvelopeStage = 'idle';
  private value = 0;
  private sampleRate: number;
  private attackTime: number;
  private decayTime: number;
  private sustainLevel: number;
  private releaseTime: number;
  private stageStartValue = 0;
  private stageElapsed = 0;
  private attackRate = 0;
  private decayRate = 0;
  private releaseRate = 0;
  private sustainIsZero = false;

  constructor(sampleRate: number, settings: AdsrSettings = { attack: 0.01, decay: 0.2, sustain: 0.7, release: 0.3 }) {
    this.sampleRate = sampleRate;
    this.attackTime = settings.attack;
    this.decayTime = settings.decay;
    this.sustainLevel = settings.sustain;
    this.releaseTime = settings.release;
    this.recompute();
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
    this.recompute();
  }

  set(settings: Partial<AdsrSettings>): void {
    if (settings.attack !== undefined) this.attackTime = Math.max(0.0001, settings.attack);
    if (settings.decay !== undefined) this.decayTime = Math.max(0.0001, settings.decay);
    if (settings.sustain !== undefined) this.sustainLevel = clamp(settings.sustain, 0, 1);
    if (settings.release !== undefined) this.releaseTime = Math.max(0.0001, settings.release);
    this.recompute();
  }

  private recompute(): void {
    // k such that exp(-k * t/time) == exp(-5) at t = time  →  k = 5
    const k = 5;
    this.attackRate = k / (this.attackTime * this.sampleRate);
    this.decayRate = k / (this.decayTime * this.sampleRate);
    this.releaseRate = k / (this.releaseTime * this.sampleRate);
    this.sustainIsZero = this.sustainLevel <= 0.0001;
  }

  get currentStage(): EnvelopeStage {
    return this.stage;
  }

  get currentValue(): number {
    return this.value;
  }

  get isActive(): boolean {
    return this.stage !== 'idle' && !(this.stage === 'release' && this.value < 0.00005);
  }

  noteOn(): void {
    this.stage = 'attack';
    this.stageStartValue = this.value;
    this.stageElapsed = 0;
  }

  noteOff(): void {
    if (this.stage === 'idle') return;
    this.stage = 'release';
    this.stageStartValue = this.value;
    this.stageElapsed = 0;
  }

  /** Hard cut — used when a voice is stolen. */
  kill(): void {
    this.stage = 'idle';
    this.value = 0;
  }

  reset(): void {
    this.stage = 'idle';
    this.value = 0;
    this.stageElapsed = 0;
  }

  processSample(): number {
    switch (this.stage) {
      case 'idle':
        return 0;

      case 'attack': {
        this.stageElapsed++;
        // Exponential rise from stageStartValue to 1
        const t = this.stageElapsed * this.attackRate;
        const target = 1;
        const norm = 1 - Math.exp(-t);
        const normAtEnd = 1 - Math.exp(-5);
        this.value = this.stageStartValue + (target - this.stageStartValue) * (norm / normAtEnd);
        if (this.value >= 0.99999) {
          this.value = 1;
          this.stage = 'decay';
          this.stageStartValue = 1;
          this.stageElapsed = 0;
        }
        return this.value;
      }

      case 'decay': {
        this.stageElapsed++;
        const t = this.stageElapsed * this.decayRate;
        const target = this.sustainLevel;
        const norm = 1 - Math.exp(-t);
        const normAtEnd = 1 - Math.exp(-5);
        this.value = this.stageStartValue + (target - this.stageStartValue) * (norm / normAtEnd);
        if (this.sustainIsZero && this.value < 0.00005) {
          this.value = 0;
          this.stage = 'idle';
          return 0;
        }
        if (this.value <= target + 0.0001) {
          this.value = target;
          this.stage = 'sustain';
          return this.value;
        }
        return this.value;
      }

      case 'sustain':
        this.value = this.sustainLevel;
        return this.value;

      case 'release': {
        this.stageElapsed++;
        const t = this.stageElapsed * this.releaseRate;
        const norm = 1 - Math.exp(-t);
        const normAtEnd = 1 - Math.exp(-5);
        this.value = this.stageStartValue * (1 - norm / normAtEnd);
        if (this.value <= 0.00005) {
          this.value = 0;
          this.stage = 'idle';
          return 0;
        }
        return this.value;
      }
    }
  }

  /** Fills a gain buffer, useful for per-sample modulation. */
  fill(buffer: Float32Array, frames: number): void {
    for (let i = 0; i < frames; i++) buffer[i] = this.processSample();
  }
}
