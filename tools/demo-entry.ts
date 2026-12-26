/**
 * Demo project builder and renderer.
 *
 * Bundled by tools/render-demo.mjs with esbuild, the same way the mobile test
 * harness bundles the engine. Keeping the project construction here rather than
 * in the .mjs script means it is type-checked against @kidz/core and the engine.
 */
import {
  addNote,
  addPattern,
  addTrack,
  createProject,
  placeClip,
  type ProjectData,
} from '@kidz/core';

import { KidzEngine } from '../apps/mobile/src/audio/engine';

/** GM-style trigger notes; slotForNote maps note - 36 onto the kit. */
const KICK = 36;
const SNARE = 37;
const CLAP = 38;
const CLOSED_HAT = 39;
const OPEN_HAT = 40;
const TOM = 42;

/**
 * A short sigilkore-flavoured loop: four-on-the-floor kick, syncopated hats,
 * a sub bass and a pad chord.
 */
export function buildDemoProject(): ProjectData {
  let project = createProject('KIDZ STUDIO Demo');

  // --- Drums -------------------------------------------------------------
  const drums = addTrack(project, 'Drums', 'drum', 'kidz.drum-machine');
  project = drums.project;
  const drumPattern = addPattern(project, 'Beat', 4);
  project = drumPattern.project;

  const drumSteps: Array<[number, number, number]> = [
    // [note, start beat, velocity]
    [KICK, 0, 1.0],
    [KICK, 1.5, 0.85],
    [KICK, 2, 1.0],
    [KICK, 3.5, 0.8],
    [SNARE, 1, 0.95],
    [SNARE, 3, 0.95],
    [CLAP, 1, 0.6],
    [CLAP, 3, 0.6],
    [TOM, 3.75, 0.7],
    [OPEN_HAT, 0.5, 0.5],
    [OPEN_HAT, 2.5, 0.5],
  ];
  for (let i = 0; i < 16; i++) {
    drumSteps.push([CLOSED_HAT, i * 0.25, i % 4 === 0 ? 0.8 : 0.45]);
  }

  for (const [note, start, velocity] of drumSteps) {
    const result = addNote(project, drumPattern.pattern.id, {
      pitch: note,
      start,
      length: 0.25,
      velocity,
    });
    project = result.project;
  }

  // --- Bass --------------------------------------------------------------
  const bass = addTrack(project, 'Sub Bass', 'instrument', 'kidz.sub-bass-synth');
  project = bass.project;
  const bassPattern = addPattern(project, 'Bassline', 4);
  project = bassPattern.project;

  const bassLine: Array<[number, number, number]> = [
    [33, 0, 0.9], // A1
    [33, 0.75, 0.7],
    [36, 1.5, 0.85], // C2
    [33, 2, 0.9],
    [40, 3, 0.8], // E2
    [38, 3.5, 0.75], // D2
  ];
  for (const [note, start, velocity] of bassLine) {
    const result = addNote(project, bassPattern.pattern.id, {
      pitch: note,
      start,
      length: 0.4,
      velocity,
    });
    project = result.project;
  }

  // --- Pad ---------------------------------------------------------------
  const pad = addTrack(project, 'Pad', 'instrument', 'kidz.pad-synth');
  project = pad.project;
  const padPattern = addPattern(project, 'Chords', 4);
  project = padPattern.project;

  // A minor add9, voiced low so it sits under the bass.
  const chord = [57, 60, 64, 67, 71];
  for (const pitch of chord) {
    const result = addNote(project, padPattern.pattern.id, {
      pitch,
      start: 0,
      length: 4,
      velocity: 0.35,
    });
    project = result.project;
  }

  // --- Arrangement -------------------------------------------------------
  // The project is eight bars long, so the arrangement has to cover all eight
  // or the render ends in silence: two bars of drums alone, then the full loop
  // for the remaining six.
  project = placeClip(project, drums.trackId, drumPattern.pattern.id, 0, 8).project;
  project = placeClip(project, bass.trackId, bassPattern.pattern.id, 2, 6).project;
  project = placeClip(project, pad.trackId, padPattern.pattern.id, 2, 6).project;

  return project;
}

/** Renders the demo through the same engine the app uses for export. */
export function renderDemo(sampleRate = 44100) {
  const project = buildDemoProject();
  const engine = new KidzEngine({ sampleRate, blockSize: 512 });
  return engine.renderOffline(project);
}
