# Architecture

Three packages, one app. The split is by dependency direction: `core` knows
nothing about audio, `dsp` knows nothing about React, and the app knows nothing
about how a filter is implemented.

```
@kidz/core   project model, history, scheduler, pure edit operations
     ^
     |
@kidz/dsp    oscillators, filters, effects, instruments, mixer, renderer
     ^
     |
apps/mobile  Expo app: store, screens, audio engine wrapper, Supabase client
```

## @kidz/core

The project is a plain serialisable object. Nothing in it touches audio, so it
can be unit-tested without an `AudioContext`, stored as JSON, and diffed.

- **`project.ts`** — `ProjectData` and its parts: tracks, patterns, notes,
  playlist clips, automation lanes, settings. Plus `songLength`,
  `patternLength`, `midiToName`, scales and chords.
- **`editor.ts`** — every mutation is a pure function returning a new project.
  `addNote`, `moveNote`, `placeClip`, `addInsert`, `euclideanFill`,
  `arpeggiate`, `validateProject`. No mutation of the input, ever.
- **`undo.ts`** — `History<T>` with coalescing, so dragging a knob records one
  undo step instead of two hundred.
- **`scheduler.ts`** — turns a project plus a playhead position into a list of
  note events for a block. `forEachBeatBoundary` and `blockEvents` are the two
  functions the engine calls.

The rule that keeps this package honest: **no function here reads the clock.**
Time is always passed in.

## @kidz/dsp

Everything that makes sound.

### Signal path

```
instrument (per track)  ->  insert chain  ->  channel strip  ->  master bus  ->  stereo out
```

- **`dsp/`** — the primitives: `Oscillator`, `Biquad`, `SVF`, `Envelope`,
  `NoiseGenerator`, pitch detection. These are the only files that do
  per-sample maths.
- **`synth.ts`** — the subtractive/FM/wavetable engine shared by the 15 synth
  instruments.
- **`instruments/drum.ts`** — the drum machine. Ten synthesised voices (kick,
  snare, clap, closed/open hat, 808, tom, crash, perc, foley), each with its own
  oscillator, filter and envelope recipe. Notes map to slots by
  `note - 36`, so a GM-style pattern works without translation.
- **`effects/`** — 118 processors across distortion, EQ, dynamics, spatial,
  modulation, pitch, vocal, and the genre-specific families (sigilkore,
  hardstyle, breakcore).
- **`engine.ts`** — `ChannelStrip`, `PluginChain`, `MasterBus`, and
  `OfflineRenderer`.

### Block-rate parameter reads

Every plugin implements `stepBlock(frames)` and `get(index)`. The engine calls
`stepBlock` once per `process()` and plugins read smoothed values with `get`.
Reading a parameter per sample — `step(i)` inside the sample loop — was tried
and made the engine roughly an order of magnitude slower. Do not reintroduce it.

### OfflineRenderer

The same code path the app uses for export and bounce. Notes are converted to
sample positions once, sorted, then dispatched inside the block loop, so timing
is sample-accurate regardless of block size. `npm run render:demo` renders
13.7 seconds of audio in about 2.2 seconds.

## apps/mobile

### Store

One React context holds the project, transport state and UI selection. Every
mutation goes through `commit`, which records an undo snapshot — so the whole
app is undoable from one place, and there is exactly one code path that changes
the project.

Navigation is a `switch (screen)` in `App.tsx`, not a router. The audio engine
lives above the switch, so changing screens never unmounts it.

### Audio engine wrapper

`src/audio/engine.ts` wraps `KidzEngine` around the DSP package and adds the
things the app needs: block scheduling against the transport, WAV encoding, and
the plugin catalogue accessors.

Two keys decide how a project change is applied:

- **`structureKey(project)`** — track count, instrument ids, insert layout. A
  change here means the strips must be rebuilt.
- **`timelineKey(project)`** — bpm, time signature, playlist. A change here
  means the schedule must be recomputed.

Rebuilding on every project change would interrupt playback. Keying the effect
on these two strings means a knob turn calls `syncParams` and a bar change calls
`reschedule`, and neither stops the audio.

### Supabase

`src/supabase/` holds the client, the connection config and the data-access
functions. Every call relies on row level security; the functions never pass an
owner id. See [`../supabase/README.md`](../supabase/README.md).

## Testing strategy

Three layers, each testing what the layer below cannot:

| Layer | Tests | What it proves |
|---|---|---|
| `packages/core` | 75 | The project model and edit operations are correct and pure. |
| `packages/dsp` | 58 | Every plugin produces sound, stays finite, and responds to its parameters. |
| `apps/mobile` | 20 | The engine, driven by a real project, produces audio end to end. |

The mobile harness bundles `test/entry.ts` with esbuild — the engine and
`@kidz/core` in one bundle, so they share one plugin registry — and runs it
under `node --test`. No emulator, no `AudioContext`.

The DSP tests are deliberately about *behaviour*, not snapshots: "an octave up
roughly doubles the pitch", "the kick has energy below 100 Hz", "the clap has
three bursts". A snapshot test would break on any filter tweak and catch nothing
real.
