# Samples

There are none, on purpose.

Every sound in KIDZ STUDIO is synthesised at runtime — oscillators, noise and
filters, no audio files. That is why the app is under 1 MB of JavaScript and why
every knob on every instrument does something audible.

The only audio file in this repository is `assets/demo.wav`, written by
`npm run render:demo`. It exists as a smoke test, not as content.

If you find yourself wanting to drop a `.wav` in here, the question to ask first
is whether the sound can be built from the existing primitives. Usually it can:
a kick is a pitched sine with a fast decay, a snare is noise through a bandpass,
a clap is three noise bursts. `packages/dsp/src/instruments/drum.ts` has ten
worked examples.
