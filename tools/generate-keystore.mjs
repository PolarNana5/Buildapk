#!/usr/bin/env node
/**
 * Generates the release keystore and prints the GitHub secrets to paste.
 *
 *   node tools/generate-keystore.mjs
 *
 * Writes `android-release.keystore` in the repository root (gitignored) and
 * prints a base64 blob plus the four secrets the workflow expects. Run this
 * once, store the values, then keep the file safe — losing it means you can
 * never ship an update to an installed build.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const root = resolve(import.meta.dirname, '..');
const keystore = resolve(root, 'android-release.keystore');

const password = process.env.KIDZ_KEYSTORE_PASSWORD ?? randomBytes(12).toString('base64url');
const alias = 'kidzstudio';

if (existsSync(keystore)) {
  console.error(`${keystore} already exists. Delete it first if you really want a new key.`);
  process.exit(1);
}

console.log('Generating a 2048-bit RSA key, valid for 10 000 days…');
execFileSync(
  'keytool',
  [
    '-genkeypair',
    '-v',
    '-keystore', keystore,
    '-alias', alias,
    '-keyalg', 'RSA',
    '-keysize', '2048',
    '-validity', '10000',
    '-storepass', password,
    '-keypass', password,
    '-dname', 'CN=KIDZ STUDIO, OU=Studio, O=kidzstudio, C=BR',
  ],
  { stdio: 'inherit' },
);

const base64 = readFileSync(keystore).toString('base64');

console.log('');
console.log('Keystore written to:', keystore);
console.log('');
console.log('Add these four secrets in GitHub → Settings → Secrets and variables → Actions:');
console.log('');
console.log(`  ANDROID_KEYSTORE_BASE64 = ${base64.slice(0, 48)}…  (${base64.length} chars, full value below)`);
console.log(`  ANDROID_STORE_PASSWORD  = ${password}`);
console.log(`  ANDROID_KEY_ALIAS       = ${alias}`);
console.log(`  ANDROID_KEY_PASSWORD    = ${password}`);
console.log('');
console.log('Full base64 value (copy this one):');
console.log('');
console.log(base64);
console.log('');
console.log('Back up android-release.keystore somewhere safe. Without it you cannot');
console.log('publish an update over an existing install.');
