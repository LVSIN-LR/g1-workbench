import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { resolve } from 'node:path';
import { motorJoints, telemetryFromPacket, type LivePacket } from '../src/core/live.ts';
// @ts-expect-error The gateway is a runtime ESM module.
import { createLiveGateway, sshInvocation, validateConfig } from '../scripts/live-gateway.mjs';
const model = JSON.parse(readFileSync(new URL('../public/model.json', import.meta.url), 'utf8'));
const config = JSON.parse(readFileSync(new URL('../pc2.example.json', import.meta.url), 'utf8'));
config.identityFile = resolve(tmpdir(), 'workbench-test-key');
function packet(): LivePacket {
  return {
    type: 'frame',
    channel: 'telemetry',
    receivedAt: 10000,
    sequence: 1,
    modeMachine: 15,
    modePr: 0,
    tick: 10,
    motors: Array.from({ length: 29 }, (_, i) => ({
      q: i / 100,
      dq: 0,
      tau: 1,
      temperature: [32, 43],
      motorstate: 0,
    })),
    imuQuaternion: [1, 0, 0, 0],
    imuFrameVerified: false,
  };
}
test('explicit motor indices match model and reject AB mode / wrong model / incomplete and invalid states', () => {
  const p = packet(),
    f = telemetryFromPacket(p, model);
  assert.equal(f.joints.left_knee_joint.position.value, 0.03);
  assert.equal(f.joints.waist_yaw_joint.position.value, 0.12);
  assert.equal(f.joints.right_wrist_yaw_joint.position.value, 0.28);
  assert.equal(new Set(motorJoints).size, 29);
  for (const bad of [{ modePr: 1 }, { modeMachine: 2 }, { motors: p.motors!.slice(1) }])
    assert.throws(() => telemetryFromPacket({ ...p, ...bad }, model));
  for (const invalid of [null, NaN, Infinity, 100]) {
    const b = packet();
    b.motors![0].q = invalid;
    assert.throws(() => telemetryFromPacket(b, model));
  }
});
test('unverified semantic fields stay null; body IMU is opt-in and normalized only if valid', () => {
  const p = packet(),
    f = telemetryFromPacket(p, model);
  assert.equal(f.source, 'live');
  assert.equal(f.bodyQuaternion, undefined);
  assert.equal(f.joints.waist_yaw_joint.caseTemperature.value, null);
  assert.equal(f.joints.waist_yaw_joint.acceleration.value, null);
  assert.deepEqual(f.joints.waist_yaw_joint.rawTemperature, [32, 43]);
  assert.deepEqual(
    telemetryFromPacket({ ...p, imuFrameVerified: true }, model).bodyQuaternion,
    [1, 0, 0, 0],
  );
  assert.equal(
    telemetryFromPacket({ ...p, imuFrameVerified: true, imuQuaternion: [0, 0, 0, 0] }, model)
      .bodyQuaternion,
    undefined,
  );
});
test('offline and unverified configs never construct SSH; no forwarding or credential exposure in invocation', () => {
  assert.throws(() => validateConfig(config, 'telemetry'), /尚未启用/);
  const c = structuredClone(config);
  c.enabled = true;
  assert.throws(() => validateConfig(c, 'telemetry'), /尚未完成/);
  c.channels.telemetry.verified = true;
  const args = sshInvocation(c, 'telemetry');
  assert.ok(args.includes('StrictHostKeyChecking=yes'));
  assert.ok(!args.includes('-L'));
  assert.ok(!args.includes('-R'));
  for (const host of ['-oProxyCommand=bad', 'localhost;bad', '$(bad)'])
    assert.throws(() => sshInvocation({ ...c, host }, 'telemetry'));
  assert.throws(() => validateConfig({ ...c, rosEnv: { LD_PRELOAD: 'evil' } }, 'telemetry'));
});
test('same-origin session API is bounded, invokes only observer script, and stops owned process on stream close', async (t) => {
  let child: EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => void;
  };
  let killed = 0,
    launched = 0,
    input = '';
  const c = structuredClone(config);
  c.enabled = true;
  c.channels.telemetry.verified = true;
  const auditRoot = await mkdtemp(resolve(tmpdir(), 'g1-workbench-test-audit-'));
  t.after(() => rm(auditRoot, { recursive: true, force: true }));
  const gateway = createLiveGateway({
    readConfig: async () => c,
    auditRoot,
    launch: () => {
      launched++;
      child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => {
          killed++;
        },
      });
      child.stdin.on('data', (b: Buffer) => {
        input += b.toString();
      });
      return child;
    },
  });
  const server = createServer((req, res) => {
    void gateway.handle(req, res, new URL(req.url!, 'http://localhost').pathname);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (origin: string, header = true) =>
    fetch(base + '/api/live/session', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin,
        ...(header ? { 'X-Workbench-Request': '1' } : {}),
      },
      body: JSON.stringify({ channel: 'telemetry' }),
    });
  try {
    assert.equal((await post('https://attacker.invalid')).status, 403);
    assert.equal((await post(base, false)).status, 403);
    assert.equal(launched, 0);
    const session = await (await post(base)).json();
    assert.equal(launched, 1);
    assert.match(input, /CONFIG = /);
    assert.ok(!input.includes('create_publisher('));
    assert.equal((await post(base)).status, 409);
    const controller = new AbortController();
    const stream = await fetch(base + session.events, { signal: controller.signal });
    assert.match(stream.headers.get('content-type')!, /text\/event-stream/);
    child!.stdout.write(JSON.stringify(packet()) + '\n');
    const reader = stream.body!.getReader();
    let content = '';
    while (!content.includes('motors'))
      content += new TextDecoder().decode((await reader.read()).value);
    assert.match(content, /"modeMachine":15/);
    controller.abort();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(killed, 1);
    assert.equal((await (await fetch(base + '/api/live/status')).json()).sessions, 0);
  } finally {
    gateway.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
