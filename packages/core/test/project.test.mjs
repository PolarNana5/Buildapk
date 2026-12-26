import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createProject,
  createPattern,
  createTrack,
  noteToMidi,
  midiToNote,
  midiToName,
  beatsPerBar,
  secondsPerBeat,
  snapBeat,
  applySwing,
  quantizePattern,
  humanizePattern,
  transposePattern,
  scalePatternTiming,
  patternLength,
  songLength,
  trackNotesOnTimeline,
  buildChord,
  snapToScale,
  isInScale,
  serializeProject,
  deserializeProject,
  normalizeProject,
  SCALES,
  CHORDS,
} from '../dist/index.js';

test('MIDI conversion round-trips', () => {
  assert.equal(noteToMidi('C', 4), 60);
  assert.equal(noteToMidi('A', 4), 69);
  assert.equal(noteToMidi('C#', 3), 49);
  assert.deepEqual(midiToNote(60), { name: 'C', octave: 4 });
  assert.deepEqual(midiToNote(69), { name: 'A', octave: 4 });
  assert.equal(midiToName(60), 'C4');
  assert.equal(midiToName(61), 'C#4');
  for (let midi = 0; midi < 128; midi++) {
    const { name, octave } = midiToNote(midi);
    assert.equal(noteToMidi(name, octave), midi, `round-trip failed for ${midi}`);
  }
});

test('time signature helpers are correct', () => {
  assert.equal(beatsPerBar(4, 4), 4);
  assert.equal(beatsPerBar(3, 4), 3);
  assert.equal(beatsPerBar(6, 8), 3);
  assert.equal(beatsPerBar(7, 8), 3.5);
  assert.equal(beatsPerBar(12, 8), 6);
  assert.equal(secondsPerBeat(120), 0.5);
  assert.equal(secondsPerBeat(140), 60 / 140);
});

test('snapBeat lands on the grid', () => {
  assert.equal(snapBeat(0.3, 0.25), 0.25);
  assert.equal(snapBeat(0.4, 0.25), 0.5);
  assert.equal(snapBeat(0.13, 0.25), 0.25);
  assert.equal(snapBeat(2.0, 0.5), 2);
  assert.equal(snapBeat(1.7, 0), 1.7, 'a zero grid must not move the position');
});

test('swing only shifts the off-beat half of each pair', () => {
  // With a 0.25 grid the pair is 0.5 wide: positions 0 and 0.25 form a pair,
  // so 0.25 is the off-beat and gets pushed later.
  assert.equal(applySwing(0, 0.25, 0.5), 0, 'the first half of a pair never moves');
  const swung = applySwing(0.25, 0.25, 0.5);
  assert.ok(swung > 0.25, `off-beat should move later, got ${swung}`);
  assert.ok(swung < 0.5, 'swing must not cross the next pair');
  const half = applySwing(0.25, 0.25, 0.5);
  const full = applySwing(0.25, 0.25, 1);
  assert.ok(full > half, 'more swing shifts further');
  assert.equal(applySwing(0.25, 0.25, 0), 0.25, 'zero swing is a no-op');
  assert.equal(applySwing(0.5, 0.25, 0.5), 0.5, 'the next pair starts on the grid');
});

test('quantizePattern moves notes onto the grid', () => {
  const pattern = createPattern('P', 4);
  pattern.notes = [
    { id: 'a', pitch: 60, start: 0.31, length: 0.5, velocity: 0.8 },
    { id: 'b', pitch: 64, start: 1.44, length: 0.5, velocity: 0.8 },
  ];
  const quantized = quantizePattern(pattern, 0.25);
  assert.equal(quantized.notes[0].start, 0.25);
  assert.equal(quantized.notes[1].start, 1.5);
  // The original is untouched
  assert.equal(pattern.notes[0].start, 0.31);
});

test('humanizePattern varies timing and velocity but keeps pitches', () => {
  const pattern = createPattern('P', 4);
  pattern.notes = Array.from({ length: 20 }, (_, i) => ({
    id: `n${i}`,
    pitch: 60 + i,
    start: i * 0.25,
    length: 0.2,
    velocity: 0.8,
  }));
  const human = humanizePattern(pattern, 0.05, 0.1);
  assert.equal(human.notes.length, 20);
  let changed = 0;
  for (let i = 0; i < 20; i++) {
    assert.equal(human.notes[i].pitch, pattern.notes[i].pitch);
    if (Math.abs(human.notes[i].start - pattern.notes[i].start) > 1e-9) changed++;
    assert.ok(human.notes[i].velocity >= 0.05 && human.notes[i].velocity <= 1);
  }
  assert.ok(changed > 10, 'most notes should have moved');
});

test('transposePattern clamps to the MIDI range', () => {
  const pattern = createPattern('P', 4);
  pattern.notes = [
    { id: 'a', pitch: 60, start: 0, length: 1, velocity: 0.8 },
    { id: 'b', pitch: 127, start: 1, length: 1, velocity: 0.8 },
    { id: 'c', pitch: 0, start: 2, length: 1, velocity: 0.8 },
  ];
  const up = transposePattern(pattern, 12);
  assert.equal(up.notes[0].pitch, 72);
  assert.equal(up.notes[1].pitch, 127, 'must clamp at the top');
  const down = transposePattern(pattern, -12);
  assert.equal(down.notes[0].pitch, 48);
  assert.equal(down.notes[2].pitch, 0, 'must clamp at the bottom');
});

test('scalePatternTiming scales positions and lengths together', () => {
  const pattern = createPattern('P', 4);
  pattern.notes = [{ id: 'a', pitch: 60, start: 1, length: 2, velocity: 0.8 }];
  const doubled = scalePatternTiming(pattern, 2);
  assert.equal(doubled.lengthBeats, 8);
  assert.equal(doubled.notes[0].start, 2);
  assert.equal(doubled.notes[0].length, 4);
});

test('patternLength accounts for notes that overrun', () => {
  const pattern = createPattern('P', 4);
  assert.equal(patternLength(pattern), 4);
  pattern.notes = [
    { id: 'a', pitch: 60, start: 3, length: 1, velocity: 0.8 },
    { id: 'b', pitch: 62, start: 5, length: 0.5, velocity: 0.8 },
  ];
  assert.equal(patternLength(pattern), 5.5);
});

test('songLength follows the playlist', () => {
  const project = createProject('Test');
  project.lengthBars = 8;
  assert.equal(songLength(project), 32);

  const pattern = createPattern('P', 4);
  project.patterns = [pattern];
  const track = createTrack('T', 'instrument', 0, 'kidz.analog-synth');
  project.tracks = [track];
  project.playlist = [{ id: 'c1', trackId: track.id, patternId: pattern.id, startBeat: 40, repeats: 2 }];
  // 40 + 4*2 = 48, which is longer than the 32 bars of the default length
  assert.equal(songLength(project), 48);
});

test('trackNotesOnTimeline flattens repeats in order', () => {
  const project = createProject('Test');
  const pattern = createPattern('P', 4);
  pattern.notes = [
    { id: 'a', pitch: 60, start: 0, length: 1, velocity: 0.8 },
    { id: 'b', pitch: 64, start: 2, length: 1, velocity: 0.8 },
    { id: 'c', pitch: 67, start: 3, length: 1, velocity: 0.8, muted: true },
  ];
  project.patterns = [pattern];
  const track = createTrack('T', 'instrument', 0, 'kidz.analog-synth');
  project.tracks = [track];
  project.playlist = [{ id: 'c1', trackId: track.id, patternId: pattern.id, startBeat: 0, repeats: 3 }];

  const notes = trackNotesOnTimeline(project, track.id);
  assert.equal(notes.length, 6, 'two notes times three repeats, the muted one excluded');
  assert.equal(notes[0].beat, 0);
  assert.equal(notes[1].beat, 2);
  assert.equal(notes[2].beat, 4, 'the second repeat starts one pattern length later');
  assert.equal(notes[5].beat, 10);
  for (let i = 1; i < notes.length; i++) {
    assert.ok(notes[i].beat >= notes[i - 1].beat, 'the list must be sorted');
  }
});

test('chords and scales build the expected pitches', () => {
  assert.deepEqual(buildChord(60, 'major'), [60, 64, 67]);
  assert.deepEqual(buildChord(60, 'minor'), [60, 63, 67]);
  assert.deepEqual(buildChord(60, 'dim'), [60, 63, 66]);
  assert.deepEqual(buildChord(60, 'major 7'), [60, 64, 67, 71]);
  assert.deepEqual(buildChord(60, 'minor 7'), [60, 63, 67, 70]);
  assert.deepEqual(buildChord(60, 'dominant 7'), [60, 64, 67, 70]);
  assert.deepEqual(buildChord(60, 'sus4'), [60, 65, 67]);
  assert.equal(buildChord(60, 'unknown').length, 3, 'an unknown quality falls back to major');

  assert.ok(isInScale(60, 60, 'major'));
  assert.ok(isInScale(61, 60, 'chromatic'));
  assert.ok(!isInScale(61, 60, 'major'));
  assert.ok(isInScale(63, 60, 'natural minor'));
  assert.ok(!isInScale(64, 60, 'natural minor'));

  assert.equal(snapToScale(61, 60, 'major'), 60, '61 is closer to C than to D');
  assert.equal(snapToScale(63, 60, 'major'), 62, '63 is a tie and rounds down to D');
  assert.equal(snapToScale(69, 60, 'major'), 69, 'an exact scale note stays put');
  assert.equal(snapToScale(70, 60, 'major'), 69, '70 is a tie between A and B and rounds down');
  assert.equal(snapToScale(62, 60, 'major'), 62, 'an exact scale note is unchanged');
  assert.equal(snapToScale(59, 60, 'major'), 59, '59 is B, already in the scale');
  assert.equal(snapToScale(58, 60, 'major'), 57, '58 is A# and rounds down to A');
  assert.equal(snapToScale(63, 60, 'natural minor'), 63, 'the minor third is already in the scale');
  assert.equal(snapToScale(64, 60, 'natural minor'), 63, '64 is a tie and rounds down to the minor third');
});

test('every scale and chord definition is well formed', () => {
  for (const [name, intervals] of Object.entries(SCALES)) {
    assert.ok(intervals.length >= 5, `${name} has too few notes`);
    assert.equal(intervals[0], 0, `${name} must start on the root`);
    for (let i = 1; i < intervals.length; i++) {
      assert.ok(intervals[i] > intervals[i - 1], `${name} intervals must ascend`);
      assert.ok(intervals[i] < 12, `${name} intervals must stay inside an octave`);
    }
  }
  for (const [name, intervals] of Object.entries(CHORDS)) {
    assert.ok(intervals.length >= 3, `${name} has too few notes`);
    assert.equal(intervals[0], 0, `${name} must start on the root`);
    for (let i = 1; i < intervals.length; i++) {
      assert.ok(intervals[i] > intervals[i - 1], `${name} intervals must ascend`);
    }
  }
});

test('a project serialises and deserialises without loss', () => {
  const project = createProject('My Song', 'user-1');
  project.lengthBars = 16;
  project.settings.bpm = 174;
  const pattern = createPattern('Beat', 4, '#ff0000');
  pattern.notes = [
    { id: 'n1', pitch: 60, start: 0, length: 1, velocity: 0.9 },
    { id: 'n2', pitch: 67, start: 2, length: 0.5, velocity: 0.6, humanize: 0.1 },
  ];
  project.patterns = [pattern];
  const track = createTrack('Lead', 'instrument', 0, 'kidz.analog-synth');
  track.patternIds = [pattern.id];
  project.tracks = [track];
  project.playlist = [{ id: 'c1', trackId: track.id, patternId: pattern.id, startBeat: 4, repeats: 2 }];

  const json = serializeProject(project);
  const restored = deserializeProject(json);

  assert.equal(restored.name, 'My Song');
  assert.equal(restored.settings.bpm, 174);
  assert.equal(restored.lengthBars, 16);
  assert.equal(restored.patterns.length, 1);
  assert.equal(restored.patterns[0].notes.length, 2);
  assert.equal(restored.patterns[0].notes[1].humanize, 0.1);
  assert.equal(restored.tracks[0].instrumentId, 'kidz.analog-synth');
  assert.equal(restored.playlist[0].repeats, 2);
});

test('normalizeProject fills in missing fields from an older save', () => {
  const partial = JSON.parse(`{
    "id": "p1", "name": "Old", "ownerId": "u1",
    "tracks": [{ "id": "t1", "name": "T", "kind": "instrument" }],
    "patterns": [{ "id": "pt1", "name": "P" }]
  }`);
  const project = normalizeProject(partial);
  assert.equal(project.settings.bpm, 140, 'settings fall back to the defaults');
  assert.equal(project.settings.timeSignatureNumerator, 4);
  assert.deepEqual(project.tracks[0].inserts, []);
  assert.deepEqual(project.tracks[0].patternIds, []);
  assert.deepEqual(project.patterns[0].notes, []);
  assert.deepEqual(project.patterns[0].lanes, []);
  assert.deepEqual(project.playlist, []);
  assert.equal(project.lengthBars, 8);
});

test('a fresh project has sane defaults', () => {
  const project = createProject('New');
  assert.equal(project.settings.bpm, 140);
  assert.equal(project.settings.timeSignatureNumerator, 4);
  assert.equal(project.settings.timeSignatureDenominator, 4);
  assert.equal(project.settings.swing, 0);
  assert.equal(project.settings.snap, 0.25);
  assert.equal(project.settings.metronome, true);
  assert.equal(project.settings.loop, true);
  assert.equal(project.lengthBars, 8);
  assert.equal(project.tracks.length, 0);
  assert.equal(project.patterns.length, 0);
  assert.ok(project.id.startsWith('proj-'));
  assert.ok(!Number.isNaN(Date.parse(project.createdAt)));
});

test('createId produces unique ids', () => {
  const ids = new Set();
  for (let i = 0; i < 1000; i++) ids.add(createProject('x').id);
  assert.equal(ids.size, 1000, 'ids must not collide within a session');
});
