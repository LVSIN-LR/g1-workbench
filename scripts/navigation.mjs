import { access, open, readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { maxPcdBytes, parseMappingPcd } from './navigation-pcd.mjs';

const endpoint = 'http://127.0.0.1:18768';
const sessionName = /^\d{8}_\d{6}_[a-f\d]{8}$/i;
const snapshotName = /^registered_xyz_[\w-]+\.pcd$/i;
const mapLifetime = 5000;

async function entriesOrEmpty(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

async function defaultRecords() {
  // Both a source checkout and a packaged executable can be used inside the project.
  for (const start of [dirname(fileURLToPath(import.meta.url)), dirname(process.execPath)]) {
    for (let path = start; path !== dirname(path); path = dirname(path)) {
      const experiments = join(path, 'G1真机实验');
      const collections = (await entriesOrEmpty(experiments))
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('雷达建图'))
        .map((entry) => entry.name)
        .sort()
        .reverse();
      for (const collection of collections) {
        const candidate = join(experiments, collection, '逐帧建图记录');
        if (
          await access(candidate).then(
            () => true,
            () => false,
          )
        )
          return candidate;
      }
    }
  }
  return null;
}

async function findRecording(records) {
  if (!records) throw Error('请从工作台菜单选择建图记录目录，或直接导入 PCD。');
  const files = await entriesOrEmpty(records);
  if (files.some((entry) => entry.isDirectory() && entry.name === '逐帧建图记录')) {
    return findRecording(join(records, '逐帧建图记录'));
  }
  const session = files
    .filter((x) => x.isDirectory() && sessionName.test(x.name))
    .map((x) => x.name)
    .sort()
    .at(-1);
  const selected = session
    ? join(records, session, 'maps')
    : files.some((entry) => entry.isDirectory() && entry.name === 'maps')
      ? join(records, 'maps')
      : records;
  const candidates = await entriesOrEmpty(selected);
  const name = candidates
    .filter((x) => x.isFile() && snapshotName.test(x.name))
    .map((x) => x.name)
    .sort()
    .at(-1);
  let file = name ? join(selected, name) : null;
  // The original standalone viewer writes to 三维建图记录 when launched without --session.
  if (basename(records) === '逐帧建图记录') {
    const independent = join(dirname(records), '三维建图记录');
    const alternative = (await entriesOrEmpty(independent))
      .filter((x) => x.isFile() && snapshotName.test(x.name))
      .map((x) => x.name)
      .sort()
      .at(-1);
    const sessionStart = session?.slice(0, 15) ?? '';
    if (alternative && alternative.slice(15, 30) >= sessionStart && (!name || alternative > name)) {
      file = join(independent, alternative);
    }
  }
  if (!file) throw Error('未找到累计点云。请从菜单选择建图记录目录，或等待采集程序写入快照。');
  return file;
}

function point(value, dimensions) {
  return Array.isArray(value) &&
    value.length >= dimensions &&
    value.slice(0, dimensions).every(Number.isFinite)
    ? value.slice(0, dimensions)
    : null;
}

function coordinates(values) {
  if (!Array.isArray(values)) return [];
  const points = [];
  const step = Math.max(1, Math.ceil(values.length / 10000));
  for (let i = 0; i < values.length; i += step) {
    const xy = point(values[i], 2);
    if (xy) points.push(xy);
  }
  if (values.length > 1 && (values.length - 1) % step) {
    const end = point(values.at(-1), 2);
    if (end) points.push(end);
  }
  return points;
}

function mapScan(values, pose) {
  if (!pose) return [];
  const [x, y, yaw] = pose,
    cos = Math.cos(yaw),
    sin = Math.sin(yaw);
  return coordinates(values).map(([dx, dy]) => [x + dx * cos - dy * sin, y + dx * sin + dy * cos]);
}

const filterMessages = {
  starting: '等待首帧',
  stale_cloud: '点云已过期',
  cloud_timeout: '点云中断',
  missing_independent_floor_reference: '当前位置缺少实测地面参考',
  insufficient_ground_samples: '地面样本不足',
  map_height_inconsistent: '定位高度与参考地面不一致',
  icp_not_tracking: '等待地图定位',
  stale_icp: '定位已过期',
};

function idleNavigation(message) {
  return {
    source: 'navigation',
    state: 'unavailable',
    message,
    updatedAt: null,
    localized: false,
    map: null,
    pose: null,
    goal: null,
    path: [],
    track: [],
    phase: '',
    scanLayer: 'raw',
    scan: [],
    scanAgeSeconds: null,
    filteredScan: [],
    filteredAgeSeconds: null,
    filteredReason: '无有效扫描',
  };
}

function normalizeNavigation(packet, repeated) {
  if (
    !packet ||
    typeof packet.control !== 'object' ||
    !packet.control ||
    typeof packet.fresh !== 'boolean'
  ) {
    throw Error('该端口未返回现场导航控制台的状态。');
  }
  const result = idleNavigation('');
  const fresh = packet.fresh && !repeated;
  const pose = point(packet.pose, 3),
    map = point(packet.map, 5);
  const localized = fresh && packet.loc === true && !!pose;
  const planned = packet.control.planned === true || packet.control.active === true;
  // Monitor timestamps are from PC2. Its own freshness verdict avoids assuming PC clocks are aligned.
  Object.assign(result, {
    state: localized ? 'live' : 'stale',
    message: localized
      ? '定位持续更新。'
      : fresh
        ? '控制台已连接，等待有效定位。'
        : '控制台的状态数据已停更。',
    updatedAt:
      Number.isFinite(packet.updated) && packet.updated > 0
        ? Math.round(packet.updated * 1000)
        : null,
    localized,
    pose,
    map: map && map[2] > 0 && map.slice(3).every((n) => Number.isInteger(n) && n > 0) ? map : null,
    goal: planned ? point(packet.goal, 2) : null,
    path: planned ? coordinates(packet.path) : [],
    track: coordinates(packet.track),
    phase: typeof packet.phase === 'string' ? packet.phase.slice(0, 80) : '',
  });
  if (
    localized &&
    Number.isFinite(packet.scan_age) &&
    packet.scan_age >= 0 &&
    packet.scan_age < 1
  ) {
    result.scan = mapScan(packet.scan, pose);
    result.scanAgeSeconds = packet.scan_age;
  }
  const layer = packet.filtered;
  if (
    localized &&
    layer?.valid === true &&
    Number.isFinite(layer.age) &&
    layer.age >= 0 &&
    layer.age < 0.5 &&
    point(layer.pose, 3)
  ) {
    result.filteredScan = mapScan(layer.scan, point(layer.pose, 3));
    result.filteredAgeSeconds = layer.age;
    result.filteredReason = '';
  } else {
    result.filteredReason = !localized
      ? '等待有效定位'
      : (filterMessages[layer?.reason] ?? '当前没有有效的去地面扫描');
  }
  return result;
}

async function readResponse(response, limit) {
  if (!response.ok || !response.body) throw Error('现场导航控制台暂未提供数据。');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('现场控制台数据超过预览上限。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function createNavigationGateway(options = {}) {
  const { fetchImpl = fetch, now = Date.now } = options;
  const fixedSource = options.pcd !== undefined || options.records !== undefined;
  let discoveredRecords,
    cached = null,
    lastSource,
    lastStamp = null,
    changedAt = null;
  async function mapping() {
    try {
      const records = fixedSource ? options.records : process.env.G1_MAPPING_RECORDS;
      const pcd = fixedSource ? options.pcd : process.env.G1_MAPPING_PCD;
      const source = JSON.stringify([records, pcd]);
      if (lastSource !== source) {
        cached = null;
        discoveredRecords = null;
        lastSource = source;
      }
      if (!pcd && !records) discoveredRecords ??= await defaultRecords();
      const file = pcd ? resolve(pcd) : await findRecording(records || discoveredRecords);
      const handle = await open(file, 'r');
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > maxPcdBytes) throw Error('需要 64 MiB 以内的 PCD 文件。');
        const version = `${file}:${info.mtimeMs}:${info.ino}:${info.size}`;
        if (cached?.version !== version)
          cached = { version, data: parseMappingPcd(await handle.readFile()) };
        const age = now() - info.mtimeMs;
        const fresh = age >= -1000 && age <= mapLifetime;
        return {
          source: 'mapping',
          state: fresh ? 'live' : 'stale',
          updatedAt: Math.round(info.mtimeMs),
          message: fresh ? '累计点云快照最近有写入。' : '显示上次保存的点云，快照没有新写入。',
          ...cached.data,
        };
      } finally {
        await handle.close();
      }
    } catch (error) {
      const message = error.code
        ? '无法读取建图快照。请从菜单重新选择建图记录目录，或直接导入 PCD。'
        : error.message;
      return {
        source: 'mapping',
        state: 'unavailable',
        updatedAt: null,
        message,
        totalPoints: 0,
        points: [],
      };
    }
  }
  async function upstream(path, limit) {
    const response = await fetchImpl(endpoint + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(3200),
    });
    return readResponse(response, limit);
  }
  async function navigation() {
    try {
      const packet = JSON.parse((await upstream('/state', 8 * 1024 * 1024)).toString('utf8'));
      if (packet.updated !== lastStamp || changedAt === null) {
        lastStamp = packet.updated;
        changedAt = now();
      }
      return normalizeNavigation(packet, now() - changedAt > 2000);
    } catch {
      return idleNavigation('未收到现场导航控制台的数据。请确认本机预览服务已打开。');
    }
  }
  return {
    async handle(req, res, pathname) {
      if (!pathname.startsWith('/api/navigation/')) return false;
      res.setHeader('Cache-Control', 'no-store');
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(405);
        res.end();
        return true;
      }
      let body,
        type = 'application/json; charset=utf-8',
        status = 200;
      if (pathname === '/api/navigation/mapping') body = JSON.stringify(await mapping());
      else if (pathname === '/api/navigation/state') body = JSON.stringify(await navigation());
      else if (pathname === '/api/navigation/map.png') {
        try {
          body = await upstream('/map.png', 8 * 1024 * 1024);
          if (!body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
            throw Error();
          type = 'image/png';
        } catch {
          status = 503;
          body = JSON.stringify({ error: '暂时无法读取导航底图。' });
        }
      } else {
        status = 404;
        body = '{}';
      }
      res.writeHead(status, { 'Content-Type': type });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    },
  };
}
