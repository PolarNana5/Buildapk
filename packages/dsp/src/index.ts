export * from './types.js';
export * from './buffer.js';
export * from './registry.js';
export * from './dsp/math.js';
export * from './dsp/biquad.js';
export * from './dsp/svf.js';
export * from './dsp/oscillator.js';
export * from './dsp/envelope.js';
export * from './dsp/pitch-detect.js';
export * from './effects/base.js';
export * from './effects/pitch.js';
export * from './effects/vocal.js';
export * from './synth.js';
export * from './instruments/drum.js';
export * from './engine.js';

import { registerDistortionPlugins } from './effects/distortion.js';
import { registerEqPlugins } from './effects/eq.js';
import { registerDynamicsPlugins } from './effects/dynamics.js';
import { registerSpatialPlugins } from './effects/spatial.js';
import { registerModulationPlugins } from './effects/modulation.js';
import { registerVocalPlugins } from './effects/vocal.js';
import { registerUndergroundPlugins } from './effects/underground.js';
import { registerSynthPlugins } from './synth.js';
import { registerDrumPlugins } from './instruments/drum.js';

let registered = false;

/** Idempotent — safe to call from every entry point. */
export function registerBuiltinPlugins(): void {
  if (registered) return;
  registered = true;
  registerDistortionPlugins();
  registerEqPlugins();
  registerDynamicsPlugins();
  registerSpatialPlugins();
  registerModulationPlugins();
  registerVocalPlugins();
  registerUndergroundPlugins();
  registerSynthPlugins();
  registerDrumPlugins();
}
