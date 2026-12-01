import test from 'node:test';
import assert from 'node:assert/strict';
import { TrendBuffer, trendSegments, trendRange } from '../src/core/trend.ts';

test('constant readings are retained for new sample keys, repeated render keys are ignored', () => {
  const buffer = new TrendBuffer();
  assert.equal(buffer.append(5, 0, 1), true);
  assert.equal(buffer.append(5, 250, 2), true);
  assert.equal(buffer.append(5, 400, 2), false);
  assert.equal(buffer.append(5, 500, 3), true);
  assert.deepEqual(
    buffer.points.map((p) => p.t),
    [0, 250, 500],
  );
  assert.equal(buffer.append(5, 100, 4), false);
});

test('unavailable samples and long arrival gaps break the curve rather than plotting zero or bridging gaps', () => {
  const buffer = new TrendBuffer();
  buffer.append(2, 0, 1);
  buffer.append(3, 250, 2);
  buffer.append(null, 400);
  buffer.append(null, 600);
  buffer.append(4, 750, 3);
  buffer.append(6, 3000, 4);
  assert.deepEqual(
    trendSegments(buffer.points, 3000).map((s) => s.map((p) => p.v)),
    [[2, 3], [4], [6]],
  );
  assert.equal(buffer.points.filter((p) => p.v === null).length, 1);
  buffer.append(Infinity, 3250);
  assert.equal(buffer.points.at(-1)!.v, null);
});

test('history reset permits reused sequence and bounded buffers discard old samples', () => {
  const buffer = new TrendBuffer(3);
  for (let i = 0; i < 6; i++) buffer.append(i, i * 250, i);
  assert.deepEqual(
    buffer.points.map((p) => p.v),
    [3, 4, 5],
  );
  buffer.clear();
  assert.equal(buffer.append(12, 1600, 5), true);
  assert.deepEqual(buffer.points, [{ t: 1600, v: 12 }]);
  buffer.append(10, 40000, 6);
  assert.equal(buffer.points.length, 1);
});

test('ranges handle constant, zero, negative and unavailable data without clipping valid values', () => {
  for (const values of [[0], [5, 5], [-70, 130], [400, 500], [0.001, 0.005]]) {
    const points = values.map((v, i) => ({ v, t: i * 250 }));
    const [min, max] = trendRange(points, 1000);
    assert.ok(Number.isFinite(min) && Number.isFinite(max) && max > min);
    assert.ok(min < Math.min(...values) && max > Math.max(...values));
  }
  assert.deepEqual(
    trendRange(
      [
        { t: 0, v: 50 },
        { t: 40000, v: null },
      ],
      40000,
    ),
    [-1, 1],
  );
  assert.deepEqual(
    trendSegments(
      [
        { t: 0, v: 50 },
        { t: 1000, v: 2 },
      ],
      500,
    ),
    [[{ t: 0, v: 50 }]],
  );
});
