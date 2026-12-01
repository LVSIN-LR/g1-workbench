/** Arrival-time chart data. Drawing never manufactures additional measurements. */
export interface TrendPoint {
  t: number;
  v: number | null;
}
export const TREND_WINDOW_MS = 30_000;
export const TREND_GAP_MS = 2_000;

export class TrendBuffer {
  points: TrendPoint[] = [];
  revision = 0;
  private lastKey: string | number | undefined;
  constructor(readonly capacity = 1_600) {}
  clear() {
    this.points = [];
    this.lastKey = undefined;
    this.revision++;
  }
  /** Null is a gap, not zero. Unique frame keys preserve constant readings. */
  append(value: number | null, time: number, key?: string | number): boolean {
    if (!Number.isFinite(time) || time < (this.points.at(-1)?.t ?? -Infinity)) return false;
    const valid = value !== null && Number.isFinite(value);
    if (!valid) {
      if (!this.points.length || this.points.at(-1)?.v === null) return false;
      this.points.push({ t: time, v: null });
    } else {
      if (key !== undefined && key === this.lastKey) return false;
      this.lastKey = key;
      this.points.push({ t: time, v: value });
    }
    const first = this.points.findIndex((p) => p.t >= time - TREND_WINDOW_MS - TREND_GAP_MS);
    if (first > 0) this.points.splice(0, first);
    if (this.points.length > this.capacity)
      this.points.splice(0, this.points.length - this.capacity);
    this.revision++;
    return true;
  }
}

export function trendSegments(
  points: readonly TrendPoint[],
  end: number,
  windowMs = TREND_WINDOW_MS,
): { t: number; v: number }[][] {
  const result: { t: number; v: number }[][] = [];
  let current: { t: number; v: number }[] = [];
  for (const p of points) {
    if (p.t < end - windowMs || p.t > end) continue;
    if (p.v === null || !Number.isFinite(p.v)) {
      current = [];
      continue;
    }
    if (!current.length || p.t - current.at(-1)!.t >= TREND_GAP_MS) {
      current = [];
      result.push(current);
    }
    current.push({ t: p.t, v: p.v });
  }
  return result;
}

export function trendRange(points: readonly TrendPoint[], end: number): [number, number] {
  const values = points
    .filter((p) => p.t >= end - TREND_WINDOW_MS && p.t <= end && p.v !== null)
    .map((p) => p.v!)
    .filter(Number.isFinite);
  if (!values.length) return [-1, 1];
  const min = Math.min(...values),
    max = Math.max(...values),
    span = max - min;
  const padding = Math.max(span * 0.16, Math.abs(max) * 0.025, span === 0 ? 0.05 : 0.000001);
  const roughStep = (span + padding * 2) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const normalized = roughStep / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  return [Math.floor((min - padding) / step) * step, Math.ceil((max + padding) / step) * step];
}

export function formatTrendNumber(value: number, span = 1) {
  if (Math.abs(value) >= 10_000) return value.toExponential(1);
  const decimals = span < 0.1 ? 3 : span < 2 ? 2 : 1;
  return (Math.abs(value) < 10 ** -decimals / 2 ? 0 : value).toFixed(decimals);
}
