import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVersionSet } from '../../scripts/release-validate.mjs';
const fixture = {
  release: { version: '0.1.1', androidVersionCode: 2 }, packageVersion: '0.1.1',
  androidVersion: '0.1.1', androidVersionCode: 2, desktopVersion: '0.1.1', tag: 'v0.1.1'
};
test('one release version matches both apps and the requested tag', () => { assert.equal(validateVersionSet(fixture), true); });
test('mismatched package, Android code, desktop and tag block a release', () => {
  assert.throws(() => validateVersionSet({ ...fixture, packageVersion: '0.1.0' }), /package/);
  assert.throws(() => validateVersionSet({ ...fixture, androidVersionCode: 1 }), /Android/);
  assert.throws(() => validateVersionSet({ ...fixture, desktopVersion: '0.2.0' }), /desktop/);
  assert.throws(() => validateVersionSet({ ...fixture, tag: 'v0.1.0' }), /tag/);
  assert.throws(() => validateVersionSet({ ...fixture, tag: 'v0.1.1; echo secret' }), /tag/);
});
