import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {spawn, spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {createRelay} from '../server.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'android/app/src/main/java');
const tests = join(root, 'android/app/src/test/java/local/lanaudio');
const jdk = join(root, '.tools/jdk-17.0.17+10/bin');
function executable(name) {
  const local = join(jdk, name + (process.platform === 'win32' ? '.exe' : ''));
  return existsSync(local) ? local : name;
}
function run(name, args) {
  const command = executable(name);
  const result = spawnSync(command, args, {encoding: 'utf8', windowsHide: true, timeout: 30000});
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

test('Android reconnection, trust and discovery behaviour on the JVM', {timeout: 30000}, async t => {
  const classes = await mkdtemp(join(tmpdir(), 'lan-audio-jvm-'));
  try {
    run('javac', ['-J-Dfile.encoding=UTF-8', '-encoding', 'UTF-8', '-d', classes, '-sourcepath', source,
      ...['AndroidReconnectTest.java', 'PhoneAudioServerTest.java', 'PhoneAudioFixture.java'].map(name => join(tests, name))]);
    assert.match(run('java', ['-cp', classes, 'local.lanaudio.AndroidReconnectTest']), /passed/);
    await t.test('A phone requires explicit approval, then resumes only its current live capture', () => {
      assert.match(run('java', ['-cp', classes, 'local.lanaudio.PhoneAudioServerTest']), /passed/);
    });
    await t.test('Java verifies both proofs, sends a PCM frame and sees the PC revoke it', async () => {
      await verifyRelay(classes);
    });
  } finally {
    await rm(classes, {recursive: true, force: true});
  }
});

test('Android manifest permits Wi-Fi broadcast discovery and disables backup', async () => {
  const manifest = await readFile(join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android\.permission\.ACCESS_NETWORK_STATE/);
  assert.match(manifest, /android\.permission\.CHANGE_WIFI_MULTICAST_STATE/);
  assert.match(manifest, /android:allowBackup="false"/);
});


async function verifyRelay(classes) {
  const relays = [createRelay({code: '123456'}).server, createRelay({code: '654321'}).server];
  let probe;
  try {
    await Promise.all(relays.map(server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))));
    const [pc, other] = relays.map(server => 'http://127.0.0.1:' + server.address().port);
    const post = (base, path, data) => fetch(base + path, {method: 'POST', body: JSON.stringify(data),
      headers: {'Content-Type': 'application/json', Origin: base}, signal: AbortSignal.timeout(4000)});
    const paired = await (await post(pc, '/api/pair', {code: '123456', remember: true})).json();
    assert.ok(paired.deviceId && paired.deviceSecret);
    probe = spawn(executable('java'), ['-cp', classes, 'local.lanaudio.AndroidReconnectTest', String(relays[0].address().port)],
      {windowsHide: true, timeout: 10000});
    const ended = once(probe, 'exit');
    const lines = createInterface({input: probe.stdout})[Symbol.asyncIterator]();
    const send = (...fields) => probe.stdin.write(fields.join('\n') + '\n');
    const read = async () => {
      const next = await lines.next();
      assert.equal(next.done, false, 'Java relay probe ended unexpectedly');
      return next.value;
    };
    send(paired.deviceId, paired.deviceSecret);
    const first = {deviceId: paired.deviceId, clientNonce: await read()};
    assert.ok(/^[a-f0-9]{32}$/.test(first.clientNonce));
    const stranger = await post(other, '/api/reconnect', first);
    assert.ok([401, 403].includes(stranger.status));
    send(stranger.status, (await stranger.json()).revocationProof ?? '');
    const challenge = await (await post(pc, '/api/reconnect', first)).json();
    send(challenge.serverNonce, challenge.proof);
    const second = {...first, serverNonce: challenge.serverNonce, proof: await read()};
    const result = await post(pc, '/api/reconnect', second);
    assert.equal(result.status, 200);
    const session = await result.json();
    send(session.token, session.proof);
    assert.equal(await read(), 'streaming');
    let status;
    for (let i = 0; i < 20; i++) {
      status = await (await fetch(pc + '/api/status', {headers: {Authorization: 'Bearer ' + session.token}})).json();
      if (status.bytes === 960) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(status.activeStreamId, 'android-java');
    assert.equal(status.bytes, 960);
    assert.equal((await post(pc, '/api/forget-devices', {})).status, 200);
    const revoked = await post(pc, '/api/reconnect', first);
    assert.ok([401, 403].includes(revoked.status));
    const proof = (await revoked.json()).revocationProof;
    assert.ok(proof, 'the PC must distinguish a deliberate revocation from an unknown device');
    send(revoked.status, proof);
    assert.equal(await read(), 'stopped');
    assert.equal((await ended)[0], 0);
  } finally {
    if (probe && probe.exitCode === null) probe.kill();
    await Promise.all(relays.map(server => new Promise(resolve => {
      server.closeAllConnections();
      server.close(resolve);
    })));
  }
}
