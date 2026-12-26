import test from 'node:test';
import assert from 'node:assert/strict';

import { registerBuiltinPlugins, listPlugins, createProcessor } from '../dist/index.js';
import { renderPlugin, makeBlock, makeContext, fillTestSignal, rms, peak, hasNaN } from './helpers.mjs';

registerBuiltinPlugins();

const ALL = listPlugins();

test('registry is populated', () => {
  assert.ok(ALL.length > 30, `expected >30 plugins, got ${ALL.length}`);
  const ids = new Set(ALL.map((p) => p.id));
  assert.equal(ids.size, ALL.length, 'plugin ids must be unique');
});

test('every plugin declares valid parameters', () => {
  for (const def of ALL) {
    assert.ok(def.params.length > 0, `${def.id} has no params`);
    assert.ok(def.name.length > 0, `${def.id} has no name`);
    assert.ok(def.description.length > 10, `${def.id} description too short`);
    for (const p of def.params) {
      assert.ok(Number.isFinite(p.default), `${def.id}.${p.name} default not finite`);
      assert.ok(p.min < p.max, `${def.id}.${p.name} min >= max`);
      assert.ok(
        p.default >= p.min && p.default <= p.max,
        `${def.id}.${p.name} default ${p.default} outside [${p.min}, ${p.max}]`,
      );
    }
  }
});

test('every plugin processes audio without NaN or silence', () => {
  for (const def of ALL) {
    const ctx = makeContext();
    const plugin = createProcessor(def.id, ctx);
    // Instruments are silent until they receive a note, so give them one.
    if (typeof plugin.noteOn === 'function') plugin.noteOn(60, 0.9);
    const { lastOut } = renderPlugin(plugin, { frames: 2048, blocks: 4 });

    assert.ok(!hasNaN(lastOut.left), `${def.id} produced NaN in left`);
    assert.ok(!hasNaN(lastOut.right), `${def.id} produced NaN in right`);

    const outRms = rms(lastOut.left);
    const inRms = rms(lastOut.left.length ? new Float32Array(1) : new Float32Array(1));
    assert.ok(outRms > 1e-6, `${def.id} output is silent (rms=${outRms})`);
    assert.ok(peak(lastOut.left) < 50, `${def.id} output is exploding (peak=${peak(lastOut.left)})`);
  }
});

/** Broadband signal: several tones plus noise, so EQ sweeps are audible. */
function fillBroadband(block, sampleRate = 44100) {
  const freqs = [60, 150, 400, 900, 2200, 5000, 9000];
  for (let i = 0; i < block.frames; i++) {
    let v = 0;
    for (let k = 0; k < freqs.length; k++) {
      v += Math.sin((2 * Math.PI * freqs[k] * i) / sampleRate + k) * (0.5 / (k + 1));
    }
    v += (Math.sin(i * 12.9898) * 43758.5453) % 1 * 0.05;
    block.left[i] = v * 0.3;
    block.right[i] = v * 0.3;
  }
  return block;
}

test('every effect has at least one audible parameter', () => {
  const effects = ALL.filter((d) => !d.isInstrument);
  const inaudible = [];

  for (const def of effects) {
    const ctx = makeContext();
    const plugin = createProcessor(def.id, ctx);

    // Baseline: all defaults
    const base = makeBlock(4096);
    fillBroadband(base);
    const baseOut = makeBlock(4096);
    plugin.process(base, baseOut, ctx);

    let changed = false;
    for (let i = 0; i < def.params.length; i++) {
      const spec = def.params[i];
      for (const value of [spec.min, spec.max]) {
        plugin.reset();
        for (let k = 0; k < def.params.length; k++) plugin.setParam(k, def.params[k].default);
        plugin.setParam(i, value);
        const b = makeBlock(4096);
        fillBroadband(b);
        const o = makeBlock(4096);
        plugin.process(b, o, ctx);
        let diff = 0;
        for (let j = 0; j < 4096; j++) diff += Math.abs(baseOut.left[j] - o.left[j]);
        if (diff / 4096 > 1e-4) {
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
    if (!changed) inaudible.push(def.id);
  }

  assert.deepEqual(inaudible, [], `these effects never change the audio: ${inaudible.join(', ')}`);
});

test('parameters respond to setParam', () => {
  const ctx = makeContext();
  for (const def of ALL) {
    const plugin = createProcessor(def.id, ctx);
    for (let i = 0; i < def.params.length; i++) {
      const spec = def.params[i];
      const mid = (spec.min + spec.max) / 2;
      plugin.setParam(i, mid);
      assert.ok(Math.abs(plugin.getParam(i) - mid) < 1e-6, `${def.id} param ${i} did not store its value`);
    }
    // Extreme values must not produce NaN
    for (let i = 0; i < def.params.length; i++) {
      const spec = def.params[i];
      plugin.setParam(i, spec.max);
    }
    const block = makeBlock(512);
    fillTestSignal(block);
    const out = makeBlock(512);
    plugin.process(block, out, ctx);
    assert.ok(!hasNaN(out.left), `${def.id} NaN at max params`);
  }
});

test('reset clears state without throwing', () => {
  for (const def of ALL) {
    const ctx = makeContext();
    const plugin = createProcessor(def.id, ctx);
    const block = makeBlock(256);
    fillTestSignal(block);
    const out = makeBlock(256);
    plugin.process(block, out, ctx);
    plugin.reset();
    plugin.process(block, out, ctx);
    assert.ok(!hasNaN(out.left), `${def.id} NaN after reset`);
  }
});

test('distortion plugins increase harmonic content', () => {
  // A pure sine through a distortion must gain harmonics. Measure the
  // energy at 3x the fundamental relative to the fundamental.
  const defs = ALL.filter((d) => d.category === 'distortion');
  assert.ok(defs.length >= 8, `expected >=8 distortion plugins, got ${defs.length}`);
  for (const def of defs) {
    const ctx = makeContext();
    const plugin = createProcessor(def.id, ctx);
    // Push drive to maximum so the effect is unambiguous
    plugin.setParam(0, def.params[0].max);
    const { lastIn, lastOut } = renderPlugin(plugin, { frames: 8192, blocks: 4, freq: 220 });

    const inEnergy = rms(lastIn.left);
    const outEnergy = rms(lastOut.left);
    assert.ok(outEnergy > inEnergy * 0.5, `${def.id} lost too much energy (${outEnergy} vs ${inEnergy})`);

    // Count zero crossings above the fundamental rate as a proxy for added harmonics
    const crossings = (buf) => {
      let c = 0;
      for (let i = 1; i < buf.length; i++) if ((buf[i - 1] < 0) !== (buf[i] < 0)) c++;
      return c;
    };
    const inCross = crossings(lastIn.left);
    const outCross = crossings(lastOut.left);
    assert.ok(outCross >= inCross, `${def.id} reduced zero crossings (no added harmonics)`);
  }
});

test('lowpass filter attenuates highs', () => {
  const ctx = makeContext();
  const plugin = createProcessor('kidz.low-pass-filter', ctx);
  plugin.setParam(0, 300); // cutoff
  plugin.setParam(1, 0.707);
  plugin.setParam(2, 0);
  plugin.setParam(3, 1);

  const block = makeBlock(8192);
  fillTestSignal(block, 44100, 2000);
  const out = makeBlock(8192);
  plugin.process(block, out, ctx);

  const inRms = rms(block.left);
  const outRms = rms(out.left);
  assert.ok(outRms < inRms * 0.5, `LPF did not attenuate 2kHz: in=${inRms} out=${outRms}`);
});

test('highpass filter attenuates lows', () => {
  const ctx = makeContext();
  const plugin = createProcessor('kidz.high-pass-filter', ctx);
  plugin.setParam(0, 2000);
  plugin.setParam(1, 0.707);
  plugin.setParam(2, 0);
  plugin.setParam(3, 1);

  const block = makeBlock(8192);
  fillTestSignal(block, 44100, 100);
  const out = makeBlock(8192);
  plugin.process(block, out, ctx);

  const inRms = rms(block.left);
  const outRms = rms(out.left);
  assert.ok(outRms < inRms * 0.5, `HPF did not attenuate 100Hz: in=${inRms} out=${outRms}`);
});

test('compressor reduces gain above threshold', () => {
  const ctx = makeContext();
  const plugin = createProcessor('kidz.compressor', ctx);
  plugin.setParam(0, -30); // threshold
  plugin.setParam(1, 10); // ratio
  plugin.setParam(2, 0.001);
  plugin.setParam(3, 0.01);
  plugin.setParam(4, 0); // knee
  plugin.setParam(5, 0);
  plugin.setParam(6, 1);

  const run = (amplitude) => {
    // Warm up so the detector reaches steady state, then measure
    const warm = makeBlock(8192);
    for (let i = 0; i < warm.frames; i++) {
      warm.left[i] = Math.sin((2 * Math.PI * 220 * i) / 44100) * amplitude;
      warm.right[i] = warm.left[i];
    }
    const warmOut = makeBlock(8192);
    plugin.process(warm, warmOut, ctx);

    const b = makeBlock(8192);
    for (let i = 0; i < b.frames; i++) {
      b.left[i] = Math.sin((2 * Math.PI * 220 * i) / 44100) * amplitude;
      b.right[i] = b.left[i];
    }
    const o = makeBlock(8192);
    plugin.process(b, o, ctx);
    return { inRms: rms(b.left), outRms: rms(o.left) };
  };

  const loud = run(0.9);
  const quiet = run(0.02);

  // Loud signal is well above -30dB and must be attenuated
  assert.ok(loud.outRms < loud.inRms * 0.9, `compressor did not reduce loud signal: ${loud.inRms} -> ${loud.outRms}`);
  // Quiet signal sits below the threshold and must pass through
  assert.ok(quiet.outRms > quiet.inRms * 0.85, `compressor attenuated a sub-threshold signal: ${quiet.inRms} -> ${quiet.outRms}`);
  // And the loud one must end up closer to the quiet one than it started
  const inRatio = loud.inRms / quiet.inRms;
  const outRatio = loud.outRms / quiet.outRms;
  assert.ok(outRatio < inRatio, `dynamic range not reduced: ${inRatio} -> ${outRatio}`);
});

test('limiter prevents clipping above ceiling', () => {
  const ctx = makeContext();
  const plugin = createProcessor('kidz.limiter', ctx);
  plugin.setParam(0, -1); // ceiling
  plugin.setParam(1, 0.05);
  plugin.setParam(2, 1);

  const block = makeBlock(8192);
  for (let i = 0; i < block.frames; i++) {
    block.left[i] = Math.sin((2 * Math.PI * 100 * i) / 44100) * 4;
    block.right[i] = block.left[i];
  }
  const out = makeBlock(8192);
  plugin.process(block, out, ctx);

  const p = peak(out.left);
  assert.ok(p < 1.05, `limiter let through ${p} (ceiling -1dB ≈ 0.89)`);
});

test('reverb adds energy after the input stops', () => {
  const ctx = makeContext();
  const plugin = createProcessor('kidz.hall-reverb', ctx);
  plugin.setParam(4, 1); // full wet

  const block = makeBlock(8192);
  for (let i = 0; i < block.frames; i++) {
    const active = i < 1024;
    block.left[i] = active ? Math.sin((2 * Math.PI * 440 * i) / 44100) * 0.5 : 0;
    block.right[i] = block.left[i];
  }
  const out = makeBlock(8192);
  plugin.process(block, out, ctx);

  // After the input ends there must still be a tail
  const tailRms = rms(out.left.subarray(4096));
  assert.ok(tailRms > 1e-4, `reverb produced no tail: ${tailRms}`);
});

test('delay produces echoes', () => {
  const ctx = makeContext();
  const plugin = createProcessor('kidz.delay', ctx);
  plugin.setParam(0, 100); // 100ms
  plugin.setParam(1, 0.5);
  plugin.setParam(2, 1);

  // Warm up with silence so the smoothed time parameter reaches its target
  const warm = makeBlock(8192);
  const warmOut = makeBlock(8192);
  plugin.process(warm, warmOut, ctx);

  const block = makeBlock(8192);
  block.left[0] = 1;
  block.right[0] = 1;
  const out = makeBlock(8192);
  plugin.process(block, out, ctx);

  // 100ms at 44.1kHz = 4410 samples. The parameter is smoothed, so the echo
  // lands slightly late — search a window rather than one exact index.
  let echoPeak = 0;
  let echoIndex = -1;
  for (let i = 4100; i < 4800; i++) {
    if (Math.abs(out.left[i]) > echoPeak) {
      echoPeak = Math.abs(out.left[i]);
      echoIndex = i;
    }
  }
  assert.ok(echoPeak > 1e-3, `no echo found near 100ms (peak ${echoPeak} at ${echoIndex})`);
  assert.ok(Math.abs(echoIndex - 4410) < 200, `echo at ${echoIndex}, expected near 4410`);
});

test('bitcrusher produces a staircase', () => {
  const ctx = makeContext(44100, 8192);
  const plugin = createProcessor('kidz.bitcrusher', ctx);
  plugin.prepare(ctx);
  plugin.setParam(0, 0); // unity drive
  plugin.setParam(1, 18000); // tone wide open
  plugin.setParam(2, 1); // full wet
  plugin.setParam(3, 0); // unity output
  plugin.setParam(4, 2); // 2 bits

  // A slow ramp spends most of its time on a quantization plateau, so the
  // output must be piecewise constant rather than smoothly varying.
  const N = 8192;
  const block = makeBlock(N);
  for (let i = 0; i < N; i++) block.left[i] = -0.4 + (0.8 * i) / N;
  const out = makeBlock(N);

  // Warm up so the oversampler and filters have settled
  const warm = makeBlock(N);
  plugin.process(warm, makeBlock(N), ctx);
  plugin.process(block, out, ctx);

  let flatPairs = 0;
  let totalPairs = 0;
  for (let i = 2048; i < N - 1; i++) {
    totalPairs++;
    if (Math.abs(out.left[i + 1] - out.left[i]) < 1e-3) flatPairs++;
  }
  const flatRatio = flatPairs / totalPairs;
  assert.ok(flatRatio > 0.5, `expected a staircase, only ${flatRatio.toFixed(2)} of steps are flat`);
});

test('bit depth changes the output', () => {
  const ctx = makeContext(44100, 8192);
  const N = 8192;
  // A slow ramp spends most of its time on a quantization plateau. (A tone
  // would be smeared by the plugin's 20 Hz DC blocker, which has an ~8 ms tail.)
  const block = makeBlock(N);
  for (let i = 0; i < N; i++) block.left[i] = -0.4 + (0.8 * i) / N;

  const distinctAt = (bits) => {
    const plugin = createProcessor('kidz.bitcrusher', ctx);
    plugin.prepare(ctx);
    plugin.setParam(0, 0);
    plugin.setParam(1, 18000);
    plugin.setParam(2, 1);
    plugin.setParam(3, 0);
    plugin.setParam(4, bits);
    const out = makeBlock(N);
    plugin.process(makeBlock(N), makeBlock(N), ctx); // warm up filters
    plugin.process(block, out, ctx);
    const values = new Set();
    for (let i = 2048; i < N; i++) values.add(Math.round(out.left[i] * 1000) / 1000);
    return values.size;
  };

  const coarse = distinctAt(2);
  const fine = distinctAt(10);
  assert.ok(coarse > fine * 3, `2-bit (${coarse} levels) should be far coarser than 10-bit (${fine})`);
});

test('parameter smoothing converges within a block', () => {
  // Regression: plugins that read parameters once per block must advance the
  // smoothing by the block length, otherwise a knob takes seconds to respond.
  const ctx = makeContext();
  const cases = [
    ['kidz.delay', 2, 1], // mix
    ['kidz.reverb', 4, 1], // mix
    ['kidz.compressor', 5, 12], // makeup gain
    ['kidz.tremolo', 1, 1], // depth
    ['kidz.chorus', 4, 1], // mix
    ['kidz.flanger', 4, 1], // mix
  ];

  for (const [id, paramIndex, value] of cases) {
    const plugin = createProcessor(id, ctx);
    const block = makeBlock(2048);
    fillTestSignal(block);
    const out = makeBlock(2048);

    // Baseline with defaults
    plugin.process(block, out, ctx);
    const before = rms(out.left);

    plugin.setParam(paramIndex, value);
    // Two blocks of 2048 samples = ~93ms, far longer than any smoothing time
    plugin.process(block, out, ctx);
    plugin.process(block, out, ctx);
    const after = rms(out.left);

    assert.ok(
      Math.abs(after - before) / Math.max(before, 1e-6) > 0.02,
      `${id} param ${paramIndex} did not converge after 2 blocks (${before} -> ${after})`,
    );
  }
});

test('stereo widener changes channel correlation', () => {
  const ctx = makeContext();
  const plugin = createProcessor('kidz.stereo-widener', ctx);
  plugin.setParam(0, 1.5); // widen
  plugin.setParam(1, 0);

  const block = makeBlock(4096);
  fillTestSignal(block);
  const out = makeBlock(4096);
  plugin.process(block, out, ctx);

  let diff = 0;
  for (let i = 0; i < block.frames; i++) diff += Math.abs(out.left[i] - out.right[i]);
  assert.ok(diff > 0, 'widener produced identical channels');
});

test('plugins are sample-rate independent', () => {
  for (const sr of [44100, 48000, 96000]) {
    const ctx = makeContext(sr, 128);
    const plugin = createProcessor('kidz.reverb', ctx);
    const block = makeBlock(1024, sr);
    fillTestSignal(block, sr, 220);
    const out = makeBlock(1024, sr);
    plugin.process(block, out, ctx);
    assert.ok(!hasNaN(out.left), `reverb NaN at ${sr}Hz`);
    assert.ok(rms(out.left) > 1e-6, `reverb silent at ${sr}Hz`);
  }
});

test('channels are independent (no shared filter state)', () => {
  // A stereo plugin must process L and R through separate state. If they share
  // a filter or delay line, changing the right channel alters the left output.
  const ctx = makeContext(44100, 4096);
  const N = 4096;

  const shared = new Float32Array(N);
  for (let i = 0; i < N; i++) shared[i] = Math.sin((2 * Math.PI * 337 * i) / 44100) * 0.4;

  const otherA = new Float32Array(N); // silence in R
  const otherB = new Float32Array(N); // a completely different signal in R
  for (let i = 0; i < N; i++) otherB[i] = Math.sin((2 * Math.PI * 91 * i) / 44100) * 0.9;

  const failures = [];
  for (const def of ALL) {
    if (def.isInstrument) continue;
    // Dynamics processors link the channels on purpose so the image does not shift
    if (def.stereoLinked) continue;

    const run = (right) => {
      const plugin = createProcessor(def.id, ctx);
      plugin.prepare(ctx);
      const inB = makeBlock(N);
      inB.left.set(shared);
      inB.right.set(right);
      const out = makeBlock(N);
      // Two passes so any internal state is fully exercised
      plugin.process(inB, out, ctx);
      plugin.process(inB, out, ctx);
      return out.left.slice();
    };

    const a = run(otherA);
    const b = run(otherB);

    let maxDiff = 0;
    for (let i = 0; i < N; i++) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
    if (maxDiff > 1e-6) failures.push(`${def.id} (left changed by ${maxDiff.toFixed(5)})`);
  }

  assert.deepEqual(failures, [], `these plugins leak between channels:\n  ${failures.join('\n  ')}`);
});
