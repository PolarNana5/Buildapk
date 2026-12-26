export type BiquadKind =
  | 'lowpass'
  | 'highpass'
  | 'bandpass'
  | 'notch'
  | 'allpass'
  | 'peaking'
  | 'lowshelf'
  | 'highshelf';

/** Transport snapshot handed to processors once per block. */
export interface TransportInfo {
  bpm: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  /** absolute sample position on the timeline */
  sampleTime: number;
  /** position inside the current bar, in samples */
  sampleInBar: number;
  isPlaying: boolean;
  isRendering: boolean;
  /** 0 = none, 0.5 = classic MPC swing */
  swing: number;
}

export interface PluginContext {
  sampleRate: number;
  maxBlockSize: number;
  transport: TransportInfo;
}

/** A stereo block of audio. Plugins may read and write the same buffers. */
export interface AudioBlock {
  readonly left: Float32Array;
  readonly right: Float32Array;
  /** mutable: a processor may report a shorter block than it was given */
  frames: number;
}

export interface AudioProcessor {
  readonly displayName: string;
  prepare(ctx: PluginContext): void;
  process(input: AudioBlock, output: AudioBlock, ctx: PluginContext): void;
  setParam(index: number, value: number): void;
  getParam(index: number): number;
  reset(): void;
  dispose(): void;
}

export interface PluginParamSpec {
  name: string;
  label: string;
  min: number;
  max: number;
  default: number;
  unit?: string;
  /** logarithmic taper — true for frequency and time controls */
  logarithmic?: boolean;
  /** discrete choices rendered as a segmented control instead of a knob */
  steps?: string[];
  /** value that reads as "off" on the UI (e.g. 0% mix) */
  bypassValue?: number;
  group?: string;
}

export interface PluginPreset {
  name: string;
  values: number[];
}

export type PluginCategory =
  | 'distortion'
  | 'eq'
  | 'dynamics'
  | 'spatial'
  | 'modulation'
  | 'vocal'
  | 'sigilkore'
  | 'hardstyle'
  | 'breakcore'
  | 'synth'
  | 'sampler'
  | 'utility'
  | 'mastering';

export interface PluginUiHint {
  /** short accent color per plugin family, used by the rack UI */
  accent?: string;
  /** meter to draw: input, output, gain reduction, spectrum */
  meter?: 'input' | 'output' | 'gr' | 'spectrum' | 'none';
  layout?: 'knobs' | 'grid' | 'xy';
}

export interface PluginDefinition {
  id: string;
  name: string;
  category: PluginCategory;
  vendor: string;
  description: string;
  params: PluginParamSpec[];
  presets: PluginPreset[];
  ui?: PluginUiHint;
  create(ctx: PluginContext): AudioProcessor;
  /** true for instruments: they generate audio instead of processing it */
  isInstrument?: boolean;
  /**
   * True when the processor deliberately links the two channels — a compressor
   * or limiter applies one gain to both so the stereo image does not shift.
   * The channel-independence test exempts these.
   */
  stereoLinked?: boolean;
  /** informational CPU weight 1..5, shown in the plugin browser */
  cpu?: number;
}
