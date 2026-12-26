#!/usr/bin/env node
/**
 * Renders the demo project to a WAV file.
 *
 *   npm run render:demo
 *
 * The project is built by tools/demo-entry.ts and rendered through the same
 * KidzEngine the app uses for export, so this exercises the real path:
 * @kidz/core project model -> channel strips -> plugin chains -> master bus ->
 * stereo buffer. esbuild bundles the TypeScript once, the same way the mobile
 * test harness does.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const entry = resolve(here, 'demo-entry.ts');
const bundle = resolve(here, '.demo.bundle.mjs');
const output = resolve(root, 'assets', 'demo.wav');

const SAMPLE_RATE = Number(process.env.KIDZ_SAMPLE_RATE ?? 44100);

/** 16-bit stereo PCM WAV, matching the app's encoder. */
function encodeWav(left, right, sampleRate) {
  const frames = left.length;
  const dataSize = frames * 4;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(2, 22); // stereo
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buffer.writeInt16LE(Math.round(l * 32767), offset);
    buffer.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }
  return buffer;
}

function stats(left, right) {
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < left.length; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    sum += left[i] * left[i] + right[i] * right[i];
  }
  return { peak, rms: Math.sqrt(sum / (left.length * 2)) };
}

async function main() {
  console.log('Bundling demo entry…');
  await build({
    entryPoints: [entry],
    outfile: bundle,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'warning',
    alias: {
      '@kidz/core': resolve(root, 'packages/core/src/index.ts'),
      '@kidz/dsp': resolve(root, 'packages/dsp/src/index.ts'),
    },
  });

  const { renderDemo } = await import(bundle);

  console.log(`Rendering at ${SAMPLE_RATE} Hz…`);
  const started = Date.now();
  const result = renderDemo(SAMPLE_RATE);
  const elapsed = Date.now() - started;

  const { peak, rms } = stats(result.left, result.right);
  const seconds = result.frames / result.sampleRate;

  if (!Number.isFinite(peak) || peak === 0) {
    throw new Error('render produced silence or NaN — the demo is broken');
  }

  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, encodeWav(result.left, result.right, result.sampleRate));

  console.log('');
  console.log(`  frames    ${result.frames}`);
  console.log(`  duration  ${seconds.toFixed(2)} s`);
  console.log(`  peak      ${peak.toFixed(3)}`);
  console.log(`  rms       ${rms.toFixed(4)}`);
  console.log(`  render    ${elapsed} ms (${(result.frames / result.sampleRate / (elapsed / 1000)).toFixed(1)}x realtime)`);
  console.log('');
  console.log(`Wrote ${output}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
