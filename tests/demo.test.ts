import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDemoAdapter } from '../src/adapters/demo.ts';
import type { RobotModel, TelemetryFrame } from '../src/core/contracts.ts';
const model = JSON.parse(
  readFileSync(new URL('../public/model.json', import.meta.url), 'utf8'),
) as RobotModel;
test('demo frames explicitly label every reading; unavailable fields stay null', () => {
  let frame: TelemetryFrame | undefined;
  const unsubscribe = createDemoAdapter(model).subscribe(
    (f) => {
      frame = f;
    },
    () => assert.fail(),
  );
  unsubscribe();
  assert.ok(frame);
  assert.equal(frame.source, 'demo');
  assert.equal(Object.keys(frame.joints).length, 29);
  for (const s of Object.values(frame.joints)) {
    assert.equal(s.position.source, 'demo');
    assert.equal(s.acceleration.value, null);
    assert.equal(s.acceleration.quality, 'unavailable');
    assert.equal(s.faultCode, null);
    assert.ok(s.position.sampledAt > 0);
  }
});
test('unsubscribe stops the demo producer', async () => {
  let count = 0;
  const unsubscribe = createDemoAdapter(model).subscribe(
    () => count++,
    () => assert.fail(),
  );
  assert.equal(count, 1);
  unsubscribe();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(count, 1);
});
