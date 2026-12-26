import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Scheduler,
  flattenProject,
  applySwingToBeats,
  toSamples,
  blockEvents,
  countNotes,
  countHits,
  overrunningNotes,
  orphanClips,
  createProject,
  createPattern,
  createTrack,
  ensureLanes,
  setStep,
  addNote,
  placeClip,
  beatsPerBar,
} from '../dist/index.js';

function makeScheduler(sampleRate = 44100, blockSize = 256) {
  const s = new Scheduler({ sampleRate, blockSize });
  s.setTempo(120);
  return s;
}

test('tempo and time signature drive the timing maths', () => {
  const s = makeScheduler();
  assert.equal(s.samplesPerBeat, 22050, '120 bpm at 44.1 kHz');
  assert.equal(s.samplesPerBar, 88200, 'four beats per bar');
  s.setTempo(60);
  assert.equal(s.samplesPerBeat, 44100);
  s.setTimeSignature(3, 4);
  assert.equal(s.beatsPerBarValue, 3);
  assert.equal(s.samplesPerBar, 132300);
  s.setTimeSignature(6, 8);
  assert.equal(s.beatsPerBarValue, 3);
});

test('tempo and signature are clamped to sane ranges', () => {
  const s = makeScheduler();
  s.setTempo(9999);
  assert.equal(s.samplesPerBeat, (60 / 400) * 44100);
  s.setTempo(1);
  assert.equal(s.samplesPerBeat, (60 / 20) * 44100);
  s.setTimeSignature(0, 4);
  assert.equal(s.beatsPerBarValue, 1);
  s.setTimeSignature(4, 0);
  assert.equal(s.beatsPerBarValue, 16);
});

test('the transport advances and reports musical position', () => {
  const s = makeScheduler();
  s.start();
  assert.equal(s.isPlaying, true);
  s.advance(256);
  assert.equal(s.positionSamples, 256);
  s.seekToBeat(2);
  assert.equal(s.positionBeats, 2);
  assert.equal(s.positionSamples, 44100);
  s.seek(-100);
  assert.equal(s.positionSamples, 0, 'the position never goes negative');
});

test('stop resets the transport to the beginning', () => {
  const s = makeScheduler();
  s.start();
  s.advance(44100);
  s.stop();
  assert.equal(s.isPlaying, false);
  assert.equal(s.positionSamples, 0);
});

test('pause keeps the position', () => {
  const s = makeScheduler();
  s.start();
  s.advance(1000);
  s.pause();
  assert.equal(s.isPlaying, false);
  assert.equal(s.positionSamples, 1000);
});

test('formatPosition reads bars.beats.ticks', () => {
  const s = makeScheduler();
  s.seekToBeat(0);
  assert.equal(s.formatPosition(), '1.1.000');
  s.seekToBeat(1);
  assert.equal(s.formatPosition(), '1.2.000');
  s.seekToBeat(4);
  assert.equal(s.formatPosition(), '2.1.000');
  s.seekToBeat(5.5);
  const text = s.formatPosition();
  assert.ok(text.startsWith('2.2.'), `expected bar 2 beat 2, got ${text}`);
});

test('forEachBeatBoundary reports every beat crossed in a block', () => {
  const s = makeScheduler();
  // Start mid-beat so the block contains exactly one interior boundary
  s.seek(1000);
  const ticks = [];
  s.forEachBeatBoundary(22050, (t) => ticks.push(t));
  assert.equal(ticks.length, 1, 'one beat boundary inside one beat of audio');
  assert.equal(ticks[0].sample, 22050 - 1000, 'measured from the block start');
  assert.equal(ticks[0].beat, 1);
  assert.equal(ticks[0].bar, 0);
  assert.equal(ticks[0].beatInBar, 1);
  assert.equal(ticks[0].onBeat, true);
  assert.equal(ticks[0].onBar, false);
});

test('a boundary exactly at the block start is reported', () => {
  const s = makeScheduler();
  s.seekToBeat(0);
  const ticks = [];
  s.forEachBeatBoundary(22050, (t) => ticks.push(t));
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].sample, 0, 'the playhead starts on the downbeat');
  assert.equal(ticks[0].beat, 0);
  assert.equal(ticks[0].onBar, true);
});

test('forEachBeatBoundary flags the bar line', () => {
  const s = makeScheduler();
  s.seekToBeat(0);
  const ticks = [];
  s.forEachBeatBoundary(88200, (t) => ticks.push(t));
  assert.equal(ticks.length, 4, 'one boundary per beat in a 4/4 bar');
  assert.equal(ticks[0].onBar, true, 'the first beat is the downbeat');
  assert.equal(ticks[0].bar, 0);
  assert.ok(ticks.slice(1).every((t) => !t.onBar), 'only the downbeat is a bar line');
  assert.deepEqual(ticks.map((t) => t.beatInBar), [0, 1, 2, 3]);

  // The next bar's downbeat appears once the transport crosses it
  s.seekToBeat(4);
  const nextBar = [];
  s.forEachBeatBoundary(22050, (t) => nextBar.push(t));
  assert.equal(nextBar[0].onBar, true);
  assert.equal(nextBar[0].bar, 1);
});

test('forEachBeatBoundary supports subdivisions for a metronome', () => {
  const s = makeScheduler();
  s.seek(1000);
  const ticks = [];
  s.forEachBeatBoundary(22050, (t) => ticks.push(t), 4);
  assert.equal(ticks.length, 4, 'four sixteenth boundaries per beat');
  const step = 22050 / 4;
  for (let i = 0; i < 4; i++) {
    assert.ok(
      Math.abs(ticks[i].sample - (step - 1000 + i * step)) < 2,
      `boundary ${i} should be at ${step - 1000 + i * step}, got ${ticks[i].sample}`,
    );
  }
});

test('forEachBeatBoundary starts mid-block correctly', () => {
  const s = makeScheduler();
  s.seek(1000); // partway into the first beat
  const ticks = [];
  s.forEachBeatBoundary(22050, (t) => ticks.push(t));
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].sample, 22050 - 1000, 'the boundary is measured from the block start');
});

test('flattenProject turns a playlist into chronological notes', () => {
  const project = createProject('Test');
  project.settings.bpm = 120;
  const pattern = createPattern('P', 4);
  project.patterns = [pattern];
  let withNotes = addNote(project, pattern.id, { pitch: 60, start: 0, length: 1 });
  withNotes = addNote(withNotes.project, pattern.id, { pitch: 64, start: 2, length: 1 });
  const track = createTrack('T', 'instrument', 0, 'kidz.analog-synth');
  withNotes.project.tracks = [track];
  const { project: placed } = placeClip(withNotes.project, track.id, pattern.id, 2, 2);

  const flat = flattenProject(placed);
  assert.equal(flat.notes.length, 4, 'two notes times two repeats');
  assert.equal(flat.notes[0].startSample, 8, 'bar 2 is beat 8');
  assert.equal(flat.notes[1].startSample, 10);
  assert.equal(flat.notes[2].startSample, 12, 'the second repeat starts one pattern later');
  assert.equal(flat.notes[0].trackId, track.id);
  assert.equal(flat.totalBeats, 32, 'eight bars of 4/4');
});

test('flattenProject skips muted notes and orphan clips', () => {
  const project = createProject('Test');
  const pattern = createPattern('P', 4);
  project.patterns = [pattern];
  let next = addNote(project, pattern.id, { pitch: 60, start: 0, length: 1 }).project;
  next = {
    ...next,
    patterns: next.patterns.map((p) => ({
      ...p,
      notes: p.notes.map((n) => ({ ...n, muted: true })),
    })),
  };
  const track = createTrack('T', 'instrument', 0, 'kidz.analog-synth');
  next.tracks = [track];
  const { project: placed } = placeClip(next, track.id, pattern.id, 0);
  const flat = flattenProject(placed);
  assert.equal(flat.notes.length, 0, 'muted notes are not scheduled');

  const orphan = {
    ...placed,
    playlist: [{ id: 'x', trackId: 'gone', patternId: 'gone', startBeat: 0, repeats: 1 }],
  };
  assert.equal(flattenProject(orphan).notes.length, 0);
});

test('flattenProject schedules drum hits from the lanes', () => {
  const project = createProject('Test');
  const pattern = ensureLanes(createPattern('Drums', 4), 2, 16);
  project.patterns = [pattern];
  const track = createTrack('Drums', 'drum', 0, 'kidz.drum-machine');
  project.tracks = [track];
  let next = project;
  next = setStep(next, pattern.id, 0, 0, 0.9);
  next = setStep(next, pattern.id, 1, 4, 0.7);
  const { project: placed } = placeClip(next, track.id, pattern.id, 0, 2);

  const flat = flattenProject(placed);
  assert.equal(flat.hits.length, 4, 'two hits times two repeats');
  assert.equal(flat.hits[0].kitIndex, 0);
  assert.equal(flat.hits[0].startSample, 0);
  assert.equal(flat.hits[1].kitIndex, 1);
  assert.equal(flat.hits[1].startSample, 1, 'step 4 of 16 in a 4-beat pattern is beat 1');
  assert.equal(flat.hits[2].startSample, 4, 'the second repeat starts at beat 4');
});

test('flattenProject respects per-step offset and length', () => {
  const project = createProject('Test');
  let pattern = ensureLanes(createPattern('Drums', 4), 1, 16);
  pattern = {
    ...pattern,
    lanes: pattern.lanes.map((l, i) =>
      i === 0
        ? { ...l, steps: l.steps.map((s, si) => (si === 0 ? { velocity: 0.9, offset: 0.25, length: 0.5 } : s)) }
        : l,
    ),
  };
  project.patterns = [pattern];
  const track = createTrack('Drums', 'drum', 0, 'kidz.drum-machine');
  project.tracks = [track];
  const { project: placed } = placeClip(project, track.id, pattern.id, 0, 1);

  const flat = flattenProject(placed);
  assert.equal(flat.hits.length, 1);
  assert.ok(flat.hits[0].startSample > 0, 'the offset pushes the hit later');
  assert.ok(flat.hits[0].endSample > flat.hits[0].startSample);
  assert.ok(flat.hits[0].endSample - flat.hits[0].startSample < 0.3, 'the length shortens the hit');
});

test('swing shifts off-beat hits later', () => {
  const project = createProject('Test');
  project.settings.swing = 0.5;
  project.settings.snap = 0.25;
  let pattern = ensureLanes(createPattern('Drums', 4), 1, 16);
  pattern = {
    ...pattern,
    lanes: pattern.lanes.map((l, i) =>
      i === 0 ? { ...l, steps: l.steps.map((s, si) => (si === 1 ? { velocity: 0.9 } : s)) } : l,
    ),
  };
  project.patterns = [pattern];
  const track = createTrack('Drums', 'drum', 0, 'kidz.drum-machine');
  project.tracks = [track];
  const { project: placed } = placeClip(project, track.id, pattern.id, 0, 1);

  const flat = flattenProject(placed);
  const straight = flattenProject(placed, { swing: 0 });
  assert.ok(
    flat.hits[0].startSample > straight.hits[0].startSample,
    `swing should delay the off-beat (${flat.hits[0].startSample} vs ${straight.hits[0].startSample})`,
  );
});

test('applySwingToBeats matches the project model rule', () => {
  assert.equal(applySwingToBeats(0, 0.25, 0.5), 0);
  assert.ok(applySwingToBeats(0.25, 0.25, 0.5) > 0.25);
  assert.equal(applySwingToBeats(0.25, 0.25, 0), 0.25);
  assert.equal(applySwingToBeats(0.25, 0, 0.5), 0.25, 'a zero grid is a no-op');
});

test('toSamples converts beats to sample positions at any rate', () => {
  const notes = [
    { startSample: 1, endSample: 2, pitch: 60, velocity: 0.8, trackId: 't', patternId: 'p', noteId: 'n' },
  ];
  const hits = [
    { startSample: 0.5, endSample: 0.75, kitIndex: 0, velocity: 0.9, trackId: 't', laneIndex: 0 },
  ];
  const at44100 = toSamples(notes, hits, 120, 44100);
  assert.equal(at44100.notes[0].startSample, 22050);
  assert.equal(at44100.hits[0].startSample, 11025);

  const at48000 = toSamples(notes, hits, 120, 48000);
  assert.equal(at48000.notes[0].startSample, 24000);
});

test('blockEvents splits a timeline into per-block chunks', () => {
  const notes = [
    { startSample: 0, endSample: 100, pitch: 60, velocity: 0.8, trackId: 't', patternId: 'p', noteId: 'a' },
    { startSample: 300, endSample: 500, pitch: 62, velocity: 0.8, trackId: 't', patternId: 'p', noteId: 'b' },
  ];
  const hits = [
    { startSample: 400, endSample: 450, kitIndex: 0, velocity: 0.9, trackId: 't', laneIndex: 0 },
  ];
  const state = { noteCursor: 0, offCursor: 0, hitCursor: 0 };

  const first = blockEvents(notes, hits, 0, 256, state);
  assert.equal(first.noteOns.length, 1);
  assert.equal(first.noteOns[0].sample, 0);
  assert.equal(first.noteOffs.length, 1, 'the first note ends inside this block');
  assert.equal(first.noteOffs[0].sample, 100);
  assert.equal(first.hits.length, 0);

  const second = blockEvents(notes, hits, 256, 256, state);
  assert.equal(second.noteOns.length, 1);
  assert.equal(second.noteOns[0].sample, 44, '300 - 256');
  assert.equal(second.hits.length, 1);
  assert.equal(second.hits[0].sample, 144, '400 - 256');
});

test('countNotes and countHits summarise a pattern', () => {
  const project = createProject('Test');
  let pattern = ensureLanes(createPattern('P', 4), 2, 16);
  project.patterns = [pattern];
  pattern = createPattern('P2', 4);
  pattern.notes = [
    { id: 'a', pitch: 60, start: 0, length: 1, velocity: 0.8 },
    { id: 'b', pitch: 62, start: 1, length: 1, velocity: 0.8 },
  ];
  pattern.lanes = [
    { kitIndex: 0, steps: [{ velocity: 0.9 }, { velocity: 0 }, { velocity: 0.5 }] },
    { kitIndex: 1, steps: [{ velocity: 0 }, { velocity: 0.8 }] },
  ];
  assert.equal(countNotes(pattern), 2);
  assert.equal(countHits(pattern), 3);
});

test('overrunningNotes and orphanClips find problems', () => {
  const pattern = createPattern('P', 4);
  pattern.notes = [
    { id: 'a', pitch: 60, start: 0, length: 1, velocity: 0.8 },
    { id: 'b', pitch: 62, start: 3.5, length: 2, velocity: 0.8 },
  ];
  const overrunning = overrunningNotes(pattern);
  assert.equal(overrunning.length, 1);
  assert.equal(overrunning[0].id, 'b');

  const project = createProject('Test');
  project.playlist = [
    { id: 'c1', trackId: 't', patternId: 'p', startBeat: 0, repeats: 1 },
    { id: 'c2', trackId: 't', patternId: 'p', startBeat: 4, repeats: 1 },
  ];
  assert.equal(orphanClips(project).length, 2, 'neither the track nor the pattern exists');
});

test('a scheduler at 48 kHz scales every timing value', () => {
  const at48 = new Scheduler({ sampleRate: 48000, blockSize: 256 });
  at48.setTempo(120);
  assert.equal(at48.samplesPerBeat, 24000);
  assert.equal(at48.samplesPerBar, 96000);
});

test('beatsPerBar is consistent with the scheduler', () => {
  for (const [num, den] of [[4, 4], [3, 4], [6, 8], [7, 8], [5, 4], [12, 8]]) {
    const s = makeScheduler();
    s.setTimeSignature(num, den);
    assert.equal(s.beatsPerBarValue, beatsPerBar(num, den), `${num}/${den}`);
  }
});
