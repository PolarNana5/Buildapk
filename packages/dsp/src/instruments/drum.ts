import { AdsrEnvelope } from '../dsp/envelope.js';
import { Biquad } from '../dsp/biquad.js';
import { Oscillator, type Waveform } from '../dsp/oscillator.js';
import { clamp, midiToHz } from '../dsp/math.js';
import { NoiseGenerator } from '../effects/frequency.js';
import { ParamStore } from '../effects/base.js';
import { registerPlugin } from '../registry.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from '../types.js';
import type { Instrument } from '../synth.js';

/**
 * Synthesised drum machine.
 *
 * Every voice is generated from oscillators and filtered noise, so the kit
 * needs no samples and nothing to license. Each slot has its own tuning,
 * decay, tone and level controls, and hits are triggered by MIDI note numbers
 * that map to the kit slots.
 *
 * Slot layout (also the kit order used by the app's sequencer):
 *   0 Kick · 1 Snare · 2 Clap · 3 Closed Hat · 4 Open Hat
 *   5 808 · 6 Tom · 7 Crash · 8 Perc · 9 Foley
 */
export const DRUM_KIT = [
  'Kick', 'Snare', 'Clap', 'Closed Hat', 'Open Hat',
  '808', 'Tom', 'Crash', 'Perc', 'Foley',
] as const;

/** MIDI note that triggers each kit slot, starting at C1. */
export const DRUM_TRIGGER_BASE = 36;

export function slotForNote(note: number): number {
  return clamp(note - DRUM_TRIGGER_BASE, 0, DRUM_KIT.length - 1);
}

/* ------------------------------------------------------------------ */
/* Voices                                                              */
/* ------------------------------------------------------------------ */

interface DrumVoice {
  slot: number;
  /** absolute sample at which the voice started */
  start: number;
  velocity: number;
  /** pitch multiplier for this hit, from the sequencer's transpose */
  pitchMul: number;
  osc: Oscillator;
  osc2: Oscillator;
  noise: NoiseGenerator;
  filter: Biquad;
  filterR: Biquad;
  env: AdsrEnvelope;
  /** per-slot envelope times in samples */
  attack: number;
  decay: number;
  release: number;
  /** noise mix, 0..1 */
  noiseMix: number;
  /** tone control, 0..1, maps to a filter cutoff */
  tone: number;
  level: number;
  /** clap-style multi-burst noise */
  bursts: number;
  burstIndex: number;
  nextBurst: number;
}

export class KidzDrumMachine implements Instrument {
  readonly displayName: string;
  readonly isInstrument = true;
  private voices: DrumVoice[] = [];
  private readonly maxVoices: number;
  private params: ParamStore;
  private sampleRate: number;
  private sampleCounter = 0;

  constructor(sampleRate: number, defaults: number[], name = 'Kidz Drum Machine', maxVoices = 32) {
    this.displayName = name;
    this.sampleRate = sampleRate;
    this.maxVoices = maxVoices;
    this.params = new ParamStore(defaults, defaults.map(() => 0.02), sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
  }

  /**
   * Per-slot defaults. Index i of each array belongs to slot i, so a single
   * parameter block controls the whole kit and the UI can present one row per
   * drum.
   */
  private slotParams(slot: number): {
    tune: number; decay: number; tone: number; level: number; noise: number;
  } {
    // Parameters are laid out as five arrays of KIT.length entries:
    //   [tune..., decay..., tone..., level..., noise...]
    const base = slot;
    const stride = DRUM_KIT.length;
    return {
      tune: this.params.get(base),
      decay: this.params.get(stride + base),
      tone: this.params.get(stride * 2 + base),
      level: this.params.get(stride * 3 + base),
      noise: this.params.get(stride * 4 + base),
    };
  }

  private createVoice(slot: number, velocity: number, pitchMul: number): DrumVoice {
    const sr = this.sampleRate;
    const p = this.slotParams(slot);
    const cfg = VOICE_CONFIG[slot] ?? VOICE_CONFIG[0];

    const env = new AdsrEnvelope(sr, {
      attack: Math.max(0.0001, cfg.attack),
      decay: Math.max(0.001, cfg.decay * p.decay),
      sustain: 0,
      release: Math.max(0.001, cfg.release),
    });
    env.noteOn();

    return {
      slot,
      start: this.sampleCounter,
      velocity: clamp(velocity, 0, 1),
      pitchMul,
      osc: new Oscillator(sr, cfg.wave),
      osc2: new Oscillator(sr, cfg.wave2),
      noise: new NoiseGenerator(),
      filter: new Biquad(sr, cfg.filterType, 1000, 0.7),
      filterR: new Biquad(sr, cfg.filterType, 1000, 0.7),
      env,
      attack: Math.max(1, cfg.attack * sr),
      decay: Math.max(1, cfg.decay * p.decay * sr),
      release: Math.max(1, cfg.release * sr),
      noiseMix: clamp(p.noise * 0.5 + cfg.noise, 0, 1),
      // The tone knob is a neutral 0.5 by default and offsets the voice's own
      // base tone, so the full 0..1 sweep is usable instead of saturating.
      tone: clamp(cfg.tone + (p.tone - 0.5), 0, 1),
      level: clamp(p.level, 0, 2),
      bursts: cfg.bursts,
      burstIndex: 0,
      nextBurst: 0,
    };
  }

  noteOn(note: number, velocity: number): void {
    const slot = slotForNote(note);
    // Retriggering the same slot replaces the previous voice
    this.voices = this.voices.filter((v) => v.slot !== slot);
    if (this.voices.length >= this.maxVoices) this.voices.shift();
    this.voices.push(this.createVoice(slot, velocity, 1));
  }

  /** Triggers a slot directly with an explicit transpose, used by the sequencer. */
  triggerSlot(slot: number, velocity: number, transposeSemitones = 0): void {
    this.voices = this.voices.filter((v) => v.slot !== slot);
    if (this.voices.length >= this.maxVoices) this.voices.shift();
    const voice = this.createVoice(slot, velocity, Math.pow(2, transposeSemitones / 12));
    this.voices.push(voice);
  }

  noteOff(note: number): void {
    // Drums are one-shots; a note-off only matters for the open hat and 808
    const slot = slotForNote(note);
    if (slot === 4 || slot === 5 || slot === 7) {
      for (const v of this.voices) {
        if (v.slot === slot) v.env.noteOff();
      }
    }
  }

  allNotesOff(): void {
    this.voices = [];
  }

  get activeVoices(): number {
    return this.voices.length;
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const sr = this.sampleRate;

    for (let i = 0; i < input.frames; i++) {
      this.sampleCounter++;
      let sumL = 0;
      let sumR = 0;
      // A fresh array per sample: voices that have decayed are dropped here.
      // Reusing one array across samples would duplicate every surviving voice
      // on each iteration and grow without bound.
      const alive: DrumVoice[] = [];

      for (const v of this.voices) {
        const elapsed = this.sampleCounter - v.start;
        const envValue = v.env.processSample();

        // One-shots are finished when the envelope has decayed away
        if (envValue <= 0.0001 && elapsed > v.attack) continue;

        const cfg = VOICE_CONFIG[v.slot] ?? VOICE_CONFIG[0];

        // Pitch envelope: kicks and 808s sweep down from a higher start
        const pitchEnv = Math.exp(-elapsed / (cfg.pitchSweep * sr));
        const baseHz = midiToHz(cfg.baseNote) * v.pitchMul;
        const hz = baseHz * (1 + cfg.pitchSweepAmount * pitchEnv);
        v.osc.setFrequency(hz);
        v.osc2.setFrequency(hz * cfg.osc2Ratio);

        let sample = v.osc.processSample() * cfg.oscMix;
        sample += v.osc2.processSample() * (1 - cfg.oscMix);

        // Noise component: filtered, and gated into bursts for claps and hats
        let noiseSample = 0;
        if (v.noiseMix > 0.001) {
          const n = v.noise.next(0);
          if (cfg.bursts > 1) {
            // Re-trigger the burst envelope a few times for a clap
            if (elapsed >= v.nextBurst && v.burstIndex < cfg.bursts) {
              v.burstIndex++;
              v.nextBurst = elapsed + cfg.burstGap;
            }
            const burstEnv =
              v.burstIndex === 0
                ? 0
                : Math.exp(-(elapsed - (v.nextBurst - cfg.burstGap)) / (cfg.burstGap * 0.35));
            noiseSample = n * burstEnv;
          } else {
            noiseSample = n;
          }
        }

        // Tone control maps to a cutoff that also tracks the envelope
        const cutoff = clamp(
          cfg.filterBase * (0.4 + v.tone * 2.2) * (1 + envValue * 1.5),
          40,
          sr * 0.45,
        );
        v.filter.configure(cfg.filterType, cutoff, cfg.q);
        v.filterR.configure(cfg.filterType, cutoff * 1.005, cfg.q);

        const toneSample = v.filter.processSample(sample);
        const noiseFiltered = v.filterR.processSample(noiseSample);

        const mixed = (toneSample * (1 - v.noiseMix) + noiseFiltered * v.noiseMix) * envValue * v.velocity * v.level;
        sumL += mixed;
        sumR += mixed;
        alive.push(v);
      }

      this.voices = alive;

      // Instruments generate; they do not pass the input through
      output.left[i] = clamp(sumL * 0.7, -1.5, 1.5);
      output.right[i] = clamp(sumR * 0.7, -1.5, 1.5);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }

  reset(): void {
    this.allNotesOff();
    this.params.reset();
  }

  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Per-voice synthesis configuration                                   */
/* ------------------------------------------------------------------ */

interface VoiceConfig {
  /** base pitch as a MIDI note */
  baseNote: number;
  /** oscillator waveforms */
  wave: Waveform;
  wave2: Waveform;
  /** mix between the two oscillators */
  oscMix: number;
  /** ratio of the second oscillator to the first */
  osc2Ratio: number;
  /** pitch envelope time constant, in seconds */
  pitchSweep: number;
  /** how far the pitch envelope sweeps, as a fraction */
  pitchSweepAmount: number;
  attack: number;
  decay: number;
  release: number;
  /** noise amount added on top of the user's noise control */
  noise: number;
  /** filter type and base cutoff */
  filterType: 'lowpass' | 'highpass' | 'bandpass' | 'notch';
  filterBase: number;
  q: number;
  /** base tone offset */
  tone: number;
  /** number of noise bursts, for claps */
  bursts: number;
  /** gap between bursts, in samples */
  burstGap: number;
}

/**
 * The synthesis recipe for each kit slot.
 *
 * These are the numbers that make a kick sound like a kick: a fast downward
 * pitch sweep, a short decay and almost no noise. Hats are the opposite — high
 * passed noise with a very short decay.
 */
const VOICE_CONFIG: VoiceConfig[] = [
  /* 0 Kick */ {
    baseNote: 36, wave: 'sine', wave2: 'triangle', oscMix: 0.9, osc2Ratio: 2,
    pitchSweep: 0.012, pitchSweepAmount: 3.2,
    attack: 0.0005, decay: 0.42, release: 0.05,
    noise: 0.06, filterType: 'lowpass', filterBase: 320, q: 0.6, tone: 0.35,
    bursts: 1, burstGap: 0,
  },
  /* 1 Snare */ {
    baseNote: 50, wave: 'triangle', wave2: 'sine', oscMix: 0.45, osc2Ratio: 1.5,
    pitchSweep: 0.02, pitchSweepAmount: 0.8,
    attack: 0.0005, decay: 0.19, release: 0.04,
    noise: 0.72, filterType: 'bandpass', filterBase: 1900, q: 0.55, tone: 0.5,
    bursts: 1, burstGap: 0,
  },
  /* 2 Clap */ {
    baseNote: 54, wave: 'sine', wave2: 'sine', oscMix: 0.1, osc2Ratio: 1,
    pitchSweep: 0.01, pitchSweepAmount: 0,
    attack: 0.0002, decay: 0.22, release: 0.06,
    noise: 0.95, filterType: 'bandpass', filterBase: 1400, q: 0.7, tone: 0.45,
    bursts: 4, burstGap: 480,
  },
  /* 3 Closed Hat */ {
    baseNote: 66, wave: 'square', wave2: 'saw', oscMix: 0.05, osc2Ratio: 1.4,
    pitchSweep: 0.005, pitchSweepAmount: 0,
    attack: 0.0002, decay: 0.055, release: 0.01,
    noise: 0.98, filterType: 'highpass', filterBase: 7200, q: 0.5, tone: 0.6,
    bursts: 1, burstGap: 0,
  },
  /* 4 Open Hat */ {
    baseNote: 66, wave: 'square', wave2: 'saw', oscMix: 0.05, osc2Ratio: 1.4,
    pitchSweep: 0.005, pitchSweepAmount: 0,
    attack: 0.0002, decay: 0.42, release: 0.12,
    noise: 0.98, filterType: 'highpass', filterBase: 6800, q: 0.5, tone: 0.6,
    bursts: 1, burstGap: 0,
  },
  /* 5 808 */ {
    baseNote: 33, wave: 'sine', wave2: 'sine', oscMix: 1.0, osc2Ratio: 1,
    pitchSweep: 0.05, pitchSweepAmount: 1.6,
    attack: 0.001, decay: 1.1, release: 0.15,
    noise: 0.0, filterType: 'lowpass', filterBase: 220, q: 0.5, tone: 0.2,
    bursts: 1, burstGap: 0,
  },
  /* 6 Tom */ {
    baseNote: 45, wave: 'sine', wave2: 'triangle', oscMix: 0.8, osc2Ratio: 1.5,
    pitchSweep: 0.03, pitchSweepAmount: 1.4,
    attack: 0.0005, decay: 0.3, release: 0.06,
    noise: 0.1, filterType: 'lowpass', filterBase: 480, q: 0.6, tone: 0.35,
    bursts: 1, burstGap: 0,
  },
  /* 7 Crash */ {
    baseNote: 70, wave: 'saw', wave2: 'square', oscMix: 0.03, osc2Ratio: 1.7,
    pitchSweep: 0.004, pitchSweepAmount: 0,
    attack: 0.0005, decay: 1.6, release: 0.4,
    noise: 1.0, filterType: 'highpass', filterBase: 5200, q: 0.4, tone: 0.55,
    bursts: 1, burstGap: 0,
  },
  /* 8 Perc */ {
    baseNote: 62, wave: 'triangle', wave2: 'sine', oscMix: 0.5, osc2Ratio: 2.4,
    pitchSweep: 0.015, pitchSweepAmount: 0.5,
    attack: 0.0002, decay: 0.12, release: 0.03,
    noise: 0.35, filterType: 'bandpass', filterBase: 2600, q: 1.2, tone: 0.5,
    bursts: 1, burstGap: 0,
  },
  /* 9 Foley */ {
    baseNote: 58, wave: 'saw', wave2: 'triangle', oscMix: 0.25, osc2Ratio: 1.9,
    pitchSweep: 0.04, pitchSweepAmount: 0.9,
    attack: 0.002, decay: 0.35, release: 0.1,
    noise: 0.6, filterType: 'bandpass', filterBase: 1100, q: 0.9, tone: 0.4,
    bursts: 2, burstGap: 700,
  },
];

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

/**
 * Builds the parameter block: five groups of KIT.length entries each, so the
 * sequencer can address one drum at a time.
 */
function drumParams(): PluginDefinition['params'] {
  const groups: Array<{ name: string; label: string; min: number; max: number; def: number; unit?: string; group: string }> = [
    { name: 'tune', label: 'Tune', min: -24, max: 24, def: 0, unit: 'st', group: 'Tune' },
    { name: 'decay', label: 'Decay', min: 0.05, max: 4, def: 1, group: 'Decay' },
    { name: 'tone', label: 'Tone', min: 0, max: 1, def: 0.5, group: 'Tone' },
    { name: 'level', label: 'Level', min: 0, max: 1.5, def: 1, group: 'Level' },
    { name: 'noise', label: 'Noise', min: 0, max: 1, def: 0, group: 'Noise' },
  ];

  const params: PluginDefinition['params'] = [];
  for (const g of groups) {
    for (let i = 0; i < DRUM_KIT.length; i++) {
      params.push({
        name: `${g.name}_${DRUM_KIT[i].toLowerCase().replace(/ /g, '-')}`,
        label: `${DRUM_KIT[i]} ${g.label}`,
        min: g.min,
        max: g.max,
        default: g.def,
        unit: g.unit,
        group: g.group,
      });
    }
  }
  return params;
}

function drumDefaults(): number[] {
  return drumParams().map((p) => p.default);
}

export function registerDrumPlugins(): void {
  registerPlugin({
    id: 'kidz.drum-machine',
    name: 'Kidz Drum Machine',
    category: 'synth',
    vendor: 'Kidz Audio',
    description:
      'Ten-voice synthesised drum machine: kick, snare, clap, hats, 808, tom, crash, perc and foley. Every voice is generated from oscillators and filtered noise, with per-drum tune, decay, tone, level and noise.',
    params: drumParams(),
    presets: [
      { name: 'Default Kit', values: drumDefaults() },
      {
        name: 'Trap Kit',
        values: (() => {
          const v = drumDefaults();
          // Shorter hats, longer 808, punchier kick
          v[DRUM_KIT.length + 5] = 2.2; // 808 decay
          v[DRUM_KIT.length + 3] = 0.6; // closed hat decay
          v[DRUM_KIT.length + 0] = 0.55; // kick decay
          v[DRUM_KIT.length * 2 + 5] = 0.1; // 808 tone
          return v;
        })(),
      },
      {
        name: 'Hardstyle Kick',
        values: (() => {
          const v = drumDefaults();
          v[0] = 6; // kick tune up
          v[DRUM_KIT.length + 0] = 0.35; // short kick
          v[DRUM_KIT.length * 2 + 0] = 0.85; // bright kick
          v[DRUM_KIT.length * 3 + 0] = 1.5; // loud kick
          return v;
        })(),
      },
      {
        name: 'Sigilkore Kit',
        values: (() => {
          const v = drumDefaults();
          v[DRUM_KIT.length * 2 + 1] = 0.9; // bright snare
          v[DRUM_KIT.length * 4 + 2] = 0.4; // noisy clap
          v[DRUM_KIT.length + 5] = 3.0; // long 808
          return v;
        })(),
      },
    ],
    cpu: 4,
    isInstrument: true,
    ui: { accent: '#f43f5e', meter: 'output', layout: 'grid' },
    create: (ctx) => new KidzDrumMachine(ctx.sampleRate, drumDefaults()),
  });
}
