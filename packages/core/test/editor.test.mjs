import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createProject,
  createPattern,
  createTrack,
  History,
  snapshot,
  addPattern,
  removePattern,
  duplicatePattern,
  addNote,
  updateNote,
  removeNote,
  moveNote,
  resizeNote,
  notesInRect,
  deleteNotesInRect,
  addChord,
  arpeggiate,
  ensureLanes,
  createLane,
  setStep,
  toggleStep,
  clearLane,
  clearPattern,
  addRoll,
  randomizeLane,
  euclideanFill,
  addTrack,
  updateTrack,
  removeTrack,
  duplicateTrack,
  addInsert,
  moveInsert,
  removeInsert,
  placeClip,
  moveClip,
  removeClip,
  setBpm,
  setSwing,
  setSnap,
  addBar,
  removeBar,
  validateProject,
  findPattern,
  beatsPerBar,
} from '../dist/index.js';

function setup() {
  const project = createProject('Test');
  const pattern = createPattern('Main', 4);
  project.patterns = [pattern];
  const track = createTrack('Lead', 'instrument', 0, 'kidz.analog-synth');
  project.tracks = [track];
  return { project, pattern, track };
}

test('every edit returns a new project without mutating the input', () => {
  const { project } = setup();
  const before = JSON.stringify(project);
  const withNote = addNote(project, project.patterns[0].id, {
    pitch: 60, start: 0, length: 1,
  }).project;
  assert.equal(JSON.stringify(project), before, 'the input project must be untouched');
  assert.equal(withNote.patterns[0].notes.length, 1);
  assert.notEqual(withNote, project);
});

test('addNote snaps to the grid and clamps pitch and velocity', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  const { project: next, note } = addNote(project, patternId, {
    pitch: 200, start: 0.31, length: 1, velocity: 5,
  });
  assert.equal(note.pitch, 127, 'pitch clamps to the top of the MIDI range');
  assert.equal(note.start, 0.25, 'start snaps to the quarter-note grid');
  assert.equal(note.velocity, 1, 'velocity clamps to 1');
  assert.equal(next.patterns[0].notes.length, 1);
});

test('moveNote snaps by default and can be told not to', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  const withNote = addNote(project, patternId, { pitch: 60, start: 0, length: 1 }).project;
  const noteId = withNote.patterns[0].notes[0].id;

  const snapped = moveNote(withNote, patternId, noteId, 0.31, 2);
  assert.equal(snapped.patterns[0].notes[0].start, 0.25);
  assert.equal(snapped.patterns[0].notes[0].pitch, 62);

  const free = moveNote(withNote, patternId, noteId, 0.31, 0, false);
  assert.equal(free.patterns[0].notes[0].start, 0.31);

  const below = moveNote(withNote, patternId, noteId, -5, -100);
  assert.equal(below.patterns[0].notes[0].start, 0, 'start clamps at zero');
  assert.equal(below.patterns[0].notes[0].pitch, 0, 'pitch clamps at zero');
});

test('resizeNote keeps a minimum length', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  const withNote = addNote(project, patternId, { pitch: 60, start: 0, length: 1 }).project;
  const noteId = withNote.patterns[0].notes[0].id;
  const resized = resizeNote(withNote, patternId, noteId, 0.01);
  assert.ok(resized.patterns[0].notes[0].length > 0, 'length stays positive');
  const grown = resizeNote(withNote, patternId, noteId, 3);
  assert.equal(grown.patterns[0].notes[0].length, 3);
});

test('notesInRect selects a rectangular region in any corner order', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  let next = project;
  for (const [pitch, start] of [[60, 0], [64, 1], [67, 2], [72, 3]]) {
    next = addNote(next, patternId, { pitch, start, length: 0.5 }).project;
  }
  const pattern = next.patterns[0];
  const forward = notesInRect(pattern, 60, 67, 0, 2);
  assert.equal(forward.length, 2);
  const reversed = notesInRect(pattern, 67, 60, 2, 0);
  assert.equal(reversed.length, 2, 'the corners may be given in any order');
  const none = notesInRect(pattern, 100, 110, 0, 4);
  assert.equal(none.length, 0);
});

test('deleteNotesInRect removes only the notes inside the region', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  let next = project;
  for (const [pitch, start] of [[60, 0], [64, 1], [67, 2]]) {
    next = addNote(next, patternId, { pitch, start, length: 0.5 }).project;
  }
  const after = deleteNotesInRect(next, patternId, 64, 64, 0.5, 1.5);
  const pitches = after.patterns[0].notes.map((n) => n.pitch).sort((a, b) => a - b);
  assert.deepEqual(pitches, [60, 67]);
});

test('addChord writes simultaneous notes', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  const next = addChord(project, patternId, 60, [60, 64, 67], 0.31, 1, 0.7);
  const notes = next.patterns[0].notes;
  assert.equal(notes.length, 3);
  for (const n of notes) {
    assert.equal(n.start, 0.25, 'the chord start snaps to the grid');
    assert.equal(n.length, 1);
    assert.equal(n.velocity, 0.7);
  }
  assert.deepEqual(notes.map((n) => n.pitch).sort((a, b) => a - b), [60, 64, 67]);
});

test('arpeggiate replaces held notes with a rhythmic sequence', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  let next = addChord(project, patternId, 60, [60, 64, 67], 0, 2, 0.8);
  const ids = next.patterns[0].notes.map((n) => n.id);

  const up = arpeggiate(next, patternId, ids, { mode: 'up', rate: 0.25, octaves: 1, gate: 0.9 });
  const upNotes = up.patterns[0].notes;
  assert.ok(upNotes.length >= 8, `expected at least 8 arpeggio notes, got ${upNotes.length}`);
  // The pitches ascend through the chord tones
  const pitches = upNotes.map((n) => n.pitch);
  for (let i = 0; i < 3; i++) assert.equal(pitches[i], [60, 64, 67][i]);
  // Every generated note starts on the rate grid
  for (const n of upNotes) {
    assert.ok(Math.abs(n.start / 0.25 - Math.round(n.start / 0.25)) < 1e-6);
    assert.ok(n.length <= 0.25, 'the gate keeps notes shorter than the rate');
  }
  // The held notes are gone
  for (const id of ids) {
    assert.ok(!upNotes.some((n) => n.id === id), 'the original held note must be replaced');
  }
});

test('arpeggiate supports octaves, down and random modes', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  const next = addChord(project, patternId, 60, [60, 64, 67], 0, 2, 0.8);
  const ids = next.patterns[0].notes.map((n) => n.id);

  const octaves = arpeggiate(next, patternId, ids, { mode: 'up', rate: 0.25, octaves: 2 });
  assert.ok(
    octaves.patterns[0].notes.some((n) => n.pitch >= 72),
    'two octaves should reach above the original chord',
  );

  const down = arpeggiate(next, patternId, ids, { mode: 'down', rate: 0.25, octaves: 1 });
  assert.equal(down.patterns[0].notes[0].pitch, 67, 'down mode starts on the top note');

  const random = arpeggiate(next, patternId, ids, { mode: 'random', rate: 0.25, octaves: 1 });
  assert.ok(random.patterns[0].notes.length > 3);
});

test('arpeggiate leaves notes outside the selection alone', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  let next = addNote(project, patternId, { pitch: 48, start: 3, length: 1 }).project;
  next = addChord(next, patternId, 60, [60, 64], 0, 1);
  const chordIds = next.patterns[0].notes.filter((n) => n.start === 0).map((n) => n.id);
  const after = arpeggiate(next, patternId, chordIds, { mode: 'up', rate: 0.25 });
  assert.ok(
    after.patterns[0].notes.some((n) => n.pitch === 48 && n.start === 3),
    'the unselected note must survive',
  );
});

test('drum lanes can be created, toggled and cleared', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  const lane = createLane(0, 16);
  assert.equal(lane.steps.length, 16);
  assert.ok(lane.steps.every((s) => s.velocity === 0));

  let next = { ...project, patterns: project.patterns.map((p) => ensureLanes(p, 4, 16)) };
  assert.equal(next.patterns[0].lanes.length, 4);

  next = setStep(next, patternId, 0, 0, 0.9);
  assert.equal(next.patterns[0].lanes[0].steps[0].velocity, 0.9);
  next = setStep(next, patternId, 0, 0, 0);
  assert.equal(next.patterns[0].lanes[0].steps[0].velocity, 0);

  next = toggleStep(next, patternId, 0, 4);
  assert.ok(next.patterns[0].lanes[0].steps[4].velocity > 0);
  next = toggleStep(next, patternId, 0, 4);
  assert.equal(next.patterns[0].lanes[0].steps[4].velocity, 0);

  next = clearLane(next, patternId, 0);
  assert.ok(next.patterns[0].lanes[0].steps.every((s) => s.velocity === 0));
});

test('ensureLanes keeps existing steps when resizing', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  let next = { ...project, patterns: project.patterns.map((p) => ensureLanes(p, 2, 8)) };
  next = setStep(next, patternId, 0, 3, 0.8);
  next = { ...next, patterns: next.patterns.map((p) => ensureLanes(p, 2, 16)) };
  assert.equal(next.patterns[0].lanes[0].steps.length, 16);
  assert.equal(next.patterns[0].lanes[0].steps[3].velocity, 0.8, 'existing hits survive a resize');
});

test('addRoll sets the retrigger count within bounds', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  let next = { ...project, patterns: project.patterns.map((p) => ensureLanes(p, 1, 16)) };
  next = addRoll(next, patternId, 0, 2, 4);
  assert.equal(next.patterns[0].lanes[0].steps[2].roll, 4);
  next = addRoll(next, patternId, 0, 2, 99);
  assert.equal(next.patterns[0].lanes[0].steps[2].roll, 8, 'rolls clamp to 8');
});

test('randomizeLane only touches active steps', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  let next = { ...project, patterns: project.patterns.map((p) => ensureLanes(p, 1, 8)) };
  next = setStep(next, patternId, 0, 0, 0.9);
  next = randomizeLane(next, patternId, 0, 0.2, () => 0.5);
  const steps = next.patterns[0].lanes[0].steps;
  assert.equal(steps[0].velocity, 0.9, 'a zero-random source leaves the hit alone');
  assert.ok(steps.slice(1).every((s) => s.velocity === 0), 'empty steps stay empty');
});

test('euclideanFill spreads hits evenly', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  let next = { ...project, patterns: project.patterns.map((p) => ensureLanes(p, 1, 16)) };
  next = euclideanFill(next, patternId, 0, 4, 16);
  const steps = next.patterns[0].lanes[0].steps;
  const active = steps.filter((s) => s.velocity > 0).length;
  assert.equal(active, 4, 'exactly the requested number of hits');
  const positions = steps.map((s, i) => (s.velocity > 0 ? i : -1)).filter((i) => i >= 0);
  for (let i = 1; i < positions.length; i++) {
    const gap = positions[i] - positions[i - 1];
    assert.ok(gap === 4, `hits should be 4 steps apart, got ${gap}`);
  }
});

test('tracks can be added, updated, duplicated and removed', () => {
  const project = createProject('Test');
  const { project: withTrack, trackId } = addTrack(project, 'Kick', 'drum', 'kidz.eight08-synth');
  assert.equal(withTrack.tracks.length, 1);
  assert.equal(withTrack.tracks[0].name, 'Kick');

  const updated = updateTrack(withTrack, trackId, { volumeDb: -6, muted: true });
  assert.equal(updated.tracks[0].volumeDb, -6);
  assert.equal(updated.tracks[0].muted, true);

  const duplicated = duplicateTrack(updated, trackId);
  assert.equal(duplicated.tracks.length, 2);
  assert.equal(duplicated.tracks[1].name, 'Kick copy');
  assert.notEqual(duplicated.tracks[1].id, trackId, 'the copy needs its own id');

  const removed = removeTrack(duplicated, trackId);
  assert.equal(removed.tracks.length, 1);
  assert.equal(removed.tracks[0].name, 'Kick copy');
});

test('inserts can be added, reordered and removed', () => {
  const project = createProject('Test');
  const { project: withTrack, trackId } = addTrack(project, 'T', 'instrument');
  let next = addInsert(withTrack, trackId, {
    pluginId: 'kidz.tube-saturation', enabled: true, inputDb: 0, outputDb: 0, wet: 1, params: [4, 0.7, 1, 0],
  });
  next = addInsert(next, trackId, {
    pluginId: 'kidz.reverb', enabled: true, inputDb: 0, outputDb: 0, wet: 0.4, params: [0.4, 0.5, 1],
  });
  assert.equal(next.tracks[0].inserts.length, 2);

  const moved = moveInsert(next, trackId, 1, 0);
  assert.equal(moved.tracks[0].inserts[0].pluginId, 'kidz.reverb', 'the reverb moved to the front');

  const removed = removeInsert(moved, trackId, 0);
  assert.equal(removed.tracks[0].inserts.length, 1);
  assert.equal(removed.tracks[0].inserts[0].pluginId, 'kidz.tube-saturation');
});

test('moveInsert clamps out-of-range indices', () => {
  const project = createProject('Test');
  const { project: withTrack, trackId } = addTrack(project, 'T', 'instrument');
  let next = addInsert(withTrack, trackId, {
    pluginId: 'kidz.eq-3band', enabled: true, inputDb: 0, outputDb: 0, wet: 1, params: [],
  });
  next = addInsert(next, trackId, {
    pluginId: 'kidz.compressor', enabled: true, inputDb: 0, outputDb: 0, wet: 1, params: [],
  });
  const beyond = moveInsert(next, trackId, 0, 99);
  assert.equal(beyond.tracks[0].inserts[1].pluginId, 'kidz.eq-3band');
  const negative = moveInsert(next, trackId, 1, -5);
  assert.equal(negative.tracks[0].inserts[0].pluginId, 'kidz.compressor');
  const invalid = moveInsert(next, trackId, 42, 0);
  assert.equal(invalid.tracks[0].inserts.length, 2, 'an invalid index is ignored');
});

test('clips are placed on the playlist and linked to the track', () => {
  const { project, pattern, track } = setup();
  const { project: next, clip } = placeClip(project, track.id, pattern.id, 4, 2);
  assert.equal(clip.startBeat, 16, 'bar 4 in 4/4 is beat 16');
  assert.equal(clip.repeats, 2);
  assert.equal(next.playlist.length, 1);
  assert.ok(next.tracks[0].patternIds.includes(pattern.id));
});

test('moveClip and removeClip work in bars', () => {
  const { project, pattern, track } = setup();
  const { project: placed, clip } = placeClip(project, track.id, pattern.id, 0);
  const moved = moveClip(placed, clip.id, 8);
  assert.equal(moved.playlist[0].startBeat, 32);
  const clamped = moveClip(placed, clip.id, -3);
  assert.equal(clamped.playlist[0].startBeat, 0, 'clips cannot go before the start');
  const removed = removeClip(moved, clip.id);
  assert.equal(removed.playlist.length, 0);
});

test('removing a pattern also cleans up clips and track references', () => {
  const { project, pattern, track } = setup();
  const { project: placed } = placeClip(project, track.id, pattern.id, 0);
  const after = removePattern(placed, pattern.id);
  assert.equal(after.patterns.length, 0);
  assert.equal(after.playlist.length, 0);
  assert.deepEqual(after.tracks[0].patternIds, []);
});

test('duplicatePattern copies notes with fresh ids', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  const withNotes = addNote(project, patternId, { pitch: 60, start: 0, length: 1 }).project;
  const { project: next, pattern } = duplicatePattern(withNotes, patternId);
  assert.equal(next.patterns.length, 2);
  assert.equal(pattern.name, 'Main copy');
  assert.notEqual(pattern.id, patternId);
  assert.equal(pattern.notes.length, 1);
  assert.notEqual(pattern.notes[0].id, withNotes.patterns[0].notes[0].id);
});

test('addPattern creates a pattern sized in whole bars', () => {
  const project = createProject('Test');
  const { project: next, pattern } = addPattern(project, 'New', 4);
  assert.equal(pattern.lengthBeats, 4);
  const { project: next2, pattern: p2 } = addPattern(next, 'Newer', 12);
  assert.equal(p2.lengthBeats, 12, 'three bars');
  assert.equal(next2.patterns.length, 2);
});

test('transport setters clamp their values', () => {
  const project = createProject('Test');
  assert.equal(setBpm(project, 900).settings.bpm, 400);
  assert.equal(setBpm(project, 5).settings.bpm, 20);
  assert.equal(setBpm(project, 128).settings.bpm, 128);
  assert.equal(setSwing(project, 2).settings.swing, 1);
  assert.equal(setSwing(project, -1).settings.swing, 0);
  assert.equal(setSnap(project, 0.125).settings.snap, 0.125);
});

test('bars can be added and removed but not below one', () => {
  const project = createProject('Test');
  assert.equal(addBar(project).lengthBars, 9);
  assert.equal(removeBar({ ...project, lengthBars: 1 }).lengthBars, 1);
});

test('validateProject reports empty projects and broken references', () => {
  const empty = createProject('Empty');
  const issues = validateProject(empty);
  assert.ok(issues.some((i) => i.message.includes('no tracks')));
  assert.ok(issues.some((i) => i.message.includes('no patterns')));
  assert.ok(issues.some((i) => i.message.includes('Nothing is placed')));

  const { project, pattern, track } = setup();
  const clean = validateProject(project);
  assert.ok(!clean.some((i) => i.severity === 'error'), `unexpected errors: ${JSON.stringify(clean)}`);

  const broken = {
    ...project,
    playlist: [{ id: 'c', trackId: 'missing', patternId: 'also-missing', startBeat: 0, repeats: 1 }],
  };
  const brokenIssues = validateProject(broken);
  assert.ok(brokenIssues.some((i) => i.severity === 'error'));
});

test('validateProject flags notes that overrun the pattern', () => {
  const { project } = setup();
  const patternId = project.patterns[0].id;
  const withNote = addNote(project, patternId, { pitch: 60, start: 3.5, length: 4 }).project;
  const issues = validateProject(withNote);
  assert.ok(issues.some((i) => i.message.includes('run past')));
});

test('the undo history records, undoes and redoes', () => {
  const project = createProject('Test');
  const history = new History(project);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);

  const withNote = addNote(project, project.patterns[0]?.id ?? 'x', { pitch: 60, start: 0, length: 1 }).project;
  history.push(snapshot(withNote));
  assert.equal(history.canUndo, true);
  assert.equal(history.depth, 1);

  const undone = history.undo();
  assert.deepEqual(undone, project, 'undo restores the previous project');
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);

  const redone = history.redo();
  // Redo returns the stored snapshot, which is a deep copy rather than the
  // original object, so compare structurally.
  assert.deepEqual(redone, withNote);
  assert.equal(history.canRedo, false);
});

test('rapid successive pushes coalesce into one undo step', () => {
  const project = createProject('Test');
  const history = new History(project, { coalesceMs: 10000 });
  history.push({ ...project, name: 'a' });
  history.push({ ...project, name: 'b' });
  history.push({ ...project, name: 'c' });
  assert.equal(history.depth, 1, 'three rapid edits are one undo step');
  assert.equal(history.current.name, 'c');
  history.undo();
  assert.equal(history.current.name, 'Test');
});

test('an explicit non-coalescing push always records', () => {
  const project = createProject('Test');
  const history = new History(project, { coalesceMs: 10000 });
  history.push({ ...project, name: 'a' }, { coalesce: false });
  history.push({ ...project, name: 'b' }, { coalesce: false });
  assert.equal(history.depth, 2);
});

test('the history is bounded by its limit', () => {
  const project = createProject('Test');
  const history = new History(project, { limit: 5, coalesceMs: 0 });
  for (let i = 0; i < 20; i++) {
    history.push({ ...project, name: `n${i}` });
  }
  assert.equal(history.depth, 5, 'the stack is capped');
  // Undoing walks back through the retained steps
  let steps = 0;
  while (history.undo()) steps++;
  assert.equal(steps, 5);
});

test('replace does not record history', () => {
  const project = createProject('Test');
  const history = new History(project);
  history.replace({ ...project, name: 'loaded' });
  assert.equal(history.canUndo, false);
  assert.equal(history.current.name, 'loaded');
});

test('snapshots are deep copies', () => {
  const { project } = setup();
  const copy = snapshot(project);
  copy.tracks[0].name = 'mutated';
  assert.notEqual(project.tracks[0].name, 'mutated', 'the original must not change');
});

test('findPattern looks up by id', () => {
  const { project, pattern } = setup();
  assert.equal(findPattern(project, pattern.id), pattern);
  assert.equal(findPattern(project, 'nope'), undefined);
});

test('beatsPerBar drives the clip placement maths', () => {
  const project = createProject('Test');
  project.settings.timeSignatureNumerator = 3;
  assert.equal(beatsPerBar(3, 4), 3);
  const { pattern, track } = setup();
  const withPattern = { ...project, patterns: [pattern], tracks: [track] };
  const { clip } = placeClip(withPattern, track.id, pattern.id, 2);
  assert.equal(clip.startBeat, 6, 'bar 2 in 3/4 is beat 6');
});
