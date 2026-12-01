import assert from 'node:assert/strict';
import test from 'node:test';
import { readRouteCsv } from '../src/core/navigation';

test('loads the corridor planner and static recording CSV formats', () => {
  const expected = [
    [1, 2],
    [3, 4],
  ];
  assert.deepEqual(
    readRouteCsv('\uFEFFrow,col,x_m,y_m,clearance_m\r\n11,12,1,2,0.45\r\n13,14,3,4,0.48'),
    expected,
  );
  assert.deepEqual(readRouteCsv('地图X_米,地图Y_米\n1,2\n3,4'), expected);
});

test('rejects incomplete coordinates instead of plotting missing cells at zero', () => {
  assert.throws(() => readRouteCsv('x_m,y_m\n1,2\n3,'), /第 3 行/);
  assert.throws(() => readRouteCsv('x_m,y_m\n1,2\nInfinity,4'), /第 3 行/);
  assert.throws(() => readRouteCsv('lat,long\n1,2\n3,4'), /需要/);
});
