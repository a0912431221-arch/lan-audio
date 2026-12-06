import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const release = JSON.parse(readFileSync(path.join(root, 'website/release.json'), 'utf8'));
const buildTools = path.join(root, '.tools/android-sdk/build-tools/35.0.0');
const apk = path.join(root, 'dist', release.assets.android.filename);
function run(command, args) { const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 30000 }); if (result.error) throw result.error; assert.equal(result.status, 0, result.stderr); return result.stdout; }
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java.exe') : path.join(root, '.tools/jdk-17.0.17+10/bin/java.exe');
const signature = run(java, ['-jar', path.join(buildTools, 'lib/apksigner.jar'), 'verify', '--verbose', '--print-certs', apk]);
assert.match(signature, /Verified using v2 scheme[^\n]*true/);
const expected = (process.env.ANDROID_SIGNING_CERT_SHA256 || release.androidCertificateSha256 || '').replace(/:/g, '').toLowerCase();
assert.match(expected, /^[a-f0-9]{64}$/, 'Configure ANDROID_SIGNING_CERT_SHA256 before releasing');
assert.ok(signature.includes('certificate SHA-256 digest: ' + expected), 'The APK certificate differs from the configured stable certificate');
const badging = run(path.join(buildTools, 'aapt2.exe'), ['dump', 'badging', apk]);
assert.ok(badging.includes(`package: name='local.lanaudio' versionCode='${release.androidVersionCode}' versionName='${release.version}'`), 'APK version differs from the release manifest');
assert.ok(badging.includes("application-label:'局域听'"), 'APK app label is invalid');
const metadata = { version: release.version, versionCode: release.androidVersionCode, filename: release.assets.android.filename,
  bytes: statSync(apk).size, sha256: createHash('sha256').update(readFileSync(apk)).digest('hex'), certificateSha256: expected,
  signing: 'Maintainer-provided stable key; development test build', deviceAudioVerified: false };
writeFileSync(path.join(root, 'dist/android-release-metadata.json'), JSON.stringify(metadata, null, 2) + '\n');
console.log(JSON.stringify(metadata, null, 2));
