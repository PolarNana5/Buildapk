const { getDefaultConfig } = require('expo/metro-config');
const { resolve: metroResolve } = require('metro-resolver');
const path = require('path');

const config = getDefaultConfig(__dirname);

// The workspace packages live outside this app folder, so Metro has to be told
// where to look for them. They are mapped to their TypeScript entry points in
// `src/` rather than to `dist/`, so the app bundles straight from source and
// never depends on a build step having been run first.
const projectRoot = path.resolve(__dirname, '../..');

config.watchFolders = [projectRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(__dirname, 'node_modules'),
];

config.resolver.extraNodeModules = {
  '@kidz/dsp': path.resolve(projectRoot, 'packages/dsp/src/index.ts'),
  '@kidz/core': path.resolve(projectRoot, 'packages/core/src/index.ts'),
};

// The workspace packages are authored as NodeNext ESM, so their internal
// imports carry explicit `.js` specifiers that actually point at `.ts` files.
// Metro resolves specifiers literally and cannot find them, so retry any
// failing `.js` specifier without its extension and let Metro's own source
// extension list pick up the TypeScript file.
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = defaultResolveRequest
    ? (ctx, name) => defaultResolveRequest(ctx, name, platform)
    : (ctx, name) => metroResolve(ctx, name, platform);

  try {
    return resolve(context, moduleName);
  } catch (error) {
    if (moduleName.endsWith('.js')) {
      try {
        return resolve(context, moduleName.slice(0, -3));
      } catch {
        // fall through to the original error
      }
    }
    throw error;
  }
};

module.exports = config;
