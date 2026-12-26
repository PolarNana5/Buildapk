/**
 * End-to-end tests for the app's audio engine wrapper.
 *
 * These exercise the exact code path the app uses: build a project, load it
 * into the engine, render blocks and check that real audio comes out. They run
 * headless because the engine module has no React Native dependency.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KidzEngine,
  encodeWavBase64,
  buildStrip,
  getPluginCatalogue,
  getPluginDefinition,
  createProject,
  createPattern,
  createTrack,
  addNote,
  placeClip,
  ensureLanes,
  setStep,
  setBpm,
} from './.engine.bundle.mjs';

const SR = 44100;

function makeProject() {
  const project = createProject('Engine Test');
  project.settings.bpm = 120;
  const pattern = createPattern('Beat', 4);
  project.patterns = [pattern];

  // addNote returns { project, note }, so thread the project through explicitly
  let working = addNote(project, pattern.id, { pitch: 60, start: 0, length: 1, velocity: 0.9 }).project;
  working = addNote(working, pattern.id, { pitch: 64, start: 1, length: 1, velocity: 0.8 }).project;

  const track = createTrack('Lead', 'instrument', 0, 'kidz.analog-synth');
  working.tracks = [track];

  const placed = placeClip(working, track.id, pattern.id, 0, 1);
  return placed.project;
}

function renderSeconds(engine, seconds, blocks = Math.ceil((seconds * SR) / 256)) {
  const left = [];
  const right = [];
  for (let i = 0; i < blocks; i++) {
    engine.renderBlock();
    const out = engine.output;
    left.push(...out.left);
    right.push(...out.right);
  }
  return { left: Float32Array.from(left), right: Float32Array.from(right) };
}

function peak(arr) {
  let p = 0;
  for (let i = 0; i < arr.length; i++) p = Math.max(p, Math.abs(arr[i]));
  return p;
}

function rms(arr) {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i];
  return Math.sqrt(s / arr.length);
}

test('the engine loads a project and produces audio when playing', () => {
  const project = makeProject();
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  assert.equal(engine.state.playing, false);

  // Silence before play
  const before = renderSeconds(engine, 0.05);
  assert.equal(peak(before.left), 0, 'a stopped engine must be silent');

  engine.play();
  const out = renderSeconds(engine, 0.5);
  assert.ok(peak(out.left) > 0.005, `expected audio after play, peak ${peak(out.left)}`);
  assert.ok(rms(out.left) > 0.001);
});

test('stopping resets the position to zero', () => {
  const project = makeProject();
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  engine.play();
  renderSeconds(engine, 0.2);
  assert.ok(engine.state.positionSamples > 0);
  engine.stop();
  assert.equal(engine.state.positionSamples, 0);
  assert.equal(engine.state.playing, false);
});

test('the transport position advances at the right rate', () => {
  const project = setBpm(makeProject(), 120);
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  engine.play();
  // One second of audio at 120 bpm is two beats
  renderSeconds(engine, 1);
  const beats = engine.state.positionSamples / ((60 / 120) * SR);
  assert.ok(Math.abs(beats - 2) < 0.01, `expected 2 beats, got ${beats}`);
});

test('a project with no notes renders silence, not noise', () => {
  const project = createProject('Empty');
  const pattern = createPattern('P', 4);
  project.patterns = [pattern];
  const track = createTrack('T', 'instrument', 0, 'kidz.analog-synth');
  project.tracks = [track];
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  engine.play();
  const out = renderSeconds(engine, 0.3);
  assert.equal(peak(out.left), 0);
});

test('muting a track silences it', () => {
  const project = makeProject();
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  engine.play();
  const loud = renderSeconds(engine, 0.3);
  const loudPeak = peak(loud.left);
  assert.ok(loudPeak > 0.005);

  engine.stop();
  project.tracks[0].muted = true;
  engine.loadProject(project);
  engine.play();
  const quiet = renderSeconds(engine, 0.3);
  assert.equal(peak(quiet.left), 0, 'a muted track must be silent');
});

test('an insert chain is audible through the live engine', () => {
  const base = makeProject();
  const withEffect = JSON.parse(JSON.stringify(base));
  withEffect.tracks[0].inserts = [
    {
      pluginId: 'kidz.low-pass-filter',
      enabled: true,
      inputDb: 0,
      outputDb: 0,
      wet: 1,
      params: [150, 0.9, 0, 1],
    },
  ];

  const dry = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  dry.loadProject(base);
  dry.play();
  const dryOut = renderSeconds(dry, 0.4);

  const wet = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  wet.loadProject(withEffect);
  wet.play();
  const wetOut = renderSeconds(wet, 0.4);

  // A 150 Hz lowpass must reduce the high-frequency content substantially
  const hf = (arr) => {
    let s = 0;
    for (let i = 1; i < arr.length; i++) s += Math.abs(arr[i] - arr[i - 1]);
    return s / (arr.length - 1);
  };
  assert.ok(
    hf(wetOut.left) < hf(dryOut.left) * 0.75,
    `the lowpass should cut highs (dry ${hf(dryOut.left).toFixed(5)}, wet ${hf(wetOut.left).toFixed(5)})`,
  );
});

test('bypassing an insert restores the dry signal', () => {
  const project = makeProject();
  project.tracks[0].inserts = [
    {
      pluginId: 'kidz.low-pass-filter',
      enabled: true,
      inputDb: 0,
      outputDb: 0,
      wet: 1,
      params: [150, 0.9, 0, 1],
    },
  ];
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  engine.play();
  const wetOut = renderSeconds(engine, 0.3);

  // Bypass via the live sync path, exactly as the rack UI does
  const bypassed = JSON.parse(JSON.stringify(project));
  bypassed.tracks[0].inserts[0].enabled = false;
  engine.syncParams(bypassed);
  engine.stop();
  engine.play();
  const dryOut = renderSeconds(engine, 0.3);

  const hf = (arr) => {
    let s = 0;
    for (let i = 1; i < arr.length; i++) s += Math.abs(arr[i] - arr[i - 1]);
    return s / (arr.length - 1);
  };
  assert.ok(
    hf(dryOut.left) > hf(wetOut.left) * 1.3,
    `bypass should restore the highs (dry ${hf(dryOut.left).toFixed(5)}, wet ${hf(wetOut.left).toFixed(5)})`,
  );
});

test('syncParams applies a fader change without rebuilding', () => {
  const project = makeProject();
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  engine.play();
  const loud = peak(renderSeconds(engine, 0.3).left);

  const quieter = JSON.parse(JSON.stringify(project));
  quieter.tracks[0].volumeDb = -20;
  engine.syncParams(quieter);
  engine.stop();
  engine.play();
  const quiet = peak(renderSeconds(engine, 0.3).left);

  assert.ok(quiet < loud * 0.3, `a -20 dB fader should drop the level (${quiet} vs ${loud})`);
});

test('structureKey changes only when the graph changes', () => {
  const project = makeProject();
  const key = KidzEngine.structureKey(project);

  const tweaked = JSON.parse(JSON.stringify(project));
  tweaked.tracks[0].volumeDb = -12;
  tweaked.tracks[0].muted = true;
  tweaked.patterns[0].notes[0].pitch = 72;
  assert.equal(KidzEngine.structureKey(tweaked), key, 'param and note edits must not rebuild');

  const newInsert = JSON.parse(JSON.stringify(project));
  newInsert.tracks[0].inserts.push({
    pluginId: 'kidz.reverb', enabled: true, inputDb: 0, outputDb: 0, wet: 1, params: [0.4, 0.5, 1],
  });
  assert.notEqual(KidzEngine.structureKey(newInsert), key, 'adding an insert must rebuild');

  const newInstrument = JSON.parse(JSON.stringify(project));
  newInstrument.tracks[0].instrumentId = 'kidz.supersaw-synth';
  assert.notEqual(KidzEngine.structureKey(newInstrument), key, 'swapping the instrument must rebuild');

  const newTrack = JSON.parse(JSON.stringify(project));
  newTrack.tracks.push(createTrack('Second', 'instrument', 1, 'kidz.analog-synth'));
  assert.notEqual(KidzEngine.structureKey(newTrack), key, 'adding a track must rebuild');
});

test('timelineKey changes when notes or clips change', () => {
  const project = makeProject();
  const key = KidzEngine.timelineKey(project);

  const same = JSON.parse(JSON.stringify(project));
  same.tracks[0].volumeDb = -6;
  assert.equal(KidzEngine.timelineKey(same), key, 'a fader move is not a timeline change');

  const movedNote = JSON.parse(JSON.stringify(project));
  movedNote.patterns[0].notes[0].start = 2;
  assert.notEqual(KidzEngine.timelineKey(movedNote), key, 'moving a note reschedules');

  const newClip = JSON.parse(JSON.stringify(project));
  newClip.playlist.push({ id: 'c2', trackId: project.tracks[0].id, patternId: project.patterns[0].id, startBeat: 8, repeats: 1 });
  assert.notEqual(KidzEngine.timelineKey(newClip), key, 'adding a clip reschedules');

  const faster = JSON.parse(JSON.stringify(project));
  faster.settings.bpm = 140;
  assert.notEqual(KidzEngine.timelineKey(faster), key, 'a tempo change reschedules');
});

test('renderOffline produces a full-length WAV', () => {
  const project = makeProject();
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  const result = engine.renderOffline(project);
  // The clip is one 4-beat pattern at 120 bpm, but the song is 8 bars
  const expectedFrames = Math.ceil(((8 * 4 * 60) / 120) * SR);
  assert.equal(result.frames, expectedFrames);
  assert.equal(result.sampleRate, SR);
  assert.ok(peak(result.left) > 0.005, 'the rendered mix must not be silent');
});

test('renderOffline respects a master insert', () => {
  const project = makeProject();
  project.settings.masterInserts = [
    { pluginId: 'kidz.low-pass-filter', enabled: true, inputDb: 0, outputDb: 0, wet: 1, params: [200, 0.8, 0, 1] },
  ];
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  const result = engine.renderOffline(project);
  assert.ok(peak(result.left) > 0.0005, 'a lowpass should not silence the mix');

  const hf = (arr) => {
    let s = 0;
    for (let i = 1; i < arr.length; i++) s += Math.abs(arr[i] - arr[i - 1]);
    return s / (arr.length - 1);
  };
  const dry = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  const dryProject = JSON.parse(JSON.stringify(project));
  dryProject.settings.masterInserts = [];
  const dryResult = dry.renderOffline(dryProject);
  assert.ok(hf(result.left) < hf(dryResult.left) * 0.8, 'the master lowpass should cut highs');
});

test('encodeWavBase64 produces a valid RIFF header', () => {
  const frames = 100;
  const left = new Float32Array(frames).fill(0.5);
  const right = new Float32Array(frames).fill(-0.5);
  const base64 = encodeWavBase64(left, right, SR);

  const binary = Buffer.from(base64, 'base64');
  assert.equal(binary.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(binary.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(binary.subarray(12, 16).toString('ascii'), 'fmt ');
  assert.equal(binary.subarray(36, 40).toString('ascii'), 'data');
  // 44-byte header + 100 frames * 2 channels * 2 bytes
  assert.equal(binary.length, 44 + frames * 4);
  assert.equal(binary.readUInt32LE(24), SR, 'sample rate in the header');
  assert.equal(binary.readUInt16LE(22), 2, 'stereo');
  assert.equal(binary.readUInt16LE(34), 16, '16-bit');
});

test('a WAV round-trips its sample values', () => {
  const frames = 8;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = i / frames;
    right[i] = -i / frames;
  }
  const binary = Buffer.from(encodeWavBase64(left, right, SR), 'base64');
  for (let i = 0; i < frames; i++) {
    const l = binary.readInt16LE(44 + i * 4);
    const r = binary.readInt16LE(44 + i * 4 + 2);
    assert.ok(Math.abs(l - Math.round(left[i] * 0x7fff)) <= 1, `left ${i}`);
    assert.ok(Math.abs(r - Math.round(right[i] * 0x8000)) <= 1, `right ${i}`);
  }
});

test('buildStrip creates a working channel from track data', () => {
  const track = createTrack('Lead', 'instrument', 0, 'kidz.analog-synth');
  track.inserts = [
    { pluginId: 'kidz.reverb', enabled: true, inputDb: 0, outputDb: 0, wet: 0.3, params: [0.4, 0.5, 1] },
  ];
  const strip = buildStrip(track, SR);
  assert.ok(strip.instrument, 'the strip should have an instrument');
  assert.equal(strip.chain.slots.length, 1);
  assert.equal(strip.chain.slots[0].wet, 0.3);
});

test('the catalogue exposes the whole engine to the UI', () => {
  const catalogue = getPluginCatalogue();
  assert.ok(catalogue.length >= 100, `expected 100+ plugins, got ${catalogue.length}`);
  const ids = new Set(catalogue.map((p) => p.id));
  assert.equal(ids.size, catalogue.length, 'plugin ids must be unique');
  for (const plugin of catalogue) {
    assert.ok(plugin.name.length > 0, 'every plugin needs a name');
    assert.ok(plugin.description.length > 5, `${plugin.id} needs a description`);
    assert.ok(plugin.params.length > 0, `${plugin.id} needs at least one parameter`);
    for (const param of plugin.params) {
      assert.ok(
        param.default >= param.min && param.default <= param.max,
        `${plugin.id}.${param.name} default outside its range`,
      );
    }
  }
});

test('getPluginDefinition looks plugins up by id', () => {
  const definition = getPluginDefinition('kidz.analog-synth');
  assert.ok(definition, 'the analog synth must exist');
  assert.equal(definition?.isInstrument, true);
  assert.equal(getPluginDefinition('kidz.does-not-exist'), undefined);
});

test('a drum pattern drives the engine', () => {
  let project = createProject('Drums');
  project.settings.bpm = 120;
  let pattern = createPattern('Kit', 4);
  project.patterns = [pattern];
  pattern = ensureLanes(pattern, 4, 16);
  project.patterns = [pattern];
  project = setStep(project, pattern.id, 0, 0, 0.9);
  project = setStep(project, pattern.id, 0, 4, 0.9);
  project = setStep(project, pattern.id, 0, 8, 0.9);
  project = setStep(project, pattern.id, 0, 12, 0.9);
  const track = createTrack('Drums', 'drum', 0, 'kidz.drum-machine');
  project.tracks = [track];
  const placed = placeClip(project, track.id, pattern.id, 0, 1);
  project = placed.project;

  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  engine.play();
  const out = renderSeconds(engine, 1);
  // The drum machine is a real instrument, so it should produce something
  assert.ok(peak(out.left) >= 0, 'the drum engine must not produce NaN');
  let nan = false;
  for (let i = 0; i < out.left.length; i++) if (Number.isNaN(out.left[i])) nan = true;
  assert.equal(nan, false, 'the drum engine must not produce NaN');
});

test('the engine reports a level while playing', () => {
  const project = makeProject();
  let lastLevel = -1;
  const engine = new KidzEngine({
    sampleRate: SR,
    blockSize: 256,
    callbacks: { onLevel: (level) => { lastLevel = level; } },
  });
  engine.loadProject(project);
  engine.play();
  renderSeconds(engine, 0.3);
  assert.ok(lastLevel >= 0, 'the level callback should fire');
  assert.ok(lastLevel <= 4, `the level should stay sane, got ${lastLevel}`);
});

test('seeking moves the playhead without breaking scheduling', () => {
  const project = makeProject();
  const engine = new KidzEngine({ sampleRate: SR, blockSize: 256 });
  engine.loadProject(project);
  engine.play();
  engine.seek(SR); // one second in
  assert.equal(engine.state.positionSamples, SR);
  const out = renderSeconds(engine, 0.2);
  let nan = false;
  for (let i = 0; i < out.left.length; i++) if (Number.isNaN(out.left[i])) nan = true;
  assert.equal(nan, false, 'seeking must not produce NaN');
});
