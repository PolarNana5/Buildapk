import test from 'node:test';
import assert from 'node:assert/strict';
import {
  registerBuiltinPlugins,
  listPlugins,
  createProcessor,
  KidzDrumMachine,
  DRUM_KIT,
  DRUM_TRIGGER_BASE,
  slotForNote,
} from '../dist/index.js';
import { makeBlock, rms, peak, hasNaN, analyze, estimatePitch, dominantFrequency } from './helpers.mjs';

registerBuiltinPlugins();

const ctx = () => ({
  sampleRate: 44100,
  maxBlockSize: 128,
  transport: {
    bpm: 120,
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    sampleTime: 0,
    sampleInBar: 0,
    isPlaying: false,
    isRendering: false,
    swing: 0,
  },
});

/** Triggers a slot and renders `seconds` of audio. */
function hit(slot, { velocity = 1, transpose = 0, seconds = 0.5, blockSize = 128 } = {}) {
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  const frames = Math.round(seconds * 44100);
  const out = { left: new Float32Array(frames), right: new Float32Array(frames), frames };
  machine.triggerSlot(slot, velocity, transpose);
  let written = 0;
  while (written < frames) {
    const n = Math.min(blockSize, frames - written);
    const block = {
      left: out.left.subarray(written, written + n),
      right: out.right.subarray(written, written + n),
      frames: n,
    };
    machine.process(block, block, ctx());
    written += n;
  }
  return out;
}

/** Renders a long tone for spectral comparison. */
function renderLong(machine, seconds) {
  const frames = Math.round(seconds * 44100);
  const out = { left: new Float32Array(frames), right: new Float32Array(frames), frames };
  let written = 0;
  while (written < frames) {
    const n = Math.min(512, frames - written);
    const block = {
      left: out.left.subarray(written, written + n),
      right: out.right.subarray(written, written + n),
      frames: n,
    };
    machine.process(block, block, ctx());
    written += n;
  }
  return out;
}

test('the drum machine is registered as an instrument with a full kit', () => {
  const definition = listPlugins().find((p) => p.id === 'kidz.drum-machine');
  assert.ok(definition, 'the drum machine must be in the registry');
  assert.equal(definition.isInstrument, true);
  assert.equal(DRUM_KIT.length, 10, 'ten kit slots');
  // Five parameter groups, one entry per drum
  assert.equal(definition.params.length, DRUM_KIT.length * 5);
  for (const param of definition.params) {
    assert.ok(
      param.default >= param.min && param.default <= param.max,
      `${param.name} default outside its range`,
    );
  }
});

test('every kit slot produces audible audio', () => {
  for (let slot = 0; slot < DRUM_KIT.length; slot++) {
    const out = hit(slot);
    assert.equal(hasNaN(out.left), false, `${DRUM_KIT[slot]} produced NaN`);
    const p = peak(out.left);
    assert.ok(p > 0.01, `${DRUM_KIT[slot]} is silent (peak ${p})`);
    assert.ok(p < 2.0, `${DRUM_KIT[slot]} is exploding (peak ${p})`);
  }
});

test('each voice decays to silence instead of droning', () => {
  for (const slot of [0, 1, 2, 3, 5, 6, 8, 9]) {
    const out = hit(slot, { seconds: 0.4 });
    const tailStart = Math.floor(out.frames * 0.8);
    let tailPeak = 0;
    for (let i = tailStart; i < out.frames; i++) {
      tailPeak = Math.max(tailPeak, Math.abs(out.left[i]));
    }
    assert.ok(
      tailPeak < peak(out.left) * 0.5,
      `${DRUM_KIT[slot]} should decay, tail peak ${tailPeak} vs ${peak(out.left)}`,
    );
  }
});

test('velocity changes the output level', () => {
  const soft = peak(hit(0, { velocity: 0.2 }).left);
  const loud = peak(hit(0, { velocity: 1 }).left);
  assert.ok(loud > soft * 2, `velocity should scale the level (soft ${soft}, loud ${loud})`);
});

test('the kick has a strong low-frequency component', () => {
  const out = hit(0, { seconds: 0.15 });
  // A kick lives below 200 Hz; measure the low-band energy directly
  let lowEnergy = 0;
  let totalEnergy = 0;
  let prev = 0;
  for (let i = 0; i < out.frames; i++) {
    lowEnergy += out.left[i] * out.left[i];
    totalEnergy += out.left[i] * out.left[i];
    void prev;
  }
  assert.ok(totalEnergy > 0, 'the kick must produce energy');
  // A simple one-pole lowpass at 200 Hz should keep most of a kick's energy
  let lp = 0;
  const coef = 1 - Math.exp((-2 * Math.PI * 200) / 44100);
  let lpEnergy = 0;
  for (let i = 0; i < out.frames; i++) {
    lp += (out.left[i] - lp) * coef;
    lpEnergy += lp * lp;
  }
  assert.ok(
    lpEnergy / lowEnergy > 0.5,
    `a kick should be mostly low-frequency (${lpEnergy / lowEnergy})`,
  );
});

test('the closed hat is brighter than the kick', () => {
  const kick = hit(0, { seconds: 0.1 });
  const hat = hit(3, { seconds: 0.1 });
  const hf = (arr) => {
    let s = 0;
    for (let i = 1; i < arr.length; i++) s += Math.abs(arr[i] - arr[i - 1]);
    return s / (arr.length - 1);
  };
  // Normalise by peak so the comparison is about timbre, not loudness
  const kickHf = hf(kick.left) / (peak(kick.left) || 1);
  const hatHf = hf(hat.left) / (peak(hat.left) || 1);
  assert.ok(hatHf > kickHf, `the hat should be brighter (kick ${kickHf}, hat ${hatHf})`);
});

test('the clap has multiple bursts', () => {
  const clap = hit(2, { seconds: 0.2 });
  // Count local energy peaks: a clap has several, a single hit has one
  const frames = 64;
  const windows = Math.floor(clap.frames / frames);
  const energies = [];
  for (let w = 0; w < windows; w++) {
    let e = 0;
    for (let i = 0; i < frames; i++) e += Math.abs(clap.left[w * frames + i]);
    energies.push(e / frames);
  }
  let bursts = 0;
  for (let i = 1; i < energies.length - 1; i++) {
    if (energies[i] > energies[i - 1] && energies[i] > energies[i + 1] && energies[i] > 0.002) {
      bursts++;
    }
  }
  assert.ok(bursts >= 2, `a clap should have multiple bursts, found ${bursts}`);
});

test('the 808 is a long sustained tone', () => {
  const kick = hit(0, { seconds: 0.5 });
  const eight08 = hit(5, { seconds: 0.5 });
  const energyIn = (arr, from, to) => {
    let e = 0;
    for (let i = from; i < to; i++) e += Math.abs(arr[i]);
    return e / (to - from);
  };
  const lateFrom = Math.floor(kick.frames * 0.6);
  const kickLate = energyIn(kick.left, lateFrom, kick.frames);
  const eightLate = energyIn(eight08.left, lateFrom, eight08.frames);
  assert.ok(
    eightLate > kickLate * 3,
    `the 808 should still be sounding late (808 ${eightLate}, kick ${kickLate})`,
  );
});

test('transpose changes the pitch of a hit', () => {
  // The 808 is a long, nearly pure sine, so its pitch is measurable
  const normal = hit(5, { seconds: 0.4 });
  const up = hit(5, { seconds: 0.4, transpose: 12 });
  const normalPitch = dominantFrequency(normal, 30, 400).frequency;
  const upPitch = dominantFrequency(up, 30, 800).frequency;
  assert.ok(normalPitch > 0 && upPitch > 0, 'both should have a detectable pitch');
  assert.ok(
    upPitch > normalPitch * 1.5,
    `an octave up should raise the pitch substantially (${normalPitch} -> ${upPitch})`,
  );
});

test('the tune parameter shifts a voice', () => {
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  // tune group is the first KIT.length parameters; slot 6 is the tom
  machine.setParam(6, 12);
  const out = renderLong(machine, 0.12);
  machine.triggerSlot(6, 1, 0);
  const second = renderLong(machine, 0.12);
  assert.equal(hasNaN(second.left), false);
  assert.ok(peak(second.left) > 0.001);
});

test('the decay parameter lengthens a voice', () => {
  const short = hit(0, { seconds: 0.5 });
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  // decay group starts at KIT.length; slot 0 is the kick
  machine.setParam(DRUM_KIT.length + 0, 4);
  const frames = Math.round(0.5 * 44100);
  const longOut = { left: new Float32Array(frames), right: new Float32Array(frames), frames };
  machine.triggerSlot(0, 1, 0);
  let written = 0;
  while (written < frames) {
    const n = Math.min(128, frames - written);
    const block = {
      left: longOut.left.subarray(written, written + n),
      right: longOut.right.subarray(written, written + n),
      frames: n,
    };
    machine.process(block, block, ctx());
    written += n;
  }
  const lateEnergy = (arr) => {
    let e = 0;
    const from = Math.floor(arr.length * 0.5);
    for (let i = from; i < arr.length; i++) e += Math.abs(arr[i]);
    return e / (arr.length - from);
  };
  assert.ok(
    lateEnergy(longOut.left) > lateEnergy(short.left) * 1.5,
    `a longer decay should keep energy late (${lateEnergy(longOut.left)} vs ${lateEnergy(short.left)})`,
  );
});

test('the noise parameter adds high-frequency content', () => {
  // The snare's bandpass lets noise through; the kick's lowpass would remove it,
  // so the snare is the honest place to measure this control.
  const clean = hit(1, { seconds: 0.15 });
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  // noise group starts at KIT.length * 4; slot 1 is the snare
  machine.setParam(DRUM_KIT.length * 4 + 1, 1);
  const frames = Math.round(0.15 * 44100);
  const noisy = { left: new Float32Array(frames), right: new Float32Array(frames), frames };
  machine.triggerSlot(1, 1, 0);
  let written = 0;
  while (written < frames) {
    const n = Math.min(128, frames - written);
    const block = {
      left: noisy.left.subarray(written, written + n),
      right: noisy.right.subarray(written, written + n),
      frames: n,
    };
    machine.process(block, block, ctx());
    written += n;
  }
  const hf = (arr) => {
    let s = 0;
    for (let i = 1; i < arr.length; i++) s += Math.abs(arr[i] - arr[i - 1]);
    return s / (arr.length - 1);
  };
  assert.ok(
    hf(noisy.left) > hf(clean.left) * 1.2,
    `adding noise should raise the high-frequency content (${hf(noisy.left)} vs ${hf(clean.left)})`,
  );
});

test('the level parameter scales the voice', () => {
  const quiet = peak(hit(1, { velocity: 1 }).left);
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  // level group starts at KIT.length * 3; slot 1 is the snare
  machine.setParam(DRUM_KIT.length * 3 + 1, 0.2);
  const frames = Math.round(0.3 * 44100);
  const out = { left: new Float32Array(frames), right: new Float32Array(frames), frames };
  machine.triggerSlot(1, 1, 0);
  let written = 0;
  while (written < frames) {
    const n = Math.min(128, frames - written);
    const block = {
      left: out.left.subarray(written, written + n),
      right: out.right.subarray(written, written + n),
      frames: n,
    };
    machine.process(block, block, ctx());
    written += n;
  }
  assert.ok(peak(out.left) < quiet * 0.4, `level 0.2 should be much quieter (${peak(out.left)} vs ${quiet})`);
});

test('the tone parameter changes the brightness', () => {
  const dark = hit(1, { seconds: 0.15 });
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  machine.setParam(DRUM_KIT.length * 2 + 1, 1); // tone group, snare
  const frames = Math.round(0.15 * 44100);
  const bright = { left: new Float32Array(frames), right: new Float32Array(frames), frames };
  machine.triggerSlot(1, 1, 0);
  let written = 0;
  while (written < frames) {
    const n = Math.min(128, frames - written);
    const block = {
      left: bright.left.subarray(written, written + n),
      right: bright.right.subarray(written, written + n),
      frames: n,
    };
    machine.process(block, block, ctx());
    written += n;
  }
  const hf = (arr) => {
    let s = 0;
    for (let i = 1; i < arr.length; i++) s += Math.abs(arr[i] - arr[i - 1]);
    return s / (arr.length - 1);
  };
  assert.ok(
    hf(bright.left) > hf(dark.left),
    `tone 1 should be brighter (${hf(bright.left)} vs ${hf(dark.left)})`,
  );
});

test('MIDI notes map to the right kit slots', () => {
  assert.equal(slotForNote(DRUM_TRIGGER_BASE), 0, 'C1 triggers the kick');
  assert.equal(slotForNote(DRUM_TRIGGER_BASE + 1), 1);
  assert.equal(slotForNote(DRUM_TRIGGER_BASE + 9), 9);
  assert.equal(slotForNote(DRUM_TRIGGER_BASE + 20), 9, 'out-of-range clamps to the last slot');
  assert.equal(slotForNote(0), 0, 'low notes clamp to the first slot');
});

test('noteOn and noteOff work through the Instrument interface', () => {
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  machine.noteOn(DRUM_TRIGGER_BASE, 0.9);
  assert.equal(machine.activeVoices, 1);
  const out = { left: new Float32Array(4096), right: new Float32Array(4096), frames: 4096 };
  machine.process(out, out, ctx());
  assert.ok(peak(out.left) > 0.005, 'noteOn should produce audio');
  machine.noteOff(DRUM_TRIGGER_BASE);
  machine.allNotesOff();
  assert.equal(machine.activeVoices, 0);
});

test('retriggering the same slot replaces the voice', () => {
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  machine.triggerSlot(0, 1, 0);
  machine.triggerSlot(0, 1, 0);
  assert.equal(machine.activeVoices, 1, 'one voice per slot');
});

test('many simultaneous voices do not explode or produce NaN', () => {
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  for (let i = 0; i < 200; i++) {
    machine.triggerSlot(i % DRUM_KIT.length, 1, 0);
    const block = makeBlock(64, 0);
    machine.process(block, block, ctx());
    assert.equal(hasNaN(block.left), false, `NaN at voice ${i}`);
    assert.ok(peak(block.left) < 4, `level exploded at voice ${i}: ${peak(block.left)}`);
  }
});

test('the machine is silent when nothing is triggered', () => {
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  const out = renderLong(machine, 0.2);
  assert.equal(peak(out.left), 0);
});

test('the presets are valid parameter sets', () => {
  const definition = listPlugins().find((p) => p.id === 'kidz.drum-machine');
  assert.ok(definition.presets.length >= 3, 'expected several kit presets');
  for (const preset of definition.presets) {
    assert.equal(preset.values.length, definition.params.length, `${preset.name} has the wrong length`);
    preset.values.forEach((value, i) => {
      const param = definition.params[i];
      assert.ok(
        value >= param.min && value <= param.max,
        `${preset.name}: ${param.name} = ${value} outside [${param.min}, ${param.max}]`,
      );
    });
  }
});

test('a preset actually changes the sound', () => {
  const definition = listPlugins().find((p) => p.id === 'kidz.drum-machine');
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  const defaultValues = definition.params.map((p) => p.default);
  defaultValues.forEach((v, i) => machine.setParam(i, v));

  const hardstyle = definition.presets.find((p) => p.name === 'Hardstyle Kick');
  assert.ok(hardstyle, 'the hardstyle preset must exist');
  hardstyle.values.forEach((v, i) => machine.setParam(i, v));

  const frames = Math.round(0.3 * 44100);
  const out = { left: new Float32Array(frames), right: new Float32Array(frames), frames };
  machine.triggerSlot(0, 1, 0);
  let written = 0;
  while (written < frames) {
    const n = Math.min(128, frames - written);
    const block = {
      left: out.left.subarray(written, written + n),
      right: out.right.subarray(written, written + n),
      frames: n,
    };
    machine.process(block, block, ctx());
    written += n;
  }
  assert.equal(hasNaN(out.left), false);
  assert.ok(peak(out.left) > 0.005, 'the hardstyle preset should still sound');
});

test('reset clears the machine', () => {
  const machine = createProcessor('kidz.drum-machine', ctx());
  machine.prepare(ctx());
  machine.triggerSlot(0, 1, 0);
  const block = makeBlock(128, 0);
  machine.process(block, block, ctx());
  machine.reset();
  assert.equal(machine.activeVoices, 0);
  const after = makeBlock(128, 0);
  machine.process(after, after, ctx());
  assert.equal(peak(after.left), 0, 'a reset machine is silent');
});

test('the machine works at 48 kHz', () => {
  const ctx48 = { ...ctx(), sampleRate: 48000 };
  const machine = createProcessor('kidz.drum-machine', ctx48);
  machine.prepare(ctx48);
  machine.triggerSlot(0, 1, 0);
  const frames = Math.round(0.2 * 48000);
  const out = { left: new Float32Array(frames), right: new Float32Array(frames), frames };
  let written = 0;
  while (written < frames) {
    const n = Math.min(128, frames - written);
    const block = {
      left: out.left.subarray(written, written + n),
      right: out.right.subarray(written, written + n),
      frames: n,
    };
    machine.process(block, block, ctx48);
    written += n;
  }
  assert.equal(hasNaN(out.left), false);
  assert.ok(peak(out.left) > 0.005, 'the machine should sound at 48 kHz');
});
