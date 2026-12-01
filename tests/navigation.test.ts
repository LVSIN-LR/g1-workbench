import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseMappingPcd } from '../scripts/navigation-pcd.mjs';
import { createNavigationGateway } from '../scripts/navigation.mjs';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

function pcd(xs: number[]) {
  const head = Buffer.from(
    `VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ${xs.length}\nHEIGHT 1\nPOINTS ${xs.length}\nDATA binary\n`,
  );
  const data = Buffer.alloc(xs.length * 12);
  xs.forEach((x, i) => {
    data.writeFloatLE(x, 12 * i);
    data.writeFloatLE(2, 12 * i + 4);
    data.writeFloatLE(3, 12 * i + 8);
  });
  return Buffer.concat([head, data]);
}

async function serve(options: Record<string, unknown>) {
  const gateway = createNavigationGateway(options);
  const server = http.createServer(async (req, res) => {
    if (!(await gateway.handle(req, res, req.url ?? '/'))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanup.push(
    () =>
      new Promise<void>((done, fail) => {
        server.close((err) => (err ? fail(err) : done()));
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/navigation`;
}

test('original collector PCD and ASCII with reordered fields have the same preview coordinates', () => {
  const binary = pcd([1, 2, 3]);
  const imported = parseMappingPcd(binary, 2);
  assert.deepEqual(imported, {
    totalPoints: 3,
    points: [
      [1, 2, 3],
      [3, 2, 3],
    ],
  });
  const ascii = Buffer.from(
    'VERSION 0.7\r\nFIELDS i z x y\r\nSIZE 2 4 4 4\r\nTYPE U F F F\r\nPOINTS 3\r\nDATA ascii\r\n7 3 1 2\r\n7 3 2 2\r\n7 3 3 2',
  );
  assert.deepEqual(parseMappingPcd(ascii, 2), imported);
  assert.throws(() => parseMappingPcd(binary.subarray(0, -1)), /长度/);
});

test('current mapping follows collector output without falling back to an old session', async () => {
  const records = await mkdtemp(join(tmpdir(), 'g1-mapping-'));
  cleanup.push(() => rm(records, { recursive: true, force: true }));
  const maps = join(records, '20200101_000000_aaaaaaaa', 'maps');
  await mkdir(maps, { recursive: true });
  const file = join(maps, 'registered_xyz_20200101_000000_1234abcd.pcd');
  await writeFile(file, pcd([1, 2, 3]));
  const stamp = new Date('2020-01-01T00:00:00Z');
  await utimes(file, stamp, stamp);
  let time = +stamp + 200;
  const base = await serve({ records, now: () => time });
  const get = async () => (await fetch(base + '/mapping')).json();
  assert.equal((await get()).state, 'live');
  time += 6000;
  assert.equal((await get()).state, 'stale');
  await writeFile(file, pcd([4, 5, 6, 7]));
  assert.equal((await get()).totalPoints, 4);
  await mkdir(join(records, '20200101_000020_bbbbbbbb', 'maps'), { recursive: true });
  assert.equal((await get()).state, 'unavailable');
});

test('switching from a PCD to a session directory in the app takes effect on the next request', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'g1-recording-select-'));
  const oldPcd = process.env.G1_MAPPING_PCD;
  const oldRecords = process.env.G1_MAPPING_RECORDS;
  cleanup.push(async () => {
    if (oldPcd === undefined) delete process.env.G1_MAPPING_PCD;
    else process.env.G1_MAPPING_PCD = oldPcd;
    if (oldRecords === undefined) delete process.env.G1_MAPPING_RECORDS;
    else process.env.G1_MAPPING_RECORDS = oldRecords;
    await rm(temp, { recursive: true, force: true });
  });
  const first = join(temp, 'selected.pcd');
  await writeFile(first, pcd([3]));
  await mkdir(join(temp, 'maps'));
  await writeFile(join(temp, 'maps', 'registered_xyz_20200101_000000_1234abcd.pcd'), pcd([15, 16]));
  process.env.G1_MAPPING_PCD = first;
  const base = await serve({});
  const read = async () => (await fetch(base + '/mapping')).json();
  assert.equal((await read()).totalPoints, 1);
  delete process.env.G1_MAPPING_PCD;
  process.env.G1_MAPPING_RECORDS = temp;
  assert.deepEqual((await read()).points[0], [15, 2, 3]);
  process.env.G1_MAPPING_RECORDS = join(temp, 'missing');
  assert.equal((await read()).state, 'unavailable');
});

test('navigation transforms fresh scan layers using their own poses and suppresses expired readings', async () => {
  let time = 1000;
  const packet = {
    updated: 27,
    fresh: true,
    pose: [3, 4, Math.PI / 2],
    loc: true,
    map: [-1, -1, 0.1, 50, 70],
    path: [
      [1, 2],
      [3, 4],
    ],
    goal: [3, 4],
    track: [[0, 0]],
    phase: 'AUTO_NAV',
    scan_age: 0.5,
    scan: [[2, 0]],
    filtered: { valid: true, age: 0.1, pose: [5, 6, 0], scan: [[1, 2]] },
    control: { planned: true },
  };
  const calls: string[] = [];
  const base = await serve({
    now: () => time,
    fetchImpl: async (url: string) => {
      calls.push(url);
      return Response.json(packet);
    },
  });
  const read = async () => (await fetch(base + '/state')).json();
  const connected = await read();
  assert.equal(connected.state, 'live');
  assert.deepEqual(connected.scan, [[3, 6]]);
  assert.equal(connected.scanAgeSeconds, 0.5);
  assert.deepEqual(connected.filteredScan, [[6, 8]]);
  assert.equal(connected.filteredAgeSeconds, 0.1);
  assert.deepEqual(connected.path, packet.path);
  time += 2200;
  assert.equal((await read()).state, 'stale');
  packet.updated++;
  packet.control.planned = false;
  packet.filtered.age = 0.6;
  packet.scan_age = 1.1;
  const latest = await read();
  assert.deepEqual(
    [latest.scan, latest.filteredScan, latest.path, latest.goal],
    [[], [], [], null],
  );
  assert.ok(latest.filteredReason);
  assert.equal((await fetch(base + '/state', { method: 'POST' })).status, 405);
  assert.equal((await fetch(base + '/start')).status, 404);
  assert.deepEqual(calls, Array(3).fill('http://127.0.0.1:18768/state'));
});

test('disconnected console and missing image produce unavailable responses', async () => {
  const base = await serve({
    fetchImpl: async () => {
      throw Error('mock offline');
    },
  });
  assert.equal((await (await fetch(base + '/state')).json()).state, 'unavailable');
  assert.equal((await fetch(base + '/map.png')).status, 503);
});
