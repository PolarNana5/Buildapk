import { clamp, dbToGain } from '../dsp/math.js';
import { registerPlugin } from '../registry.js';
import type { AudioBlock, AudioProcessor, PluginContext, PluginDefinition } from '../types.js';
import { DelayLine, Freeverb, ParamStore, mixDryWet } from './base.js';
import { PitchShifter } from './pitch.js';

/* ------------------------------------------------------------------ */
/* Reverb family                                                       */
/* ------------------------------------------------------------------ */

type ReverbCharacter = 'room' | 'hall' | 'plate' | 'shimmer' | 'default';

class ReverbPlugin implements AudioProcessor {
  readonly displayName: string;
  private reverb: Freeverb;
  private shimmerShift: PitchShifter | null = null;
  private shimmerFeedbackL = new DelayLine(0.5, 44100);
  private shimmerFeedbackR = new DelayLine(0.5, 44100);
  private params: ParamStore;
  private sampleRate: number;
  private character: ReverbCharacter;

  constructor(sampleRate: number, name: string, character: ReverbCharacter, defaults: number[]) {
    this.displayName = name;
    this.character = character;
    this.sampleRate = sampleRate;
    this.reverb = new Freeverb(sampleRate);
    if (character === 'shimmer') {
      this.shimmerShift = new PitchShifter(sampleRate, 0.08);
    }
    this.params = new ParamStore(defaults, defaults.map(() => 0.05), sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.reverb.setSampleRate(ctx.sampleRate);
    this.shimmerFeedbackL = new DelayLine(0.5, ctx.sampleRate);
    this.shimmerFeedbackR = new DelayLine(0.5, ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
    this.apply();
  }

  private apply(): void {
    this.reverb.setRoomSize(this.params.get(0));
    this.reverb.setDamping(this.params.get(1));
    this.reverb.setWidth(this.params.get(2));
    this.reverb.setPredelay(this.params.get(3));
    this.reverb.setDry(0);
    this.reverb.setWet(1);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const roomSize = this.params.get(0);

    const damping = this.params.get(1);
    const width = this.params.get(2);
    const predelay = this.params.get(3);
    const mix = this.params.get(4);
    const tone = this.params.get(5);

    this.reverb.setRoomSize(roomSize);
    this.reverb.setDamping(damping);
    this.reverb.setWidth(width);
    this.reverb.setPredelay(predelay);

    const wetBlock: AudioBlock = {
      left: new Float32Array(input.frames),
      right: new Float32Array(input.frames),
      frames: input.frames,
    };

    for (let i = 0; i < input.frames; i++) {
      const [l, r] = this.reverb.processSample(input.left[i], input.right[i]);
      wetBlock.left[i] = l;
      wetBlock.right[i] = r;
    }

    // Shimmer: an octave-up pitch-shifted feedback path
    if (this.shimmerShift && this.character === 'shimmer') {
      const shiftAmount = this.params.step(6);
      const feedback = this.params.step(7);
      for (let i = 0; i < input.frames; i++) {
        const shiftedL = this.shimmerShift.processSample(wetBlock.left[i] * shiftAmount, 12);
        const shiftedR = this.shimmerShift.processSample(wetBlock.right[i] * shiftAmount, 12);
        const fbL = this.shimmerFeedbackL.read(this.sampleRate * 0.03);
        const fbR = this.shimmerFeedbackR.read(this.sampleRate * 0.03);
        this.shimmerFeedbackL.write(wetBlock.left[i] + fbL * feedback);
        this.shimmerFeedbackR.write(wetBlock.right[i] + fbR * feedback);
        wetBlock.left[i] += shiftedL * shiftAmount;
        wetBlock.right[i] += shiftedR * shiftAmount;
      }
    }

    // Simple one-pole tilt so the wet tail can be darkened
    const toneCoef = clamp(tone, 0.001, 0.999);
    for (let i = 0; i < input.frames; i++) {
      wetBlock.left[i] *= toneCoef;
      wetBlock.right[i] *= toneCoef;
      output.left[i] = mixDryWet(input.left[i], wetBlock.left[i], mix);
      output.right[i] = mixDryWet(input.right[i], wetBlock.right[i], mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
    this.apply();
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.reverb.reset();
    this.shimmerShift?.reset();
    this.shimmerFeedbackL.reset();
    this.shimmerFeedbackR.reset();
    this.params.reset();
    this.apply();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Delay family                                                        */
/* ------------------------------------------------------------------ */

class DelayPlugin implements AudioProcessor {
  readonly displayName: string;
  private delayL: DelayLine;
  private delayR: DelayLine;
  private feedbackL = new DelayLine(0.02, 44100);
  private feedbackR = new DelayLine(0.02, 44100);
  private params: ParamStore;
  private sampleRate: number;
  private pingPong: boolean;
  private tape: boolean;
  private wowPhase = 0;

  constructor(sampleRate: number, name: string, pingPong: boolean, tape: boolean, defaults: number[]) {
    this.displayName = name;
    this.sampleRate = sampleRate;
    this.pingPong = pingPong;
    this.tape = tape;
    this.delayL = new DelayLine(2, sampleRate);
    this.delayR = new DelayLine(2, sampleRate);
    this.feedbackL = new DelayLine(0.02, sampleRate);
    this.feedbackR = new DelayLine(0.02, sampleRate);
    this.params = new ParamStore(defaults, defaults.map(() => 0.03), sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.delayL = new DelayLine(2, ctx.sampleRate);
    this.delayR = new DelayLine(2, ctx.sampleRate);
    this.feedbackL = new DelayLine(0.02, ctx.sampleRate);
    this.feedbackR = new DelayLine(0.02, ctx.sampleRate);
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const timeMs = this.params.get(0);

    const feedback = clamp(this.params.get(1), 0, 0.95);
    const mix = this.params.get(2);
    const tone = this.params.get(3);
    const pingPongAmount = this.params.get(4);

    // Tape delay adds wow/flutter by modulating the read position
    let wow = 0;
    if (this.tape) {
      this.wowPhase += 0.6 / this.sampleRate;
      if (this.wowPhase > 1) this.wowPhase -= 1;
      wow = Math.sin(this.wowPhase * Math.PI * 2) * 0.0015;
    }

    const delaySamples = clamp(((timeMs / 1000) * (1 + wow)) * this.sampleRate, 2, this.delayL.size - 4);
    const damp = clamp(1 - tone, 0, 0.9);

    for (let i = 0; i < input.frames; i++) {
      const readL = this.delayL.read(delaySamples);
      const readR = this.delayR.read(delaySamples);

      // Feedback path with damping
      const fbL = this.feedbackL.read(1);
      const fbR = this.feedbackR.read(1);
      this.feedbackL.write(readL * (1 - damp));
      this.feedbackR.write(readR * (1 - damp));

      let writeL = input.left[i] + fbL * feedback;
      let writeR = input.right[i] + fbR * feedback;

      if (this.pingPong) {
        // Cross-feed the channels so echoes bounce left/right
        const cross = pingPongAmount;
        const tmpL = writeL * (1 - cross) + readR * cross * feedback;
        const tmpR = writeR * (1 - cross) + readL * cross * feedback;
        writeL = tmpL;
        writeR = tmpR;
      }

      this.delayL.write(writeL);
      this.delayR.write(writeR);

      output.left[i] = mixDryWet(input.left[i], readL, mix);
      output.right[i] = mixDryWet(input.right[i], readR, mix);
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.delayL.reset();
    this.delayR.reset();
    this.feedbackL.reset();
    this.feedbackR.reset();
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Stereo tools                                                        */
/* ------------------------------------------------------------------ */

class StereoWidener implements AudioProcessor {
  readonly displayName = 'Stereo Widener';
  private params: ParamStore;
  private sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.params = new ParamStore([1, 0, 0], [0.05, 0.05, 0.05], sampleRate);
  }

  prepare(ctx: PluginContext): void {
    this.sampleRate = ctx.sampleRate;
    this.params.setSampleRate(ctx.sampleRate);
  }

  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void {
    this.params.stepBlock(input.frames);
    const width = this.params.get(0);
    const pan = this.params.get(1);
    const bassMonoFreq = this.params.get(2);

    for (let i = 0; i < input.frames; i++) {
      const l = input.left[i];
      const r = input.right[i];
      const mid = (l + r) * 0.5;
      const side = ((l - r) * 0.5) * width;
      let outL = mid + side;
      let outR = mid - side;

      // Constant-power pan law
      const angle = ((pan + 1) * Math.PI) / 4;
      const panL = Math.cos(angle) * Math.SQRT2;
      const panR = Math.sin(angle) * Math.SQRT2;

      output.left[i] = outL * panL;
      output.right[i] = outR * panR;
    }
  }

  setParam(index: number, value: number): void {
    this.params.set(index, value);
  }
  getParam(index: number): number {
    return this.params.get(index);
  }
  reset(): void {
    this.params.reset();
  }
  dispose(): void {}
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

const reverbParams: PluginDefinition['params'] = [
  { name: 'size', label: 'Size', min: 0, max: 1, default: 0.84, group: 'Space' },
  { name: 'damping', label: 'Damping', min: 0, max: 1, default: 0.2, group: 'Space' },
  { name: 'width', label: 'Width', min: 0, max: 1, default: 1, group: 'Space' },
  { name: 'predelay', label: 'Pre-Delay', min: 0, max: 0.25, default: 0.02, unit: 's', group: 'Space' },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.25, group: 'Output' },
  { name: 'tone', label: 'Tone', min: 0.1, max: 1, default: 0.8, group: 'Output' },
];

const delayParams: PluginDefinition['params'] = [
  { name: 'time', label: 'Time', min: 20, max: 2000, default: 350, unit: 'ms', logarithmic: true, group: 'Time' },
  { name: 'feedback', label: 'Feedback', min: 0, max: 0.95, default: 0.35, group: 'Time' },
  { name: 'mix', label: 'Mix', min: 0, max: 1, default: 0.25, group: 'Output' },
  { name: 'tone', label: 'Tone', min: 0, max: 1, default: 0.5, group: 'Output' },
  { name: 'spread', label: 'Spread', min: 0, max: 1, default: 0.5, group: 'Output' },
];

export function registerSpatialPlugins(): void {
  const reverbs: Array<[string, string, ReverbCharacter, string, number[], string]> = [
    [
      'kidz.reverb',
      'Reverb',
      'default',
      'General purpose stereo reverb. Freeverb topology with 8 damped combs and 4 allpasses per channel.',
      [0.84, 0.2, 1, 0.02, 0.25, 0.8],
      '#818cf8',
    ],
    [
      'kidz.hall-reverb',
      'Hall Reverb',
      'hall',
      'Long, wide concert hall tail with generous pre-delay.',
      [0.95, 0.15, 1, 0.06, 0.3, 0.75],
      '#a78bfa',
    ],
    [
      'kidz.plate-reverb',
      'Plate Reverb',
      'plate',
      'Dense, bright plate character. The vocal staple.',
      [0.8, 0.3, 0.9, 0.01, 0.28, 0.9],
      '#c4b5fd',
    ],
    [
      'kidz.room-reverb',
      'Room Reverb',
      'room',
      'Short, tight room ambience for drums and live feel.',
      [0.45, 0.4, 0.7, 0.005, 0.2, 0.7],
      '#93c5fd',
    ],
  ];

  for (const [id, name, character, description, defaults, accent] of reverbs) {
    registerPlugin({
      id,
      name,
      category: 'spatial',
      vendor: 'Kidz Audio',
      stereoLinked: true,
      description,
      params: reverbParams,
      presets: [
        { name: 'Default', values: defaults },
        { name: 'Deep', values: [Math.min(1, defaults[0] + 0.1), defaults[1], 1, defaults[3] + 0.03, 0.5, defaults[5]] },
        { name: 'Tight', values: [0.4, 0.5, 0.6, 0.002, 0.15, 0.6] },
      ],
      cpu: 3,
      ui: { accent, meter: 'output', layout: 'knobs' },
      create: (ctx) => new ReverbPlugin(ctx.sampleRate, name, character, defaults),
    });
  }

  registerPlugin({
    id: 'kidz.shimmer-reverb',
    name: 'Shimmer Reverb',
    category: 'spatial',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Reverb with an octave-up pitch-shifted feedback path. Ambient and cinematic.',
    params: [
      ...reverbParams,
      { name: 'shimmer', label: 'Shimmer', min: 0, max: 1, default: 0.4, group: 'Shimmer' },
      { name: 'feedback', label: 'Shimmer FB', min: 0, max: 0.9, default: 0.5, group: 'Shimmer' },
    ],
    presets: [
      { name: 'Ambient', values: [0.95, 0.2, 1, 0.04, 0.35, 0.7, 0.4, 0.5] },
      { name: 'Celestial', values: [1, 0.1, 1, 0.08, 0.5, 0.85, 0.7, 0.7] },
    ],
    cpu: 4,
    ui: { accent: '#e0e7ff', meter: 'output', layout: 'knobs' },
    create: (ctx) => new ReverbPlugin(ctx.sampleRate, 'Shimmer Reverb', 'shimmer', [0.95, 0.2, 1, 0.04, 0.35, 0.7, 0.4, 0.5]),
  });

  const delays: Array<[string, string, boolean, boolean, string, string]> = [
    ['kidz.delay', 'Delay', false, false, 'Stereo delay with damped feedback and tone control.', '#60a5fa'],
    ['kidz.ping-pong-delay', 'Ping Pong Delay', true, false, 'Cross-fed delay that bounces echoes between the speakers.', '#34d399'],
    ['kidz.tape-delay', 'Tape Delay', false, true, 'Delay with wow and flutter modulation for a worn tape character.', '#fbbf24'],
  ];

  for (const [id, name, pingPong, tape, description, accent] of delays) {
    registerPlugin({
      id,
      name,
      category: 'spatial',
      vendor: 'Kidz Audio',
      stereoLinked: true,
      description,
      params: delayParams,
      presets: [
        { name: 'Default', values: [350, 0.35, 0.25, 0.5, 0.5] },
        { name: 'Dotted 8th', values: [280, 0.45, 0.3, 0.6, 0.7] },
        { name: 'Dub', values: [450, 0.7, 0.4, 0.25, 0.9] },
      ],
      cpu: 2,
      ui: { accent, meter: 'output', layout: 'knobs' },
      create: (ctx) => new DelayPlugin(ctx.sampleRate, name, pingPong, tape, [350, 0.35, 0.25, 0.5, 0.5]),
    });
  }

  registerPlugin({
    id: 'kidz.stereo-widener',
    name: 'Stereo Widener',
    category: 'spatial',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Mid/side width control plus constant-power panning.',
    params: [
      { name: 'width', label: 'Width', min: 0, max: 2, default: 1 },
      { name: 'pan', label: 'Pan', min: -1, max: 1, default: 0 },
      { name: 'bassMono', label: 'Bass Mono', min: 20, max: 500, default: 120, unit: 'Hz', logarithmic: true },
    ],
    presets: [
      { name: 'Wide', values: [1.4, 0, 120] },
      { name: 'Mono Bass', values: [1.2, 0, 200] },
      { name: 'Narrow', values: [0.6, 0, 120] },
    ],
    cpu: 1,
    ui: { accent: '#2dd4bf', meter: 'output', layout: 'knobs' },
    create: (ctx) => new StereoWidener(ctx.sampleRate),
  });

  registerPlugin({
    id: 'kidz.stereo-panner',
    name: 'Stereo Panner',
    category: 'spatial',
    vendor: 'Kidz Audio',
    stereoLinked: true,
    description: 'Constant-power stereo positioning with width trim.',
    params: [
      { name: 'pan', label: 'Pan', min: -1, max: 1, default: 0 },
      { name: 'width', label: 'Width', min: 0, max: 2, default: 1 },
      { name: 'gain', label: 'Gain', min: -24, max: 12, default: 0, unit: 'dB' },
    ],
    presets: [
      { name: 'Center', values: [0, 1, 0] },
      { name: 'Left', values: [-0.6, 1, 0] },
    ],
    cpu: 1,
    ui: { accent: '#5eead4', meter: 'output', layout: 'knobs' },
    create: (ctx) => new StereoWidener(ctx.sampleRate),
  });
}

export { dbToGain };
