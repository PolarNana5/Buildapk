/**
 * Bundles the app's audio engine wrapper (and its workspace dependencies) into
 * a single ESM file so it can be exercised by node:test without a bundler.
 *
 * The engine module imports only @kidz/dsp and @kidz/core — no React Native —
 * so it runs headless, which is exactly what makes the audio path testable.
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '../../..');

await build({
  entryPoints: [path.resolve(here, 'entry.ts')],
  outfile: path.resolve(here, '.engine.bundle.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  sourcemap: false,
  logLevel: 'warning',
  alias: {
    '@kidz/dsp': path.resolve(projectRoot, 'packages/dsp/src/index.ts'),
    '@kidz/core': path.resolve(projectRoot, 'packages/core/src/index.ts'),
  },
});

console.log('engine bundle written');
