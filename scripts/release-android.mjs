#!/usr/bin/env node
// Puts a finished Android build on your site. It copies the APK into public/app/ and writes the update manifest next to it;
// then `npm run deploy` publishes both, so tapping /install gets the new app and installed apps update themselves.
//   node scripts/release-android.mjs <apk> <versionCode> <versionName> [--mandatory] [--force] [release note ...]
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const flags = new Set(args.filter(arg => arg.startsWith('--')));
const [apk, versionCode, versionName, ...releaseNotes] = args.filter(arg => !arg.startsWith('--'));
const MAX = 24 * 1024 * 1024; // Cloudflare's limit for one static file is 25 MiB
if (!apk || !/^\d+$/.test(versionCode ?? '') || !versionName) {
  console.error('Usage: node scripts/release-android.mjs <apk> <versionCode> <versionName> [--mandatory] [--force] [release note ...]');
  process.exit(1);
}
const bytes = readFileSync(resolve(apk));
if (bytes.length < 1024 || bytes.length > MAX || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
  console.error(`That does not look like an APK (it must be a zip file under ${MAX / 1048576} MB).`);
  process.exit(1);
}
const dir = resolve(import.meta.dirname, '../public/app');
const manifestPath = resolve(dir, 'latest.json');
if (existsSync(manifestPath) && !flags.has('--force')) {
  const current = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (Number(versionCode) <= current.versionCode) {
    console.error(`versionCode must be higher than ${current.versionCode} (apps only update upwards). Use --force to override.`);
    process.exit(1);
  }
}
mkdirSync(dir, { recursive: true });
const sha256 = createHash('sha256').update(bytes).digest('hex');
writeFileSync(resolve(dir, 'Partners.apk'), bytes);
writeFileSync(manifestPath, `${JSON.stringify({ versionCode: Number(versionCode), versionName, releaseNotes: releaseNotes.slice(0, 12), mandatory: flags.has('--mandatory'), sha256, size: bytes.length }, null, 2)}\n`);
console.log(`Prepared Partners ${versionName} (code ${versionCode}, sha256 ${sha256.slice(0, 12)}…). Now run: npm run deploy`);
