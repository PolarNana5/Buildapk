import * as engineModule from '../dist/index.js';
/**
 * Renders a plugin over a deterministic test signal and returns measurements.
 * Used by every plugin test so the assertions are about real audio, not mocks.
 */
export function makeContext(sampleRate = 44100, maxBlockSize = 128, bpm = 140) {
  return {
    sampleRate,
    maxBlockSize,
    transport: {
      bpm,
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 4,
      sampleTime: 0,
      sampleInBar: 0,
      isPlaying: true,
      isRendering: false,
      swing: 0,
    },
  };
}

export function makeBlock(frames, sampleRate = 44100) {
  return {
    left: new Float32Array(frames),
    right: new Float32Array(frames),
    frames,
  };
}

/** Sum of a sine and a bit of noise — exercises both tonal and broadband paths. */
export function fillTestSignal(block, sampleRate = 44100, freq = 220) {
  for (let i = 0; i < block.frames; i++) {
    const t = i / sampleRate;
    const s = Math.sin(2 * Math.PI * freq * t) * 0.5 + Math.sin(2 * Math.PI * freq * 2 * t) * 0.15;
    block.left[i] = s;
    block.right[i] = s * 0.9;
  }
  return block;
}

export function rms(values, frames = values.length) {
  let sum = 0;
  for (let i = 0; i < frames; i++) sum += values[i] * values[i];
  return Math.sqrt(sum / frames);
}

export function peak(values, frames = values.length) {
  let p = 0;
  for (let i = 0; i < frames; i++) {
    const a = Math.abs(values[i]);
    if (a > p) p = a;
  }
  return p;
}

export function hasNaN(values, frames = values.length) {
  for (let i = 0; i < frames; i++) if (!Number.isFinite(values[i])) return true;
  return false;
}

export function hasInf(values, frames = values.length) {
  for (let i = 0; i < frames; i++) if (!Number.isFinite(values[i])) return true;
  return false;
}

/** Correlation between two channels — used to check stereo behaviour. */
export function correlation(a, b, frames) {
  let sa = 0;
  let sb = 0;
  let sab = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < frames; i++) {
    sa += a[i] * a[i];
    sb += b[i] * b[i];
    sab += a[i] * b[i];
    na += a[i];
    nb += b[i];
  }
  const denom = Math.sqrt(sa * sb);
  if (denom < 1e-12) return 1;
  return sab / denom;
}

/**
 * Runs a plugin over N blocks of a test signal and returns the last output
 * plus aggregate measurements.
 */
export function renderPlugin(plugin, { frames = 4096, blocks = 8, sampleRate = 44100, freq = 220, input } = {}) {
  const ctx = makeContext(sampleRate, frames);
  plugin.prepare(ctx);
  const inBlock = makeBlock(frames, sampleRate);
  const outBlock = makeBlock(frames, sampleRate);
  let lastIn = null;
  let lastOut = null;

  for (let b = 0; b < blocks; b++) {
    if (input) {
      inBlock.left.set(input.left.subarray(0, frames));
      inBlock.right.set(input.right.subarray(0, frames));
    } else {
      fillTestSignal(inBlock, sampleRate, freq);
    }
    plugin.process(inBlock, outBlock, ctx);
    lastIn = { left: inBlock.left.slice(), right: inBlock.right.slice() };
    lastOut = { left: outBlock.left.slice(), right: outBlock.right.slice() };
  }
  return { ctx, lastIn, lastOut, inBlock, outBlock };
}

/**
 * Convenience analyser for the engine tests: peak, rms and the dominant
 * frequency found by the first zero-crossing pair.
 */
export function analyze(block) {
  const l = block.left;
  const r = block.right;
  let peakValue = 0;
  let sumSq = 0;
  for (let i = 0; i < block.frames; i++) {
    const al = Math.abs(l[i]);
    const ar = Math.abs(r[i]);
    if (al > peakValue) peakValue = al;
    if (ar > peakValue) peakValue = ar;
    sumSq += l[i] * l[i] + r[i] * r[i];
  }
  const rmsValue = Math.sqrt(sumSq / (2 * block.frames));

  // Dominant frequency from the mean spacing between positive-going crossings
  let crossings = 0;
  let first = -1;
  let last = -1;
  for (let i = 1; i < block.frames; i++) {
    if (l[i - 1] < 0 && l[i] >= 0) {
      crossings++;
      if (first < 0) first = i;
      last = i;
    }
  }
  let dominantHz = 0;
  if (crossings >= 2) {
    const period = (last - first) / (crossings - 1);
    if (period > 0) dominantHz = 44100 / period;
  }
  return { peak: peakValue, rms: rmsValue, dominantHz, crossings };
}

/** Builds a block filled with a sine at the given frequency and amplitude. */
export function makeSineBlock(frames, amplitude = 0.5, frequency = 440, sampleRate = 44100) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const value = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude;
    left[i] = value;
    right[i] = value;
  }
  return { left, right, frames };
}

/**
 * Autocorrelation pitch estimate. Robust on detuned and harmonically rich
 * signals where zero-crossing counting fails.
 */
export function estimatePitch(block, minHz = 60, maxHz = 1200) {
  const sr = 44100;
  const x = block.left;
  const n = Math.min(x.length, 8192);
  const minLag = Math.floor(sr / maxHz);
  const maxLag = Math.min(Math.floor(sr / minHz), Math.floor(n / 2));
  let bestLag = -1;
  let bestScore = 0;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += x[i] * x[i];
  if (energy < 1e-9) return 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < n - lag; i++) sum += x[i] * x[i + lag];
    const score = sum / energy;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  return bestLag > 0 ? sr / bestLag : 0;
}

/** Mean absolute first difference: a cheap high-frequency energy proxy. */
export function highFrequencyEnergy(block) {
  let sum = 0;
  for (let i = 1; i < block.frames; i++) sum += Math.abs(block.left[i] - block.left[i - 1]);
  return sum / Math.max(1, block.frames - 1);
}

/**
 * Streaming YIN pitch estimate over a whole block. More reliable than
 * zero-crossing counting on detuned and harmonically rich material.
 */
export function yinPitch(block, sampleRate = 44100) {
  const { YinDetector } = engineModule;
  const detector = new YinDetector(sampleRate);
  let last = 0;
  for (let i = 0; i < block.frames; i++) {
    if (detector.push(block.left[i])) last = detector.detect();
  }
  return { frequency: last, confidence: detector.confidence };
}

/**
 * Residual energy after removing the best-fit scaled copy of `reference`.
 * A pure gain change scores ~0; any waveshaping scores high. This is a
 * scale-invariant distortion measure, unlike raw high-frequency energy.
 */
export function distortionResidual(signal, reference) {
  let num = 0;
  let den = 0;
  let refEnergy = 0;
  for (let i = 0; i < signal.frames; i++) {
    num += signal.left[i] * reference.left[i];
    den += reference.left[i] * reference.left[i];
    refEnergy += reference.left[i] * reference.left[i];
  }
  const gain = den > 0 ? num / den : 0;
  let residual = 0;
  for (let i = 0; i < signal.frames; i++) {
    const d = signal.left[i] - reference.left[i] * gain;
    residual += d * d;
  }
  return refEnergy > 0 ? Math.sqrt(residual / refEnergy) : 0;
}

/**
 * Dominant frequency by direct DFT peak search.
 *
 * More robust than autocorrelation on short percussive sounds, where the
 * autocorrelation peak can land on a harmonic or on the decay envelope.
 */
export function dominantFrequency(block, minHz = 40, maxHz = 2000, step = 2) {
  const sr = 44100;
  const n = Math.min(block.frames, 8192);
  let bestHz = 0;
  let bestMag = -1;
  for (let hz = minHz; hz <= maxHz; hz += step) {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * hz) / sr;
    for (let i = 0; i < n; i++) {
      const s = block.left[i];
      re += s * Math.cos(w * i);
      im -= s * Math.sin(w * i);
    }
    const mag = Math.sqrt(re * re + im * im);
    if (mag > bestMag) {
      bestMag = mag;
      bestHz = hz;
    }
  }
  return { frequency: bestHz, magnitude: bestMag };
}
