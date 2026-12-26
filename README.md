# KIDZ STUDIO

A mobile music production workstation with a real DSP engine — not a sequencer
that plays back samples, but a synthesiser and effects stack that generates
every sound from oscillators, noise and filters.

133 plugins, 16 instruments, 26 vocal processors. Everything is synthesised:
there are no audio samples to download, so the app is small and every knob does
something audible.

## What it does

- **Studio** — step sequencer, piano roll and drum grid on the same project.
- **Playlist** — arrange patterns into a song on a timeline.
- **Mixer** — channel strips with insert chains, pan, volume, sends.
- **Library** — genre presets (sigilkore, breakcore, hyperpop, phonk, trap…).
- **Vocal** — tuning, harmonising, character and glitch processing.
- **Plugins** — browse and edit all 133 processors by category.
- **Projects** — save locally, sync to the cloud, export a real WAV.

## Running it

```bash
npm install

# Web preview (the fastest way to see it)
cd apps/mobile
npx expo export --platform web --output-dir dist-web
cd dist-web && python3 -m http.server 8081

# Native
cd apps/mobile && npx expo start
```

The app needs a Supabase account to save projects to the cloud. The schema is
already applied; see [`supabase/README.md`](supabase/README.md).

## Building the APK

```bash
git tag v0.1.0 && git push --tags
```

That runs `.github/workflows/build-android.yml`, which typechecks, tests, runs
`expo prebuild`, and builds a signed release APK — then attaches it to a GitHub
Release. No Expo account needed.

The web preview is **not** identical to the installed app: it renders through
`react-native-web` to DOM instead of native views, uses Web Audio instead of the
native audio module, and `localStorage` instead of SQLite. The logic is the same;
the feel is not. See [`docs/BUILDING.md`](docs/BUILDING.md) for the full list of
differences, signing setup, and the EAS alternative.

## Tests

```bash
npm test                    # everything
npm run dsp:test            # DSP only
cd apps/mobile && npm test  # engine, end to end
```

153 tests across three packages: 75 in `@kidz/core`, 58 in `@kidz/dsp`, 20 in
the mobile engine harness.

## Demo render

```bash
npm run render:demo
```

Builds a demo project and renders it through the same engine the app uses for
export, writing `assets/demo.wav`. Useful as a smoke test: if this produces
audio, the whole signal path works.

```
frames    604800
duration  13.71 s
peak      0.943
rms       0.2100
render    2237 ms (6.1x realtime)
```

## Layout

```
packages/core    project model, undo history, transport scheduler, edit ops
packages/dsp     synthesisers, effects, channel strips, master bus, renderer
apps/mobile      Expo app: screens, store, audio engine wrapper, Supabase client
supabase         migrations, edge functions, config
tools            demo renderer
docs             architecture notes
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how the pieces fit
together.

## Design rules

A few decisions that are easy to undo by accident:

- **No social features.** No feed, no follows, no public profiles. It is a
  personal tool.
- **No audio samples.** Every sound is generated. A missing sample file is a
  bug, not a fallback.
- **The database is the boundary.** Row level security scopes every table to
  `auth.uid()`. The client never passes an owner id and cannot set one.
- **Block-rate parameter reads only.** Plugins read parameters once per
  `process()` call via `stepBlock`, never per sample. Per-sample reads make the
  engine unusably slow on a phone.
