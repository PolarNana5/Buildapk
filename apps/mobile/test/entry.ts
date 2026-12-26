/**
 * Test entry point.
 *
 * Re-exports the app's audio engine wrapper together with the core project
 * model, so the tests get one shared bundle (and therefore one shared plugin
 * registry) rather than two separately bundled copies.
 */
export * from '../src/audio/engine';
export * from '@kidz/core';
