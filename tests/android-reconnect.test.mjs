import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');

test('Android capture keeps a session alive for transient network loss', async () => {
  const source = await read('android/app/src/main/java/local/lanaudio/AudioService.java');
  assert.match(source, /requestReconnect\(/);
  assert.match(source, /RECONNECT_MAX_DELAY_MS/);
  assert.match(source, /while \(!canceled\.get\(\)\)/);
  assert.doesNotMatch(source, /lastWrite > 8000\).*cancel\("传音超时/);
  assert.match(source, /正在自动重连/);
});

test('Android discovery includes directed interface broadcasts and remembered computer', async () => {
  const source = await read('android/app/src/main/java/local/lanaudio/MainActivity.java');
  assert.match(source, /NetworkInterface\.getNetworkInterfaces\(\)/);
  assert.match(source, /getBroadcast\(\)/);
  assert.match(source, /addDiscoveryTarget|discoveryTargets/);
  assert.match(source, /getPreferences\(MODE_PRIVATE\).*address/);
});

test('Android manifest permits Wi-Fi broadcast discovery', async () => {
  const source = await read('android/app/src/main/AndroidManifest.xml');
  assert.match(source, /android\.permission\.ACCESS_NETWORK_STATE/);
  assert.match(source, /android\.permission\.CHANGE_WIFI_MULTICAST_STATE/);
});
