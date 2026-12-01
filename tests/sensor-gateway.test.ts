import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
// @ts-expect-error Runtime Node gateway.
import { createLiveGateway, sshInvocation, validateConfig } from '../scripts/live-gateway.mjs';

function config() {
  const c = JSON.parse(readFileSync(new URL('../pc2.example.json', import.meta.url), 'utf8'));
  c.enabled = true;
  c.identityFile = resolve(tmpdir(), 'g1-test-existing-key');
  c.rosSetups = ['/opt/ros/foxy/setup.bash'];
  for (const ch of Object.keys(c.channels)) c.channels[ch].verified = true;
  return c;
}

test('camera receivers need no ROS setup and only supported sensor-specific parameters are accepted', () => {
  const c = config();
  for (const ch of ['depth', 'rgb'])
    assert.ok(!sshInvocation(c, ch).at(-1).includes('/opt/ros/foxy/setup.bash'));
  for (const ch of ['environment', 'lidar', 'imu', 'telemetry'])
    assert.ok(sshInvocation(c, ch).at(-1).includes('/opt/ros/foxy/setup.bash'));
  for (const field of [
    { multicastGroup: '127.0.0.1' },
    { interface: 'eth0 ! filesrc' },
    { udpPort: 0 },
  ]) {
    const invalid = structuredClone(c);
    Object.assign(invalid.channels.rgb, field);
    assert.throws(() => validateConfig(invalid, 'rgb'));
  }
  const imu = structuredClone(c);
  imu.channels.imu.sources[1] = imu.channels.imu.sources[0];
  assert.throws(() => validateConfig(imu, 'imu'));
  c.channels.depth.standbyCapture = true;
  assert.throws(() => validateConfig(c, 'depth'));
  c.channels.depth.serialNumber = '123456789';
  c.channels.depth.standbyMaxSeconds = 0;
  assert.throws(() => validateConfig(c, 'depth'));
  c.channels.depth.standbyMaxSeconds = 5;
  assert.equal(validateConfig(c, 'depth').standbyMaxSeconds, 5);
});

test('new standby configuration requires explicit activation at POST time even after a passive status check', async () => {
  const c = config();
  const gateway = createLiveGateway({
    readConfig: async () => c,
    launch: () => {
      throw Error('unexpected SSH');
    },
  });
  const server = createServer((req, res) => {
    void gateway.handle(req, res, req.url);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const root = `http://127.0.0.1:${address.port}/api/live`;
  try {
    assert.equal(
      (await (await fetch(root + '/status')).json()).channels.depth.requiresActivation,
      false,
    );
    Object.assign(c.channels.depth, {
      standbyCapture: true,
      serialNumber: '123456789',
      standbyMaxSeconds: 5,
    });
    const response = await fetch(root + '/session', {
      method: 'POST',
      headers: { 'X-Workbench-Request': '1' },
      body: JSON.stringify({ channel: 'depth' }),
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /手动开启/);
    const status = await (await fetch(root + '/status')).json();
    assert.equal(status.sessions, 0);
    assert.equal(status.channels.depth.requiresActivation, true);
  } finally {
    gateway.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
