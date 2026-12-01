export type XY = [number, number];
export type XYZ = [number, number, number];

interface PreviewStatus {
  state: 'live' | 'stale' | 'unavailable';
  message: string;
  updatedAt: number | null;
}

export interface MappingPreview extends PreviewStatus {
  source: 'mapping';
  totalPoints: number;
  points: XYZ[];
}

export interface NavigationPreview extends PreviewStatus {
  source: 'navigation';
  map: [number, number, number, number, number] | null;
  pose: XYZ | null;
  localized: boolean;
  path: XY[];
  track: XY[];
  goal: XY | null;
  scan: XY[];
  scanAgeSeconds?: number | null;
  filteredScan?: XY[];
  filteredAgeSeconds?: number | null;
  filteredReason?: string;
  phase: string;
}

/** Headers used by plan_corridor.py and the static ROS planning recorder. */
export function readRouteCsv(contents: string): XY[] {
  const [header, ...lines] = contents
    .trim()
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  const fields = header.split(',').map((s) => s.trim());
  const x = fields.findIndex((s) => s === 'x_m' || s === '地图X_米');
  const y = fields.findIndex((s) => s === 'y_m' || s === '地图Y_米');
  if (x < 0 || y < 0) throw Error('CSV 需要 x_m、y_m 列，或“地图X_米、地图Y_米”列。');
  const path: XY[] = [];
  for (const [i, row] of lines.entries()) {
    if (!row.trim()) continue;
    const cells = row.split(',');
    if (!cells[x]?.trim() || !cells[y]?.trim()) throw Error('第 ' + (i + 2) + ' 行缺少地图坐标。');
    const point: XY = [Number(cells[x]), Number(cells[y])];
    if (!point.every(Number.isFinite)) throw Error('第 ' + (i + 2) + ' 行的地图坐标无效。');
    path.push(point);
    if (path.length > 100000) throw Error('单份路线最多可显示 100,000 个坐标点。');
  }
  if (path.length < 2) throw Error('路线至少需要两个坐标点。');
  return path;
}
