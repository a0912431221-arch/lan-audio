import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Verify the actual distributable, not just its source manifest or console encoding.
const root = fileURLToPath(new URL('../../', import.meta.url));
const release = JSON.parse(readFileSync(path.join(root, 'website/release.json'), 'utf8'));
const apk = path.join(root, 'dist/lan-audio-debug.apk');
const tools = path.join(root, '.tools');
const buildTools = path.join(tools, 'android-sdk/build-tools/35.0.0');
const jdk = path.join(tools, 'jdk-17.0.17+10/bin');
function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}
const badging = run(path.join(buildTools, 'aapt2.exe'), ['dump', 'badging', apk]);
const manifest = run(path.join(buildTools, 'aapt2.exe'), ['dump', 'xmltree', apk, '--file', 'AndroidManifest.xml']);
const signature = run(path.join(jdk, 'java.exe'), ['-jar', path.join(buildTools, 'lib/apksigner.jar'), 'verify', '--verbose', '--print-certs', apk]);
assert.ok(badging.includes(`package: name='local.lanaudio' versionCode='${release.androidVersionCode}' versionName='${release.version}'`), 'APK version differs from the canonical release manifest');
assert.match(badging, /(?:minSdkVersion|sdkVersion):'29'/);
assert.match(badging, /targetSdkVersion:'35'/);
assert.match(badging, /application-label:'局域听'/);
assert.match(badging, /application: label='局域听' icon='res\/.+'/);
assert.match(badging, /launchable-activity: name='local\.lanaudio\.MainActivity'\s+label='局域听' icon='res\/.+'/);
assert.match(manifest, /local\.lanaudio\.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION/);
assert.match(manifest, /protectionLevel[^\n]*=0x0*2\b/);
assert.doesNotMatch(manifest, /local\.lanaudio\.permission\.INTERNAL_STATUS/);
assert.match(signature, /Verified using v2 scheme[^\n]*true/);
const certPem = run(path.join(jdk, 'keytool.exe'), ['-exportcert', '-rfc', '-keystore', path.join(tools, 'debug.keystore'), '-alias', 'androiddebugkey', '-storepass', 'android']);
const certBody = certPem.match(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/);
assert.ok(certBody, 'Could not read the existing debug certificate');
const certHash = createHash('sha256').update(Buffer.from(certBody[1].replace(/\s/g, ''), 'base64')).digest('hex');
assert.ok(signature.includes('certificate SHA-256 digest: ' + certHash), 'APK does not use the existing debug key');
const lintXml = readFileSync(path.join(root, 'android/app/build/reports/lint-results-debug.xml'), 'utf8');
assert.doesNotMatch(lintXml, /severity="(?:Error|Fatal)"/);
const warningIds = [...lintXml.matchAll(/<issue\s+id="([^"]+)"\s+severity="Warning"/g)].map(match => match[1]);
const summary = {
  apk, bytes: statSync(apk).size,
  sha256: createHash('sha256').update(readFileSync(apk)).digest('hex'),
  versionCode: release.androidVersionCode, versionName: release.version, package: 'local.lanaudio', label: '局域听',
  launcher: 'local.lanaudio.MainActivity', minSdk: 29, targetSdk: 35,
  v2Signature: true, existingDebugCertificateSha256: certHash,
  lintErrors: 0, lintWarningIds: warningIds,
  deviceAudioVerified: false
};
writeFileSync(path.join(tools, `apk-badging-${release.version}.txt`), badging, 'utf8');
writeFileSync(path.join(tools, `apk-manifest-${release.version}.txt`), manifest, 'utf8');
writeFileSync(path.join(tools, `apk-signature-${release.version}.txt`), signature, 'utf8');
writeFileSync(path.join(tools, `apk-verification-${release.version}.json`), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));
