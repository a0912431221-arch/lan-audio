import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRelease } from '../website/release-config.mjs';

export function validateVersionSet({ release, packageVersion, androidVersion, androidVersionCode, desktopVersion, tag }) {
  assert.match(release.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'Invalid version');
  assert.equal(packageVersion, release.version, 'Root package version differs from release manifest');
  assert.equal(androidVersion, release.version, 'Android version differs from release manifest');
  assert.equal(androidVersionCode, release.androidVersionCode, 'Android versionCode differs from release manifest');
  if (desktopVersion !== undefined) assert.equal(desktopVersion, release.version, 'Windows desktop version differs from release manifest');
  if (tag !== undefined) {
    assert.equal(tag, `v${release.version}`, 'Release tag must exactly match the manifest version');
    assert.ok(desktopVersion, 'Windows desktop metadata is required for a tagged release');
  }
  return true;
}
export function validateRepository(root, { tag, repository } = {}) {
  const release = JSON.parse(readFileSync(path.join(root, 'website/release.json'), 'utf8'));
  resolveRelease(release, null);
  const android = readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
  const packageVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const desktopFile = path.join(root, 'desktop/package.json');
  const desktopVersion = existsSync(desktopFile) ? JSON.parse(readFileSync(desktopFile, 'utf8')).version : undefined;
  validateVersionSet({ release, packageVersion, androidVersion: android.match(/versionName\s+['"]([^'"]+)['"]/)?.[1],
    androidVersionCode: Number(android.match(/versionCode\s+(\d+)/)?.[1]), desktopVersion, tag });
  if (repository) {
    assert.equal(repository, release.repository, 'Repository differs from the release manifest');
    assert.equal(release.repositoryConfirmed, true, 'Confirm the repository before publishing a release');
  }
  return release;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), option = key => { const index = args.indexOf(key); return index < 0 ? undefined : args[index + 1]; };
  const release = validateRepository(fileURLToPath(new URL('../', import.meta.url)), { tag: option('--tag'), repository: option('--repository') });
  console.log(`Release versions agree: ${release.version} (Android code ${release.androidVersionCode})`);
}
