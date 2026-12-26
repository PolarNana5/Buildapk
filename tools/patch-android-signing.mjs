#!/usr/bin/env node
/**
 * Points the Android release build at a real signing key.
 *
 * `expo prebuild` leaves the release build type signed with the debug key. That
 * produces an installable APK, which is fine for a first build, but every build
 * then shares one key that is public knowledge — useless for distribution.
 *
 * Run this after `expo prebuild` and before `./gradlew assembleRelease`.
 *
 *   ANDROID_KEYSTORE_BASE64=... \
 *   ANDROID_STORE_PASSWORD=... \
 *   ANDROID_KEY_ALIAS=... \
 *   ANDROID_KEY_PASSWORD=... \
 *   node tools/patch-android-signing.mjs
 *
 * With no environment set it does nothing and exits 0, so the same workflow
 * works before and after the secrets exist.
 */
import { copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const appDir = resolve(process.cwd());
const gradlePath = resolve(appDir, 'android/app/build.gradle');

if (!existsSync(gradlePath)) {
  console.error(`No android/app/build.gradle under ${appDir}.`);
  console.error('Run this from apps/mobile, after `npx expo prebuild --platform android`.');
  process.exit(1);
}

const base64 = process.env.ANDROID_KEYSTORE_BASE64?.replace(/\s+/g, '');
const storePassword = process.env.ANDROID_STORE_PASSWORD;
const keyAlias = process.env.ANDROID_KEY_ALIAS;
const keyPassword = process.env.ANDROID_KEY_PASSWORD;

if (!base64 || !storePassword || !keyAlias || !keyPassword) {
  const missing = [
    !base64 && 'ANDROID_KEYSTORE_BASE64',
    !storePassword && 'ANDROID_STORE_PASSWORD',
    !keyAlias && 'ANDROID_KEY_ALIAS',
    !keyPassword && 'ANDROID_KEY_PASSWORD',
  ].filter(Boolean);
  console.log(`No release signing configured (${missing.join(', ')}).`);
  console.log('The release APK will be signed with the debug key — installable,');
  console.log('but not distributable. See tools/generate-keystore.mjs.');
  process.exit(0);
}

let gradle = readFileSync(gradlePath, 'utf8');

if (gradle.includes('signingConfigs.release')) {
  console.log('build.gradle already points at the release key. Nothing to do.');
  process.exit(0);
}

// 1. Write the keystore next to the debug one.
const keystorePath = resolve(appDir, 'android/app/release.keystore');
writeFileSync(keystorePath, Buffer.from(base64, 'base64'));
console.log(`Wrote ${keystorePath} (${existsSync(keystorePath) ? 'ok' : 'failed'})`);

// 2. Add a release signing config. The debug block is matched by its exact
//    shape so the insertion point is unambiguous.
const debugConfig = `        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }`;

if (!gradle.includes(debugConfig)) {
  console.error('Could not find the debug signing block in build.gradle.');
  console.error('The prebuild template changed — patch this script to match.');
  process.exit(1);
}

const releaseConfig = `${debugConfig}
        release {
            storeFile file('release.keystore')
            storePassword '${storePassword.replace(/'/g, "\\'")}'
            keyAlias '${keyAlias.replace(/'/g, "\\'")}'
            keyPassword '${keyPassword.replace(/'/g, "\\'")}'
        }`;

gradle = gradle.replace(debugConfig, releaseConfig);

// 3. Point the release build type at it. The search has to start inside
//    `buildTypes {`, because step 2 just inserted a `release {` of its own into
//    `signingConfigs` and a plain indexOf finds that one first — which would
//    silently move the debug build type onto the release key.
const buildTypesStart = gradle.indexOf('    buildTypes {');
if (buildTypesStart === -1) {
  console.error('Could not find the buildTypes block in build.gradle.');
  process.exit(1);
}
const releaseBlockStart = gradle.indexOf('        release {', buildTypesStart);
if (releaseBlockStart === -1) {
  console.error('Could not find the release build type in build.gradle.');
  process.exit(1);
}

const before = gradle.slice(0, releaseBlockStart);
const after = gradle.slice(releaseBlockStart);
const patched = after.replace(
  'signingConfig signingConfigs.debug',
  'signingConfig signingConfigs.release',
);

if (patched === after) {
  console.error('Found the release block but no `signingConfig signingConfigs.debug` inside it.');
  process.exit(1);
}

writeFileSync(gradlePath, before + patched);
console.log('Release build type now uses signingConfigs.release.');
