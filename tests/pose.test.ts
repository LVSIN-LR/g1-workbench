import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  movable,
  parsePose,
  serializePose,
  zeroPose,
  preset,
  clampJoint,
  groupOf,
} from '../src/core/pose.ts';
import type { RobotModel } from '../src/core/contracts.ts';
const model = JSON.parse(
  readFileSync(new URL('../public/model.json', import.meta.url), 'utf8'),
) as RobotModel;
test('official graph is connected, acyclic, and has 29 named movable joints', () => {
  assert.equal(movable(model).length, 29);
  const visited = new Set<string>();
  function walk(link: string) {
    assert.ok(!visited.has(link), 'cycle or multiple parents');
    visited.add(link);
    for (const joint of model.joints.filter((j) => j.parent === link)) {
      assert.ok(joint.lower <= joint.upper);
      walk(joint.child);
    }
  }
  walk(model.root);
  assert.equal(visited.size, model.links.length);
  assert.equal(new Set(model.joints.map((j) => j.name)).size, model.joints.length);
});
test('virtual pose export/import roundtrip preserves radians and original model identity', () => {
  const pose = preset(model, 'open');
  const file = serializePose(model, pose, '测试姿态');
  assert.deepEqual(parsePose(JSON.parse(JSON.stringify(file)), model).positions, pose);
  assert.equal(file.kind, 'virtual-pose');
  assert.equal(file.units, 'rad');
  assert.equal(file.modelHash, model.hash);
});
test('different model/hash/unit/schema/kind are rejected', () => {
  const file = serializePose(model, zeroPose(model), 'zero');
  for (const patch of [
    { modelId: 'other' },
    { modelHash: 'wrong' },
    { units: 'deg' },
    { schemaVersion: 2 },
    { kind: 'motor-command' },
  ])
    assert.throws(() => parsePose({ ...file, ...patch }, model));
});
test('nonfinite, missing, unexpected and out-of-limit joint values are rejected', () => {
  const file = serializePose(model, zeroPose(model), 'zero');
  const j = movable(model)[0];
  for (const v of [Infinity, NaN, '1', null, j.upper + 0.001, j.lower - 0.001])
    assert.throws(() =>
      parsePose({ ...file, positions: { ...file.positions, [j.name]: v } }, model),
    );
  const missing = { ...file.positions };
  delete missing[j.name];
  assert.throws(() => parsePose({ ...file, positions: missing }, model));
  assert.throws(() => parsePose({ ...file, positions: { ...file.positions, unknown: 0 } }, model));
});
test('all UI presets stay within URDF limits, without asserting physical feasibility', () => {
  for (const name of ['neutral', 'open', 'bend'] as const) {
    const pose = preset(model, name);
    parsePose(serializePose(model, pose, name), model);
    for (const j of movable(model)) assert.ok(pose[j.name] >= j.lower && pose[j.name] <= j.upper);
  }
});
test('clamping preserves real limit and all body groups are assigned', () => {
  for (const j of movable(model)) {
    assert.equal(clampJoint(j, 1e6), j.upper);
    assert.equal(clampJoint(j, -1e6), j.lower);
    assert.ok(['躯干', '左臂', '右臂', '左腿', '右腿'].includes(groupOf(j.name)));
  }
});
test('invalid names/dates and primitive payloads fail without partially applying state', () => {
  for (const p of [
    null,
    [],
    1,
    'x',
    {},
    { ...serializePose(model, zeroPose(model), 'ok'), name: {} },
    { ...serializePose(model, zeroPose(model), 'ok'), savedAt: 'not a date' },
  ])
    assert.throws(() => parsePose(p, model));
});
