import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { resolve } from 'node:path';
import { Quaternion, Vector3 } from 'three';
import {
  isNewLowStateTick,
  jointOriginForMachine,
  motorJoints,
  telemetryFromPacket,
  type LivePacket,
} from '../src/core/live.ts';
import { setSceneOrientation } from '../src/core/scene-pose.ts';
import type { Joint } from '../src/core/contracts.ts';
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
test('mode 5 and mode 15 project the same 29 PR axes and ignore the six reserved DDS slots', () => {
  const p = packet();
  const measured = p.motors!;
  const fullLowState = [...measured, ...Array(6).fill({ q: null })];
  for (const modeMachine of [5, 15] as const) {
    const frame = telemetryFromPacket({ ...p, modeMachine, motors: fullLowState }, model);
    assert.equal(frame.machineMode, modeMachine);
    assert.equal(Object.keys(frame.joints).length, 29);
    assert.equal(frame.joints.left_ankle_pitch_joint.position.value, measured[4].q);
    assert.equal(frame.joints.waist_roll_joint.position.value, measured[13].q);
    assert.equal(frame.joints.waist_pitch_joint.position.value, measured[14].q);
    assert.equal(frame.joints.right_wrist_yaw_joint.position.value, measured[28].q);
  }
  assert.throws(() => telemetryFromPacket({ ...p, modeMachine: 10 }, model), /机型/);
  assert.throws(() => telemetryFromPacket({ ...p, modeMachine: 5, modePr: 1 }, model), /PR/);
  assert.throws(
    () => telemetryFromPacket({ ...p, motors: fullLowState.slice(0, 30) }, model),
    /29/,
  );
  for (const side of ['left', 'right']) {
    const wrist = model.joints.find((j: Joint) => j.name === side + '_wrist_yaw_joint');
    assert.deepEqual(jointOriginForMachine(wrist, 5), [0.046, 0, 0]);
    assert.deepEqual(jointOriginForMachine(wrist, 15), [0.051, 0, 0]);
  }
});
test('a frozen or out-of-order lowstate cannot refresh a pose; uint32 wrap and a new session can', () => {
  assert.ok(isNewLowStateTick(undefined, 0));
  assert.ok(isNewLowStateTick(15, 17));
  assert.ok(isNewLowStateTick(0xffffffff, 0));
  for (const tick of [17, 16, -1, 0x100000000, undefined, NaN])
    assert.equal(isNewLowStateTick(17, tick), false);
});
test('pelvis wxyz follows measured yaw and roll in the Y-up view; other IMUs do not rotate the body', () => {
  const p = packet();
  const h = Math.SQRT1_2;
  const sample = { ...p, modeMachine: 5, imuSource: 'lowstate-pelvis' as const };
  const qYaw = telemetryFromPacket(
    { ...sample, imuQuaternion: [h, 0, 0, h] },
    model,
  ).bodyQuaternion!;
  const forward = new Vector3(1, 0, 0).applyQuaternion(setSceneOrientation(new Quaternion(), qYaw));
  assert.ok(forward.distanceTo(new Vector3(0, 0, -1)) < 1e-12);
  const qRoll = telemetryFromPacket(
    { ...sample, imuQuaternion: [h, h, 0, 0] },
    model,
  ).bodyQuaternion!;
  const up = new Vector3(0, 0, 1).applyQuaternion(setSceneOrientation(new Quaternion(), qRoll));
  assert.ok(up.distanceTo(new Vector3(0, 0, 1)) < 1e-12);
  for (const imuSource of ['ros-imu', 'secondary-imu'] as const)
    assert.equal(
      telemetryFromPacket({ ...sample, imuSource, imuFrameVerified: true }, model).bodyQuaternion,
      undefined,
    );
  for (const imuQuaternion of [
    [0, 0, 0, 0],
    [null, 0, 0, 1],
    [NaN, 0, 0, 1],
    [9, 0, 0, 0],
  ])
    assert.equal(
      telemetryFromPacket({ ...sample, imuQuaternion }, model).bodyQuaternion,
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
