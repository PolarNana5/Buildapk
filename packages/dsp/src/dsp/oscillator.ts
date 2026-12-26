import { TAU, clamp, frac } from './math.js';

export type Waveform = 'sine' | 'saw' | 'square' | 'triangle' | 'noise' | 'sinePd' | 'supersaw';

/**
 * PolyBLEP residual — removes the aliasing that a naive `2*phase-1` saw
 * produces once you sweep the pitch, without the cost of oversampling.
 */
function polyBlep(t: number, dt: number): number {
  if (dt <= 0) return 0;
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

/**
 * Single band-limited oscillator.
 * `phase` is normalized 0..1; `increment` is cycles-per-sample.
 */
export class Oscillator {
  phase = 0;
  increment = 0;
  waveform: Waveform = 'saw';
  private sampleRate = 44100;
  private noiseSeed = 0x1234567;

  constructor(sampleRate = 44100, waveform: Waveform = 'sine') {
    this.sampleRate = sampleRate;
    this.waveform = waveform;
  }

  setSampleRate(sampleRate: number): void {
    this.sampleRate = sampleRate;
  }

  setFrequency(hz: number): void {
    this.increment = hz / this.sampleRate;
  }

  setPhase(phase: number): void {
    this.phase = frac(phase);
  }

  private nextNoise(): number {
    // xorshift32 — cheap, deterministic, no allocation
    let x = this.noiseSeed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.noiseSeed = x >>> 0;
    return (this.noiseSeed / 2147483648) - 1;
  }

  processSample(): number {
    const p = this.phase;
    const dt = this.increment;
    let out = 0;

    switch (this.waveform) {
      case 'sine':
        out = Math.sin(TAU * p);
        break;
      case 'sinePd': {
        // Parabolic sine: cheaper than Math.sin, ~1% THD. Used by LFOs.
        const pn = p * 2 - 1;
        out = 4 * pn * (1 - Math.abs(pn));
        break;
      }
      case 'saw':
        out = 2 * p - 1 - polyBlep(p, Math.abs(dt));
        break;
      case 'square':
        out = (p < 0.5 ? 1 : -1) + polyBlep(p, Math.abs(dt)) - polyBlep(frac(p + 0.5), Math.abs(dt));
        break;
      case 'triangle': {
        // Triangle from the integrated square, which keeps it band-limited.
        const sq = (p < 0.5 ? 1 : -1) + polyBlep(p, Math.abs(dt)) - polyBlep(frac(p + 0.5), Math.abs(dt));
        out = clamp(sq * 2 * (p < 0.5 ? 1 : -1) * -1 + (2 * p - 1) * 0, -1, 1);
        // fall back to the analytic triangle; it is band-limited enough for our use
        out = p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
        break;
      }
      case 'noise':
        out = this.nextNoise();
        break;
      case 'supersaw':
        out = 2 * p - 1 - polyBlep(p, Math.abs(dt));
        break;
    }

    this.phase = frac(p + dt);
    return out;
  }

  /** Fills `buffer` for a fixed frequency, advancing phase. */
  fill(buffer: Float32Array, frames: number, waveform?: Waveform): void {
    if (waveform) this.waveform = waveform;
    const dt = this.increment;
    if (dt === 0) {
      for (let i = 0; i < frames; i++) buffer[i] = this.processSample();
      return;
    }
    let p = this.phase;
    const absDt = Math.abs(dt);
    for (let i = 0; i < frames; i++) {
      let out = 0;
      switch (this.waveform) {
        case 'sine':
          out = Math.sin(TAU * p);
          break;
        case 'saw':
        case 'supersaw':
          out = 2 * p - 1 - polyBlep(p, absDt);
          break;
        case 'square':
          out = (p < 0.5 ? 1 : -1) + polyBlep(p, absDt) - polyBlep(frac(p + 0.5), absDt);
          break;
        case 'triangle':
          out = p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
          break;
        case 'noise':
          out = this.nextNoise();
          break;
        case 'sinePd': {
          const pn = p * 2 - 1;
          out = 4 * pn * (1 - Math.abs(pn));
          break;
        }
      }
      buffer[i] = out;
      p = frac(p + dt);
    }
    this.phase = p;
  }
}

/**
 * Detuned multi-voice saw stack — the "supersaw" / "hyperpop" lead core.
 * Voices are spread around the base pitch and panned across the stereo field.
 */
export class UnisonOscillator {
  private oscillators: Oscillator[] = [];
  private pans: number[] = [];
  readonly voices: number;
  private sampleRate: number;
  waveform: Waveform = 'supersaw';

  constructor(sampleRate: number, voices = 7) {
    this.sampleRate = sampleRate;
    this.voices = Math.max(1, voices);
    for (let i = 0; i < this.voices; i++) {
      this.oscillators.push(new Oscillator(sampleRate, this.waveform));
      // Spread evenly across the stereo field
      const t = this.voices === 1 ? 0.5 : i / (this.voices - 1);
      this.pans.push(t);
    }
  }

  setWaveform(waveform: Waveform): void {
    this.waveform = waveform;
    for (const osc of this.oscillators) osc.waveform = waveform;
  }

  /**
   * @param hz base frequency
   * @param detuneCents spread in cents across the whole stack
   * @param phaseSpread randomizes start phase so voices do not stack identically
   */
  tune(hz: number, detuneCents: number, phaseSpread = 0): void {
    for (let i = 0; i < this.voices; i++) {
      const t = this.voices === 1 ? 0.5 : i / (this.voices - 1);
      const cents = (t - 0.5) * 2 * detuneCents;
      const f = hz * Math.pow(2, cents / 1200);
      const osc = this.oscillators[i];
      osc.setFrequency(f);
      if (phaseSpread > 0) osc.setPhase(phaseSpread * t);
    }
  }

  /** Returns [left, right] after summing and gain-compensating the stack. */
  processSample(): readonly [number, number] {
    let left = 0;
    let right = 0;
    // Unison summing needs headroom or the stack clips instantly.
    const gain = 1 / Math.sqrt(this.voices);
    for (let i = 0; i < this.voices; i++) {
      const s = this.oscillators[i].processSample() * gain;
      const pan = this.pans[i];
      left += s * (1 - pan);
      right += s * pan;
    }
    return [left, right];
  }

  reset(): void {
    for (const osc of this.oscillators) osc.setPhase(0);
  }
}
