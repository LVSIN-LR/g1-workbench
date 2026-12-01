import { useEffect, useRef, type CSSProperties } from 'react';
import {
  TrendBuffer,
  TREND_WINDOW_MS,
  trendRange,
  trendSegments,
  formatTrendNumber,
} from '../core/trend';
import './trend.css';

export interface TrendProps {
  value: number | null;
  paused: boolean;
  /** Frame identity, not a display timer. New constant samples get new keys. */
  sampleKey?: string | number;
  /** Include source, joint and metric so unrelated histories never mix. */
  resetKey?: string;
  unit?: string;
  label?: string;
  color?: string;
}

export default function Trend({
  value,
  paused,
  sampleKey,
  resetKey = '',
  unit = '°C',
  label = '外壳温度',
  color = '#79dcd0',
}: TrendProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const history = useRef(new TrendBuffer());
  const options = useRef({ paused, color, unit });
  options.current = { paused, color, unit };
  const invalidate = useRef<() => void>(() => {});
  const end = useRef(performance.now());
  const previousPause = useRef(paused);
  const reset = useRef(resetKey);
  const valid = value !== null && Number.isFinite(value);

  useEffect(() => {
    const now = performance.now();
    if (reset.current !== resetKey) {
      reset.current = resetKey;
      history.current.clear();
      end.current = now;
    }
    if (!paused) {
      if (previousPause.current) history.current.append(null, now);
      history.current.append(value, now, sampleKey);
      end.current = now;
    }
    previousPause.current = paused;
    invalidate.current();
  }, [value, sampleKey, paused, resetKey]);
  useEffect(() => {
    invalidate.current();
  }, [color, unit]);

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    let raf = 0,
      lastPaint = 0;
    let disposed = false,
      intersecting = true;
    let width = 0,
      height = 0,
      dpr = 1;
    let displayRange: [number, number] | null = null;
    let rangeReset = reset.current;
    let pointerX: number | null = null;
    let cachedRevision = -1,
      expiresAt = 0;
    let segments: ReturnType<typeof trendSegments> = [];
    let range: [number, number] = [-1, 1];
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const canDraw = () => !disposed && !document.hidden && intersecting && width > 0 && height > 0;
    const paint = (now: number) => {
      if (!canDraw()) return;
      if (!options.current.paused) end.current = now;
      const right = width - 14,
        left = 49,
        top = 18,
        bottom = height - 28;
      const chartWidth = Math.max(1, right - left),
        chartHeight = Math.max(1, bottom - top);
      const points = history.current.points;
      if (cachedRevision !== history.current.revision || end.current >= expiresAt) {
        segments = trendSegments(points, end.current);
        range = trendRange(points, end.current);
        cachedRevision = history.current.revision;
        expiresAt =
          (points.find((p) => p.t > end.current - TREND_WINDOW_MS)?.t ?? Infinity) +
          TREND_WINDOW_MS;
      }
      if (!displayRange || rangeReset !== reset.current || reduced.matches) {
        displayRange = range;
        rangeReset = reset.current;
      } else {
        // Ease axis changes only; sample values and their arrival times remain unchanged.
        const ease = options.current.paused ? 1 : 0.18;
        // Expand immediately to avoid clipping new extremes; shrink with a soft transition.
        displayRange = [
          range[0] < displayRange[0]
            ? range[0]
            : displayRange[0] + (range[0] - displayRange[0]) * ease,
          range[1] > displayRange[1]
            ? range[1]
            : displayRange[1] + (range[1] - displayRange[1]) * ease,
        ];
      }
      const span = displayRange[1] - displayRange[0];
      const x = (t: number) => right - ((end.current - t) / TREND_WINDOW_MS) * chartWidth;
      const y = (v: number) => bottom - ((v - displayRange![0]) / span) * chartHeight;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.lineWidth = 1;
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 3; i++) {
        const py = top + (i / 3) * chartHeight;
        ctx.strokeStyle = 'rgba(157,178,207,.09)';
        ctx.beginPath();
        ctx.moveTo(left, py);
        ctx.lineTo(right, py);
        ctx.stroke();
        ctx.fillStyle = '#70899b';
        ctx.textAlign = 'right';
        ctx.fillText(formatTrendNumber(displayRange[1] - (i / 3) * span, span), left - 9, py);
      }
      ctx.textBaseline = 'alphabetic';
      for (const [fraction, text] of [
        [0, '−30s'],
        [0.5, '−15s'],
        [1, options.current.paused ? '暂停点' : '现在'],
      ] as const) {
        ctx.textAlign = fraction === 0 ? 'left' : fraction === 1 ? 'right' : 'center';
        ctx.fillText(text, left + fraction * chartWidth, height - 7);
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top - 5, chartWidth, chartHeight + 10);
      ctx.clip();
      for (const segment of segments) {
        if (segment.length > 1) {
          ctx.beginPath();
          segment.forEach((p, i) => (i ? ctx.lineTo(x(p.t), y(p.v)) : ctx.moveTo(x(p.t), y(p.v))));
          ctx.strokeStyle = options.current.color;
          ctx.lineWidth = 1.8;
          ctx.lineJoin = 'round';
          ctx.stroke();
          ctx.lineTo(x(segment.at(-1)!.t), bottom);
          ctx.lineTo(x(segment[0].t), bottom);
          ctx.closePath();
          ctx.globalAlpha = 0.09;
          ctx.fillStyle = options.current.color;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
      const last = segments.at(-1)?.at(-1);
      if (last) {
        ctx.beginPath();
        ctx.arc(x(last.t), y(last.v), 3, 0, Math.PI * 2);
        ctx.fillStyle = options.current.color;
        ctx.fill();
      }
      ctx.restore();
      if (!segments.length) {
        ctx.textAlign = 'center';
        ctx.fillStyle = '#8098aa';
        ctx.font = '12px system-ui, sans-serif';
        ctx.fillText('等待有效样本', left + chartWidth / 2, top + chartHeight / 2 - 4);
      }
      if (pointerX !== null && segments.length && pointerX >= left && pointerX <= right) {
        const targetTime = end.current - ((right - pointerX) / chartWidth) * TREND_WINDOW_MS;
        const samples = segments.flat();
        const nearest = samples.reduce((best, p) =>
          Math.abs(p.t - targetTime) < Math.abs(best.t - targetTime) ? p : best,
        );
        const px = x(nearest.t),
          py = y(nearest.v);
        ctx.strokeStyle = '#bcd6dd66';
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(px, top);
        ctx.lineTo(px, bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#d8faf5';
        ctx.fill();
        const text = `${formatTrendNumber(nearest.v, span)} ${options.current.unit}`;
        ctx.font = '11px ui-monospace, Consolas, monospace';
        const textWidth = ctx.measureText(text).width;
        const tx = Math.max(left, Math.min(px - textWidth / 2 - 7, right - textWidth - 14));
        ctx.fillStyle = '#132a35';
        ctx.fillRect(tx, top - 14, textWidth + 14, 23);
        ctx.fillStyle = '#d8faf5';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, tx + 7, top - 2);
      }
    };
    const hasRecentSample = (now: number) =>
      history.current.points.some((p) => p.v !== null && p.t > now - TREND_WINDOW_MS);
    const draw = (now: number) => {
      raf = 0;
      if (!canDraw()) return;
      if (now - lastPaint >= 15) {
        paint(now);
        lastPaint = now;
      }
      if (!options.current.paused && !reduced.matches && hasRecentSample(now))
        raf = requestAnimationFrame(draw);
    };
    const redraw = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (!canDraw()) return;
      paint(performance.now());
      if (!options.current.paused && !reduced.matches && hasRecentSample(performance.now()))
        raf = requestAnimationFrame(draw);
    };
    invalidate.current = redraw;
    const size = (w: number, h: number) => {
      width = w;
      height = h;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      redraw();
    };
    const resize = new ResizeObserver(([entry]) =>
      size(entry.contentRect.width, entry.contentRect.height),
    );
    resize.observe(el);
    const intersection = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      redraw();
    });
    intersection.observe(el);
    const onPointer = (e: PointerEvent) => {
      pointerX = e.offsetX;
      redraw();
    };
    const leave = () => {
      pointerX = null;
      redraw();
    };
    const onWindowResize = () => size(width, height);
    el.addEventListener('pointermove', onPointer);
    el.addEventListener('pointerleave', leave);
    window.addEventListener('resize', onWindowResize);
    document.addEventListener('visibilitychange', redraw);
    reduced.addEventListener('change', redraw);
    return () => {
      disposed = true;
      invalidate.current = () => {};
      cancelAnimationFrame(raf);
      resize.disconnect();
      intersection.disconnect();
      el.removeEventListener('pointermove', onPointer);
      el.removeEventListener('pointerleave', leave);
      window.removeEventListener('resize', onWindowResize);
      document.removeEventListener('visibilitychange', redraw);
      reduced.removeEventListener('change', redraw);
    };
  }, []);

  return (
    <div className="signal-trend" style={{ '--signal-color': color } as CSSProperties}>
      <div className="signal-trend-heading">
        <div>
          <span className="signal-dot" />
          <span>{label}</span>
          <small>{paused ? '已暂停' : '最近 30 秒'}</small>
        </div>
        <strong>
          {valid ? formatTrendNumber(value) : '—'}
          <small>{unit}</small>
        </strong>
      </div>
      <canvas
        ref={canvas}
        className="signal-trend-canvas"
        role="img"
        aria-label={`${label}最近30秒曲线，按本地接收时间显示，${valid ? `当前值${formatTrendNumber(value)}${unit}` : '当前无有效数据'}${paused ? '，已暂停' : ''}`}
      />
      <div className="signal-trend-footnote">
        <span>本地接收时间</span>
        <span>{valid ? '悬停查看样本' : '无数据处留空'}</span>
      </div>
    </div>
  );
}
