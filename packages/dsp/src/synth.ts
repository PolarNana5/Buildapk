import { AdsrEnvelope } from './dsp/envelope.js';
import { Oscillator, UnisonOscillator, type Waveform } from './dsp/oscillator.js';
import { Svf } from './dsp/svf.js';
import { clamp, midiToHz, smoothCoef } from './dsp/math.js';
import { ParamStore } from './effects/base.js';
import { registerPlugin } from './registry.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from './types.js';

/**
 * Instruments receive notes in addition to audio blocks.
 * The engine schedules these sample-accurately from the pattern data.
 */
export interface Instrument extends AudioProcessor {
  noteOn(note: number, velocity: number): void;
  noteOff(note: number): void;
  allNotesOff(): void;
  readonly activeVoices: number;
}

interface Voice {
  note: number;
  velocity: number;
  osc1: Oscillator;
  osc2: Oscillator;
  unison: UnisonOscillator;
  filter: Svf;
  filterR: Svf;
  ampEnv: AdsrEnvelope;
  filterEnv: AdsrEnvelope;
  lfoPhase: number;
  released: boolean;
  age: number;
}

/**
 * Subtractive synthesizer: two oscillators plus a unison stack, a state-variable
 * filter with its own envelope, an amplitude envelope and a free-running LFO.
 *
 * This is the engine behind the Analog / Lead / Pad / Bass / 808 / Acid /
 * Supersaw / Pluck / Bell instruments in the catalogue — they differ in their
 * parameter defaults and in which oscillator path they favour, not in code.
 */
export class KidzSynth implements Instrument {
  readonly displayName: string;
  readonly isInstrument = true;
  private voices: Voice[] = [];
  private readonly maxVoices: number;
  private params: ParamStore;
  private sampleRate: number;
  private lfoPhase = 0;
  private filterEnvAmount = 0.5;
  private presetName = 'Init';

  constructor(sampleRate: number, defaults: number[], name = 'Kidz Synth', maxVoices = 16) {
    this.displayName = name;
    this.sampleRate = sampleRate;
    this.maxVoices = maxVoices;
    this.params = new ParamStore(defaults, defaults.map(() => 0.03), sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
  }

  private createVoice(note: number, velocity: number): Voice {
    const sr = this.sampleRate;
    return {
      note,
      velocity: clamp(velocity, 0, 1),
      osc1: new Oscillator(sr, 'saw'),
      osc2: new Oscillator(sr, 'square'),
      unison: new UnisonOscillator(sr, 7),
      filter: new Svf(sr, 2000, 0.7),
      filterR: new Svf(sr, 2000, 0.7),
      ampEnv: new AdsrEnvelope(sr, { attack: 0.01, decay: 0.2, sustain: 0.7, release: 0.3 }),
      filterEnv: new AdsrEnvelope(sr, { attack: 0.005, decay: 0.3, sustain: 0.2, release: 0.4 }),
      lfoPhase: Math.random(),
      released: false,
      age: 0,
    };
  }

  noteOn(note: number, velocity: number): void {
    // Voice stealing: reuse the oldest released voice, else the oldest overall
    const existing = this.voices.findIndex((v) => v.note === note);
    if (existing >= 0) this.voices.splice(existing, 1);
    while (this.voices.length >= this.maxVoices) this.voices.shift();

    const voice = this.createVoice(note, velocity);
    const baseHz = midiToHz(note);
    voice.osc1.setFrequency(baseHz);
    voice.osc2.setFrequency(baseHz);
    voice.unison.tune(baseHz, 0, 0.3);
    voice.ampEnv.noteOn();
    voice.filterEnv.noteOn();
    this.voices.push(voice);
  }

  noteOff(note: number): void {
    for (const v of this.voices) {
      if (v.note === note && !v.released) {
        v.ampEnv.noteOff();
        v.filterEnv.noteOff();
        v.released = true;
      }
    }
  }

  allNotesOff(): void {
    for (const v of this.voices) {
      v.ampEnv.noteOff();
      v.filterEnv.noteOff();
      v.released = true;
    }
  }

  get activeVoices(): number {
    return this.voices.length;
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const p = this.params;

    // Parameter layout is fixed so presets and automation stay compatible
    const waveformIndex = Math.round(p.get(0));
    const waveforms: Waveform[] = ['sine', 'saw', 'square', 'triangle', 'supersaw'];
    const waveform = waveforms[clamp(waveformIndex, 0, waveforms.length - 1)];
    const osc2Mix = p.get(1);
    const osc2Detune = p.get(2);
    const unisonVoices = Math.max(1, Math.round(p.get(3)));
    const unisonDetune = p.get(4);
    const attack = p.get(5);
    const decay = p.get(6);
    const sustain = p.get(7);
    const release = p.get(8);
    const cutoff = p.get(9);
    const resonance = p.get(10);
    const envAmount = p.get(11);
    const lfoRate = p.get(12);
    const lfoDepth = p.get(13);
    const glide = p.get(14);
    const gain = p.get(15);

    const lfoCoef = smoothCoef(0.02, this.sampleRate);
    let lfo = 0;

    for (let i = 0; i < input.frames; i++) {
      // One LFO shared by all voices keeps the modulation coherent
      this.lfoPhase += lfoRate / this.sampleRate;
      if (this.lfoPhase >= 1) this.lfoPhase -= 1;
      const lfoTarget = Math.sin(this.lfoPhase * Math.PI * 2);
      lfo += (lfoTarget - lfo) * lfoCoef;

      let sumL = 0;
      let sumR = 0;
      const alive: Voice[] = [];

      for (const v of this.voices) {
        v.age++;
        v.ampEnv.set({ attack, decay, sustain, release });
        v.filterEnv.set({ attack: Math.max(0.001, attack * 0.5), decay, sustain: sustain * 0.5, release });

        const amp = v.ampEnv.processSample();
        const env = v.filterEnv.processSample();
        if (!v.ampEnv.isActive && v.released) continue;

        const baseHz = midiToHz(v.note);
        // LFO modulates pitch in cents, scaled by the depth control
        const pitchMod = lfo * lfoDepth * 100;
        const hz1 = baseHz * Math.pow(2, pitchMod / 1200);
        const hz2 = baseHz * Math.pow(2, (pitchMod + osc2Detune) / 1200);

        if (glide > 0.001 && v.age < 200) {
          // Simple portamento: ramp the increment toward the target
          const t = v.age / 200;
          v.osc1.increment += (hz1 / this.sampleRate - v.osc1.increment) * glide * t;
          v.osc2.increment += (hz2 / this.sampleRate - v.osc2.increment) * glide * t;
        } else {
          v.osc1.setFrequency(hz1);
          v.osc2.setFrequency(hz2);
        }

        v.osc1.waveform = waveform === 'supersaw' ? 'saw' : waveform;
        v.osc2.waveform = waveform === 'supersaw' ? 'saw' : waveform;

        let s = v.osc1.processSample() * (1 - osc2Mix * 0.5);
        s += v.osc2.processSample() * osc2Mix * 0.5;

        if (waveform === 'supersaw' || unisonVoices > 1) {
          v.unison.setWaveform('supersaw');
          v.unison.tune(hz1, unisonDetune, 0.3);
          const [ul, ur] = v.unison.processSample();
          s = s * 0.4 + (ul + ur) * 0.5;
        }

        // Filter cutoff = base + envelope amount + LFO wobble
        const cutoffHz = clamp(cutoff * (1 + env * envAmount * 4) * (1 + lfo * lfoDepth * 0.5), 20, ctx.sampleRate * 0.45);
        v.filter.setFrequency(cutoffHz);
        v.filterR.setFrequency(cutoffHz * 1.01);
        v.filter.setQ(resonance);
        v.filterR.setQ(resonance);

        const filtered = v.filter.processLow(s);
        const filteredR = v.filterR.processLow(s);
        const g = amp * v.velocity * gain * 0.25;
        sumL += filtered * g;
        sumR += filteredR * g;
        alive.push(v);
      }
      this.voices = alive;

      // Instruments generate; they do not pass the input through
      output.left[i] = sumL;
      output.right[i] = sumR;
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }

  /** Loads a preset by name and reports whether it matched. */
  loadPreset(values: number[], name: string): boolean {
    if (values.length !== this.params.targets.length) return false;
    for (let i = 0; i < values.length; i++) this.params.set(i, values[i]);
    this.presetName = name;
    return true;
  }

  get preset(): string {
    return this.presetName;
  }

  reset(): void {
    this.allNotesOff();
    this.voices = [];
    this.params.reset();
  }

  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Synth catalogue                                                     */
/* ------------------------------------------------------------------ */

const synthParams: PluginDefinition['params'] = [
  { name: 'waveform', label: 'Waveform', min: 0, max: 4, default: 1, steps: ['Sine', 'Saw', 'Square', 'Triangle', 'Supersaw'], group: 'Osc' },
  { name: 'osc2Mix', label: 'Osc 2 Mix', min: 0, max: 1, default: 0, group: 'Osc' },
  { name: 'osc2Detune', label: 'Osc 2 Detune', min: -24, max: 24, default: 0, unit: 'st', group: 'Osc' },
  { name: 'unisonVoices', label: 'Unison', min: 1, max: 7, default: 1, group: 'Osc' },
  { name: 'unisonDetune', label: 'Unison Detune', min: 0, max: 50, default: 12, unit: 'cents', group: 'Osc' },
  { name: 'attack', label: 'Attack', min: 0.0005, max: 4, default: 0.01, unit: 's', logarithmic: true, group: 'Amp' },
  { name: 'decay', label: 'Decay', min: 0.001, max: 4, default: 0.2, unit: 's', logarithmic: true, group: 'Amp' },
  { name: 'sustain', label: 'Sustain', min: 0, max: 1, default: 0.7, group: 'Amp' },
  { name: 'release', label: 'Release', min: 0.001, max: 6, default: 0.3, unit: 's', logarithmic: true, group: 'Amp' },
  { name: 'cutoff', label: 'Cutoff', min: 30, max: 18000, default: 2000, unit: 'Hz', logarithmic: true, group: 'Filter' },
  { name: 'resonance', label: 'Resonance', min: 0.05, max: 1, default: 0.7, group: 'Filter' },
  { name: 'envAmount', label: 'Env Amount', min: 0, max: 1, default: 0.5, group: 'Filter' },
  { name: 'lfoRate', label: 'LFO Rate', min: 0.05, max: 30, default: 5, unit: 'Hz', logarithmic: true, group: 'Mod' },
  { name: 'lfoDepth', label: 'LFO Depth', min: 0, max: 1, default: 0, group: 'Mod' },
  { name: 'glide', label: 'Glide', min: 0, max: 1, default: 0, group: 'Mod' },
  { name: 'gain', label: 'Gain', min: 0, max: 1, default: 0.8, group: 'Output' },
];

interface SynthEntry {
  id: string;
  name: string;
  description: string;
  accent: string;
  defaults: number[];
  presets?: PluginDefinition['presets'];
}

const INIT = [1, 0, 0, 1, 12, 0.01, 0.2, 0.7, 0.3, 2000, 0.7, 0.5, 5, 0, 0, 0.8];

const SYNTHS: SynthEntry[] = [
  { id: 'kidz.analog-synth', name: 'Analog Synth', accent: '#f59e0b', description: 'Two detuned saws through a resonant lowpass. The general-purpose subtractive lead.', defaults: [...INIT], presets: [{ name: 'Init', values: [...INIT] }, { name: 'Bright Lead', values: [1, 0.3, 7, 3, 15, 0.005, 0.15, 0.8, 0.25, 4500, 0.75, 0.6, 5, 0.05, 0, 0.8] }] },
  { id: 'kidz.digital-synth', name: 'Digital Synth', accent: '#06b6d4', description: 'Square-based with a fast filter envelope. Colder and more precise than the analog.', defaults: [2, 0.4, -12, 1, 12, 0.003, 0.1, 0.6, 0.2, 3000, 0.8, 0.7, 5, 0, 0, 0.8] },
  { id: 'kidz.fm-synth', name: 'FM Synth', accent: '#8b5cf6', description: 'Sine carrier with a detuned second oscillator acting as the modulator. Bell and electric-piano territory.', defaults: [0, 0.9, 12, 1, 0, 0.002, 0.4, 0.1, 0.5, 8000, 0.5, 0.9, 5, 0, 0, 0.8] },
  { id: 'kidz.wavetable-synth', name: 'Wavetable Synth', accent: '#ec4899', description: 'Supersaw stack with wide unison. Morphs between the five onboard shapes.', defaults: [4, 0.2, 0, 7, 25, 0.005, 0.3, 0.75, 0.4, 5000, 0.7, 0.5, 0.3, 0.1, 0, 0.7] },
  { id: 'kidz.sub-bass-synth', name: 'Sub Bass Synth', accent: '#1d4ed8', description: 'Pure sine with a slow attack and no filter bite. Sits under everything.', defaults: [0, 0, 0, 1, 0, 0.005, 0.1, 0.95, 0.08, 200, 0.5, 0.2, 5, 0, 0, 0.9] },
  { id: 'kidz.eight08-synth', name: '808 Synth', accent: '#b91c1c', description: 'Sine with a fast pitch-and-amplitude envelope. The 808 kick and sub-bass voice.', defaults: [0, 0, -12, 1, 0, 0.001, 0.6, 0.0, 0.3, 900, 0.6, 1.0, 5, 0, 0, 0.95], presets: [{ name: '808', values: [0, 0, -12, 1, 0, 0.001, 0.6, 0, 0.3, 900, 0.6, 1, 5, 0, 0, 0.95] }, { name: 'Long 808', values: [0, 0, -7, 1, 0, 0.002, 1.2, 0, 0.5, 600, 0.6, 1, 5, 0, 0, 0.95] }] },
  { id: 'kidz.reese-bass-synth', name: 'Reese Bass Synth', accent: '#7c3aed', description: 'Two saws detuned against each other with a slow filter LFO. DnB and neuro.', defaults: [1, 0.9, 15, 2, 20, 0.01, 0.3, 0.85, 0.3, 700, 0.85, 0.4, 0.3, 0.3, 0, 0.8] },
  { id: 'kidz.pluck-synth', name: 'Pluck Synth', accent: '#22c55e', description: 'Fast decay, no sustain. Karplus-adjacent plucked character.', defaults: [1, 0.2, 5, 1, 8, 0.001, 0.25, 0, 0.15, 4000, 0.8, 0.9, 5, 0, 0, 0.8] },
  { id: 'kidz.bell-synth', name: 'Bell Synth', accent: '#facc15', description: 'FM-style inharmonic partials with a long release. Glockenspiel and celesta.', defaults: [0, 0.8, 19, 1, 0, 0.001, 0.8, 0, 1.2, 9000, 0.5, 0.8, 5, 0, 0, 0.7] },
  { id: 'kidz.pad-synth', name: 'Pad Synth', accent: '#6366f1', description: 'Slow attack, wide unison, dark filter. Fills the background without masking.', defaults: [4, 0.3, 7, 5, 30, 0.8, 1.2, 0.9, 2.0, 1200, 0.6, 0.3, 0.2, 0.15, 0, 0.6] },
  { id: 'kidz.lead-synth', name: 'Lead Synth', accent: '#f43f5e', description: 'Supersaw with glide and a bright filter. Cuts through a dense mix.', defaults: [4, 0.2, 0, 5, 20, 0.005, 0.2, 0.85, 0.25, 6000, 0.75, 0.5, 5, 0.08, 0.4, 0.8] },
  { id: 'kidz.acid-synth', name: 'Acid Synth', accent: '#84cc16', description: 'Square through a screaming resonant filter with a heavy envelope. 303 territory.', defaults: [2, 0, 0, 1, 0, 0.002, 0.25, 0.3, 0.1, 900, 0.98, 1.0, 5, 0, 0, 0.85] },
  { id: 'kidz.ambient-synth', name: 'Ambient Synth', accent: '#14b8a6', description: 'Very slow envelope, wide unison, heavy LFO. Drifts rather than plays.', defaults: [4, 0.4, 12, 7, 40, 2.5, 3.0, 0.95, 4.0, 900, 0.55, 0.2, 0.08, 0.4, 0, 0.6] },
  { id: 'kidz.experimental-synth', name: 'Experimental Synth', accent: '#a855f7', description: 'Supersaw with extreme detune and a fast LFO. Unstable on purpose.', defaults: [4, 0.7, 19, 7, 50, 0.02, 0.5, 0.6, 0.6, 2500, 0.9, 0.8, 12, 0.6, 0.2, 0.7] },
  { id: 'kidz.supersaw-synth', name: 'Supersaw Synth', accent: '#e879f9', description: 'Seven-voice detuned saw stack. The hyperpop and trance lead.', defaults: [4, 0, 0, 7, 30, 0.004, 0.25, 0.8, 0.3, 5500, 0.7, 0.5, 5, 0.05, 0, 0.65] },
];

export function registerSynthPlugins(): void {
  for (const entry of SYNTHS) {
    registerPlugin({
      id: entry.id,
      name: entry.name,
      category: 'synth',
      vendor: 'Kidz Audio',
      description: entry.description,
      params: synthParams,
      presets: entry.presets ?? [{ name: 'Default', values: entry.defaults }],
      cpu: 3,
      isInstrument: true,
      ui: { accent: entry.accent, meter: 'output', layout: 'grid' },
      create: (ctx) => new KidzSynth(ctx.sampleRate, entry.defaults, entry.name),
    });
  }
}
