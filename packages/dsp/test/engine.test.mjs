import test from 'node:test';
import assert from 'node:assert/strict';
import {
  registerBuiltinPlugins,
  listPlugins,
  getPlugin,
  createProcessor,
  PluginChain,
  ChannelStrip,
  MasterBus,
  OfflineRenderer,
  KidzSynth,
  SamplerVoice,
  AudioAsset,
  defaultTransport,
} from '../dist/index.js';
import { analyze, makeBlock, makeSineBlock, estimatePitch, highFrequencyEnergy, yinPitch, distortionResidual } from './helpers.mjs';

registerBuiltinPlugins();

const ctx = () => ({ sampleRate: 44100, maxBlockSize: 128, transport: defaultTransport() });

test('every synth in the catalogue plays a pitched tone', () => {
  // The drum machine maps MIDI notes to kit slots rather than pitches, so it is
  // covered by the dedicated drum tests instead of this one.
  const synths = listPlugins().filter(
    (p) => p.category === 'synth' && p.id !== 'kidz.drum-machine',
  );
  assert.ok(synths.length >= 10, `expected 10+ synths, got ${synths.length}`);
  for (const def of synths) {
    const inst = createProcessor(def.id, ctx());
    assert.equal(inst.isInstrument, true, `${def.id} should be an instrument`);
    inst.prepare(ctx());
    inst.noteOn(60, 0.9);
    let out = makeBlock(128, 0);
    // Let the envelope open and the oscillator reach its steady state
    for (let i = 0; i < 20; i++) inst.process(out, out, ctx());
    out = makeBlock(2048, 0);
    inst.process(out, out, ctx());
    const m = analyze(out);
    assert.ok(m.peak > 0.005, `${def.id} is silent: peak ${m.peak}`);
    const { frequency: hz, confidence } = yinPitch(out);
    assert.ok(hz > 200 && hz < 320, `${def.id} should sound near middle C, got ${hz}`);
    assert.ok(confidence > 0.5, `${def.id} pitch confidence too low: ${confidence}`);
    inst.noteOff(60);
    inst.dispose();
  }
});

test('an instrument stops sounding after note-off and release', () => {
  const inst = createProcessor('kidz.pluck-synth', ctx());
  inst.prepare(ctx());
  inst.noteOn(60, 1);
  const out = makeBlock(128, 0);
  for (let i = 0; i < 40; i++) inst.process(out, out, ctx());
  const sounding = analyze(out).peak;
  assert.ok(sounding > 0.01, 'should be sounding');
  inst.noteOff(60);
  for (let i = 0; i < 400; i++) inst.process(out, out, ctx());
  const after = analyze(out).peak;
  assert.ok(after < sounding * 0.05, `release should fade out (was ${sounding}, now ${after})`);
});

test('a plugin chain applies every enabled plugin in order', () => {
  const chain = new PluginChain(44100, 128);
  chain.prepare(ctx());
  const slot1 = chain.add('kidz.low-pass-filter');
  slot1.processor.setParam(0, 300);
  const slot2 = chain.add('kidz.hard-clipper', [0, 0.5, 0.5]);
  assert.equal(chain.slots.length, 2);
  assert.equal(chain.activeCount, 2);

  const block = makeSineBlock(128, 0.5, 5000);
  chain.process(block, ctx());
  // A 5 kHz tone through a 300 Hz lowpass and -12 dB should be very quiet
  const m = analyze(block);
  assert.ok(m.peak < 0.2, `chain should attenuate, peak ${m.peak}`);
});

test('bypassing a slot makes it a true pass-through', () => {
  const chain = new PluginChain(44100, 128);
  chain.prepare(ctx());
  chain.add('kidz.low-pass-filter', [100, 0.7, 1]);
  const source = makeSineBlock(128, 0.8, 5000);
  const copy = makeSineBlock(128, 0.8, 5000);

  chain.slots[0].enabled = false;
  chain.process(source, ctx());
  assert.equal(chain.activeCount, 0);
  assert.ok(Math.abs(analyze(source).rms - analyze(copy).rms) < 1e-6, 'bypassed plugin must not colour the signal');

  chain.slots[0].enabled = true;
  chain.process(copy, ctx());
  assert.ok(analyze(copy).rms < analyze(source).rms * 0.9, 'enabled lowpass should attenuate');
});

test('chain slots can be reordered', () => {
  const chain = new PluginChain(44100, 128);
  chain.prepare(ctx());
  const a = chain.add('kidz.low-pass-filter', [400, 0.7, 1]);
  chain.add('kidz.delay', [0.5, 0.5, 0, 0]);
  chain.move(a.uid, 1);
  assert.equal(chain.slots[1].pluginId, 'kidz.low-pass-filter');
  assert.equal(chain.slots[0].pluginId, 'kidz.delay');
});

test('wet control blends the plugin output', () => {
  const chain = new PluginChain(44100, 128);
  chain.prepare(ctx());
  const slot = chain.add('kidz.hard-clipper', [20, 0.3, 0.9]);
  const dry = makeSineBlock(128, 0.5);
  chain.process(dry, ctx());
  slot.wet = 0;
  const bypassed = makeSineBlock(128, 0.5);
  chain.process(bypassed, ctx());
  const bypassedPeak = analyze(bypassed).peak;
  assert.ok(bypassedPeak > 0.45, `wet=0 should pass the input through, peak ${bypassedPeak}`);

  // A clipper flattens peaks, so the clipped signal must peak lower than the
  // bypassed one, and it must be genuinely distorted rather than merely scaled.
  const clippedPeak = analyze(dry).peak;
  assert.ok(clippedPeak < bypassedPeak * 0.9, `clipping should reduce the peak (${clippedPeak} vs ${bypassedPeak})`);
  const reference = makeSineBlock(128, 0.5);
  assert.ok(
    distortionResidual(dry, reference) > 0.15,
    `clipping should distort the waveform (residual ${distortionResidual(dry, reference)})`,
  );
  assert.ok(
    distortionResidual(bypassed, reference) < 0.05,
    'the bypassed path should be a clean copy of the input',
  );
});

test('a chain serialises and restores with its parameter values', () => {
  const chain = new PluginChain(44100, 128);
  chain.add('kidz.tube-saturation', [4, 0.7, 1, 0]);
  chain.add('kidz.reverb', [0.4, 0.5, 1]);
  chain.slots[0].processor.setParam(0, 12);
  const data = chain.serialize();

  const restored = new PluginChain(44100, 128);
  restored.restore(data);
  assert.equal(restored.slots.length, 2);
  assert.equal(restored.slots[0].pluginId, 'kidz.tube-saturation');
  assert.equal(restored.slots[0].params[0], 12, 'restored slot should keep the parameter values');
  assert.equal(restored.slots[0].processor.getParam(0), 12, 'restored processor should be configured');
});

test('a channel strip mixes instrument, inserts, fader and pan', () => {
  const strip = new ChannelStrip('Lead', 0);
  strip.setInstrument('kidz.analog-synth');
  strip.chain.add('kidz.reverb', [0.3, 0.3, 1]);
  strip.pan = -1; // full left
  strip.volumeDb = 0;
  const block = makeBlock(128, 0);
  strip.instrument?.noteOn(64, 1);
  for (let i = 0; i < 30; i++) {
    block.left.fill(0);
    block.right.fill(0);
    strip.process(block, ctx());
  }
  assert.ok(analyze(block).peak > 0.005, 'channel should be producing audio');
  let peakL = 0;
  let peakR = 0;
  for (let i = 0; i < block.frames; i++) {
    peakL = Math.max(peakL, Math.abs(block.left[i]));
    peakR = Math.max(peakR, Math.abs(block.right[i]));
  }
  assert.ok(peakR < peakL, `panned hard left should favour the left channel (L ${peakL}, R ${peakR})`);
});

test('muting a channel silences its output', () => {
  const strip = new ChannelStrip('Kick', 0);
  strip.setInstrument('kidz.eight08-synth');
  strip.instrument?.noteOn(36, 1);
  const block = makeBlock(128, 0);
  for (let i = 0; i < 10; i++) {
    block.left.fill(0);
    block.right.fill(0);
    strip.process(block, ctx());
  }
  assert.ok(analyze(block).peak > 0.005);
  strip.muted = true;
  block.left.fill(0);
  block.right.fill(0);
  strip.process(block, ctx());
  assert.equal(analyze(block).peak, 0);
});

test('the offline renderer produces the expected length and content', () => {
  const track = new ChannelStrip('Synth', 0);
  track.setInstrument('kidz.analog-synth');
  const renderer = new OfflineRenderer(44100, 256);
  const master = new MasterBus();
  // 2 beats at 120 bpm = 1 second
  const result = renderer.render(
    [{ strip: track, notes: [{ note: 60, velocity: 0.9, startBeat: 0, lengthBeats: 1 }] }],
    120,
    2,
    master,
  );
  assert.equal(result.frames, 44100);
  assert.equal(result.sampleRate, 44100);
  let peak = 0;
  for (let i = 0; i < result.frames; i++) peak = Math.max(peak, Math.abs(result.left[i]));
  assert.ok(peak > 0.01, 'rendered audio should not be silent');
});

test('the renderer places a note at the right sample', () => {
  const track = new ChannelStrip('Synth', 0);
  track.setInstrument('kidz.analog-synth');
  const renderer = new OfflineRenderer(44100, 64);
  const master = new MasterBus();
  // 120 bpm => 0.5 s per beat; note starts at beat 1 => sample 22050
  const result = renderer.render(
    [{ strip: track, notes: [{ note: 60, velocity: 1, startBeat: 1, lengthBeats: 0.5 }] }],
    120,
    2,
    master,
  );
  const before = Math.max(...Array.from(result.left.slice(0, 21000)).map(Math.abs));
  const at = Math.max(...Array.from(result.left.slice(22050, 23000)).map(Math.abs));
  assert.ok(before < 0.001, 'nothing should play before beat 1');
  assert.ok(at > 0.005, `note should be audible right after beat 1, got ${at}`);
});

test('the renderer respects mute and solo', () => {
  const a = new ChannelStrip('A', 0);
  a.setInstrument('kidz.analog-synth');
  const b = new ChannelStrip('B', 1);
  b.setInstrument('kidz.analog-synth');
  b.muted = true;
  const renderer = new OfflineRenderer(44100, 256);
  const master = new MasterBus();
  const notes = [{ note: 60, velocity: 1, startBeat: 0, lengthBeats: 1 }];

  const muted = renderer.render([{ strip: a, notes }, { strip: b, notes }], 120, 1, master);
  const peakMuted = Math.max(...Array.from(muted.left.slice(0, 4000)).map(Math.abs));
  b.muted = false;
  const unmuted = renderer.render([{ strip: a, notes }, { strip: b, notes }], 120, 1, master);
  const peakBoth = Math.max(...Array.from(unmuted.left.slice(0, 4000)).map(Math.abs));
  assert.ok(peakBoth > peakMuted * 1.2, `two unmuted channels should be louder than one (was ${peakMuted}, now ${peakBoth})`);

  a.solo = true;
  const solo = renderer.render([{ strip: a, notes }, { strip: b, notes }], 120, 1, master);
  const peakSolo = Math.max(...Array.from(solo.left.slice(0, 4000)).map(Math.abs));
  assert.ok(Math.abs(peakSolo - peakMuted) < 0.02, `solo should match a single channel (${peakSolo} vs ${peakMuted})`);
});

test('the master chain shapes the final mix', () => {
  const track = new ChannelStrip('Synth', 0);
  track.setInstrument('kidz.analog-synth');
  const renderer = new OfflineRenderer(44100, 256);
  const dry = new MasterBus();
  const wet = new MasterBus();
  wet.chain.add('kidz.low-pass-filter', [120, 0.9, 1]);
  const notes = [{ note: 60, velocity: 1, startBeat: 0, lengthBeats: 1 }];
  const a = renderer.render([{ strip: track, notes }], 120, 1, dry);
  const b = renderer.render([{ strip: track, notes }], 120, 1, wet);
  const hfA = highFrequencyEnergy(a);
  const hfB = highFrequencyEnergy(b);
  assert.ok(hfB < hfA * 0.7, `master lowpass should cut highs (was ${hfA}, now ${hfB})`);
});

test('a sampler voice plays back a loaded asset', () => {
  const asset = new AudioAsset('test', 44100, new Float32Array(44100).fill(0.5), new Float32Array(44100).fill(0.5));
  const voice = new SamplerVoice(44100);
  voice.load(asset);
  voice.setEnvelope(0, 0, 1, 0);
  voice.trigger(1);
  const block = makeBlock(128, 0);
  const stillPlaying = voice.render(block);
  const m = analyze(block);
  assert.ok(m.peak > 0.005, 'sampler should play the asset');
  assert.ok(stillPlaying, 'voice should still be playing');
});

test('sampler transpose changes the playback rate', () => {
  const sr = 44100;
  const frames = sr * 0.5;
  const left = new Float32Array(frames);
  for (let i = 0; i < frames; i++) left[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
  const asset = new AudioAsset('sine', sr, left, left.slice());

  const render = (transpose) => {
    const voice = new SamplerVoice(sr);
    voice.load(asset);
    voice.setEnvelope(0, 0, 1, 0);
    voice.trigger(1, transpose);
    const block = makeSineBlock(4096, 0);
    voice.render(block);
    return analyze(block).dominantHz;
  };
  const normal = render(0);
  const up = render(12);
  assert.ok(Math.abs(normal - 440) < 15, `untransposed should be 440 Hz, got ${normal}`);
  assert.ok(Math.abs(up - 880) < 30, `one octave up should be 880 Hz, got ${up}`);
});

test('a sampler voice stops at the end of the asset', () => {
  const asset = new AudioAsset('short', 44100, new Float32Array(441).fill(0.5), new Float32Array(441).fill(0.5));
  const voice = new SamplerVoice(44100);
  voice.load(asset);
  voice.setEnvelope(0, 0, 1, 0);
  voice.trigger(1);
  let blocks = 0;
  while (voice.isPlaying && blocks < 50) {
    const block = makeBlock(128, 0);
    voice.render(block);
    blocks++;
  }
  assert.ok(blocks < 20, `short asset should finish quickly, took ${blocks} blocks`);
});
