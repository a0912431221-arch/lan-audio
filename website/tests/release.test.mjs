import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRelease } from '../release-config.mjs';
const config = { version: '0.1.1', repository: 'owner/app', repositoryConfirmed: true, assets: {
  windows: { filename: 'lan-audio-windows-x64.exe' }, android: { filename: 'lan-audio-debug.apk' }
} };
const release = { tag_name: 'v0.1.1', draft: false, published_at: '2026-12-06T00:00:00Z', assets: [
  { name: 'lan-audio-windows-x64.exe', size: 1024, browser_download_url: 'https://github.com/owner/app/releases/download/v0.1.1/lan-audio-windows-x64.exe' },
  { name: 'lan-audio-debug.apk', size: 2048, browser_download_url: 'https://github.com/owner/app/releases/download/v0.1.1/lan-audio-debug.apk' }
] };
test('published version produces exact binary download URLs', () => {
  const result = resolveRelease(config, release);
  assert.equal(result.windows.url, 'https://github.com/owner/app/releases/download/v0.1.1/lan-audio-windows-x64.exe');
  assert.equal(result.android.url, 'https://github.com/owner/app/releases/download/v0.1.1/lan-audio-debug.apk');
  assert.equal(result.android.bytes, 2048);
  assert.equal(result.complete, true);
});
test('unconfirmed repository, draft and mismatched versions never advertise binary links', () => {
  assert.equal(resolveRelease({ ...config, repositoryConfirmed: false }, release).android.url, null);
  assert.equal(resolveRelease(config, { ...release, draft: true }).windows.url, null);
  assert.equal(resolveRelease(config, { ...release, tag_name: 'v9.9.9' }).android.url, null);
});
test('missing or redirected assets cannot create false download buttons', () => {
  assert.equal(resolveRelease(config, { ...release, assets: release.assets.slice(0, 1) }).android.url, null);
  assert.equal(resolveRelease(config, { ...release, assets: [{ ...release.assets[0], browser_download_url: 'https://attacker.example/app.exe' }] }).windows.url, null);
  assert.throws(() => resolveRelease({ ...config, repository: '../bad/repo' }, release), /repository/);
});
