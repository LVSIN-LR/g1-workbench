import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { Focus, Minus, Plus } from 'lucide-react';
import type { NavigationPreview, XY, XYZ } from '../core/navigation';

function useSize(ref: RefObject<HTMLDivElement | null>) {
  const [size, set] = useState({ w: 800, h: 410 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect;
      if (w && h) set({ w, h });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function useWheel(
  ref: RefObject<HTMLDivElement | null>,
  zoom: (factor: number, x: number, y: number) => void,
) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? element.clientHeight : 1;
      const rect = element.getBoundingClientRect();
      zoom(
        Math.exp(Math.max(-0.7, Math.min(0.7, -e.deltaY * unit * 0.002))),
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [ref, zoom]);
}

function useDrag(move: (dx: number, dy: number) => void) {
  const previous = useRef<{ id: number; x: number; y: number } | null>(null);
  return {
    onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
      if (e.button !== 0 || previous.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      previous.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
      const p = previous.current;
      if (p?.id !== e.pointerId) return;
      move(e.clientX - p.x, e.clientY - p.y);
      previous.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    onLostPointerCapture() {
      previous.current = null;
    },
  };
}

const views = [
  { label: '斜视', yaw: 38, pitch: 28 },
  { label: '俯视 XY', yaw: 0, pitch: 90 },
  { label: '正视 XZ', yaw: 0, pitch: 0 },
  { label: '侧视 YZ', yaw: 90, pitch: 0 },
];

export function CloudView({ points }: { points: XYZ[] }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { w, h } = useSize(host);
  const [angle, setAngle] = useState(views[0]);
  const [scale, setScale] = useState(1);
  const zoom = (factor: number) => setScale((old) => Math.max(0.2, Math.min(12, old * factor)));
  useWheel(host, zoom);
  const drag = useDrag((dx, dy) =>
    setAngle((v) => ({
      label: '',
      yaw: v.yaw + dx * 0.45,
      pitch: Math.max(-90, Math.min(90, v.pitch + dy * 0.45)),
    })),
  );
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    el.width = Math.max(1, Math.round(w * ratio));
    el.height = Math.max(1, Math.round(h * ratio));
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!points.length) return;
    const yaw = (angle.yaw * Math.PI) / 180,
      pitch = (angle.pitch * Math.PI) / 180;
    const cs = Math.cos(yaw),
      sn = Math.sin(yaw),
      cp = Math.cos(pitch),
      sp = Math.sin(pitch);
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity,
      z0 = Infinity,
      z1 = -Infinity;
    const projected = points.map(([x, y, z]) => {
      const u = cs * x + sn * y,
        v = sp * (-sn * x + cs * y) + cp * z;
      x0 = Math.min(x0, u);
      x1 = Math.max(x1, u);
      y0 = Math.min(y0, v);
      y1 = Math.max(y1, v);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
      return [u, v, z];
    });
    const k =
      Math.min((w - 32) / Math.max(0.1, x1 - x0), (h - 32) / Math.max(0.1, y1 - y0)) * scale;
    const palette = Array.from({ length: 32 }, (_, i) => {
      const t = i / 31;
      return 'rgb(' + [64 + 185 * t, 219 - 37 * t, 230 - 157 * t].map(Math.round).join(',') + ')';
    });
    for (const [u, v, z] of projected) {
      ctx.fillStyle = palette[Math.round((31 * (z - z0)) / Math.max(0.01, z1 - z0))];
      ctx.fillRect(w / 2 + (u - (x0 + x1) / 2) * k, h / 2 - (v - (y0 + y1) / 2) * k, 2, 2);
    }
  }, [points, angle, scale, w, h]);
  return (
    <>
      <div className="nav-view-controls">
        <div className="segmented" aria-label="点云视角">
          {views.map((v) => (
            <button
              key={v.label}
              aria-pressed={angle.label === v.label}
              className={angle.label === v.label ? 'selected' : ''}
              onClick={() => setAngle(v)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <div className="nav-zoom">
          <button className="icon-button" aria-label="缩小点云" onClick={() => zoom(1 / 1.3)}>
            <Minus size={15} />
          </button>
          <button className="icon-button" aria-label="放大点云" onClick={() => zoom(1.3)}>
            <Plus size={15} />
          </button>
          <button
            className="icon-button"
            aria-label="复位点云视角"
            onClick={() => {
              setAngle(views[0]);
              setScale(1);
            }}
          >
            <Focus size={15} />
          </button>
        </div>
      </div>
      <div className="navigation-drawing" ref={host} {...drag}>
        <canvas ref={canvas} aria-label="累计三维点云，颜色随高度从青色过渡到黄色" />
      </div>
      <div className="nav-caption">
        <span>拖动旋转 · 滚轮缩放</span>
        <span>
          低 <i className="nav-height-ramp" /> 高
        </span>
      </div>
    </>
  );
}

interface MapViewProps {
  data: NavigationPreview | null;
  route: XY[];
  liveMapUrl?: string;
  fresh: boolean;
  elapsed: number;
}
export function RouteView({ data, route, liveMapUrl, fresh, elapsed }: MapViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const { w, h } = useSize(host);
  const [camera, setCamera] = useState<{ x: number; y: number; k: number } | null>(null);
  const [layer, setLayer] = useState<'raw' | 'filtered'>('raw');
  const [badImage, setBadImage] = useState('');
  const fit = useMemo(() => {
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity;
    function include(x: number, y: number) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    if (data?.map) {
      const [x, y, resolution, nx, ny] = data.map;
      include(x, y);
      include(x + resolution * nx, y + resolution * ny);
    } else {
      for (const [x, y] of route) include(x, y);
      for (const [x, y] of data?.track || []) include(x, y);
      if (data?.pose) include(data.pose[0], data.pose[1]);
      if (data?.goal) include(...data.goal);
    }
    if (x0 === Infinity) return { x: 0, y: 0, k: 25 };
    return {
      x: (x0 + x1) / 2,
      y: (y0 + y1) / 2,
      k: Math.min((w - 40) / Math.max(1, x1 - x0), (h - 40) / Math.max(1, y1 - y0)),
    };
  }, [data, route, w, h]);
  const view = camera || fit;
  function zoom(factor: number, px = w / 2, py = h / 2) {
    const k = Math.max(0.001, Math.min(15000, view.k * factor));
    setCamera({
      k,
      x: view.x + (px - w / 2) * (1 / view.k - 1 / k),
      y: view.y - (py - h / 2) * (1 / view.k - 1 / k),
    });
  }
  useWheel(host, zoom);
  const drag = useDrag((dx, dy) =>
    setCamera({ ...view, x: view.x - dx / view.k, y: view.y + dy / view.k }),
  );
  const xy = (x: number, y: number): XY => [
    w / 2 + (x - view.x) * view.k,
    h / 2 - (y - view.y) * view.k,
  ];
  const line = (points: XY[]) => points.map(([x, y]) => xy(x, y).join(',')).join(' ');
  const [ox, oy, res, nx, ny] = data?.map ?? [0, 0, 1, 0, 0];
  const [ix, iy] = xy(ox, oy + ny * res);
  const [px, py] = data?.pose ? xy(data.pose[0], data.pose[1]) : [0, 0];
  const goal = data?.goal || (data ? null : route.at(-1));
  const scanFresh =
    layer === 'raw'
      ? (data?.scanAgeSeconds ?? 1) + elapsed < 1
      : (data?.filteredAgeSeconds ?? 0.5) + elapsed < 0.5;
  const scan = fresh && scanFresh ? (layer === 'raw' ? data?.scan : data?.filteredScan) || [] : [];
  const scaleBar = 10 ** Math.floor(Math.log10(90 / view.k));
  return (
    <>
      <div className="nav-view-controls">
        {data ? (
          <label className="nav-layer">
            雷达图层{' '}
            <select
              aria-label="雷达图层"
              value={layer}
              onChange={(e) => setLayer(e.target.value as typeof layer)}
            >
              <option value="raw">原始扫描</option>
              <option value="filtered">去地面扫描</option>
            </select>
          </label>
        ) : (
          <span className="nav-legend">
            <i />
            规划路线
          </span>
        )}
        <div className="nav-zoom">
          <button className="secondary" onClick={() => setCamera(null)}>
            全图
          </button>
          {data?.pose && (
            <button
              className="secondary"
              onClick={() => setCamera({ x: data.pose![0], y: data.pose![1], k: w / 9 })}
            >
              定位近景
            </button>
          )}
          <button className="icon-button" aria-label="缩小地图" onClick={() => zoom(1 / 1.4)}>
            <Minus size={15} />
          </button>
          <button className="icon-button" aria-label="放大地图" onClick={() => zoom(1.4)}>
            <Plus size={15} />
          </button>
        </div>
      </div>
      <div className="navigation-drawing navigation-plan" ref={host} {...drag}>
        <svg viewBox={'0 0 ' + w + ' ' + h} role="img" aria-label="导航地图与路线">
          {liveMapUrl && data?.map && (
            <image
              href={liveMapUrl}
              x={ix}
              y={iy}
              width={res * nx * view.k}
              height={res * ny * view.k}
              preserveAspectRatio="none"
              style={{ imageRendering: 'pixelated' }}
              onLoad={() => setBadImage('')}
              onError={() => setBadImage(liveMapUrl)}
            />
          )}
          <polyline
            points={line(route)}
            fill="none"
            stroke="#14a992"
            strokeWidth="3.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {data && (
            <polyline
              points={line(data.track)}
              fill="none"
              stroke="#bc66bf"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          )}
          {scan.length > 0 && (
            <path
              d={scan.map(([x, y]) => 'M' + xy(x, y).join(' ') + 'h0.1').join('')}
              stroke="#5088ef"
              strokeWidth="3"
              strokeLinecap="round"
              fill="none"
            />
          )}
          {goal && (
            <circle
              cx={xy(...goal)[0]}
              cy={xy(...goal)[1]}
              r="5"
              fill="#ed9a52"
              stroke="#3f302b"
              strokeWidth="1.3"
            />
          )}
          {!data && route.length > 1 && (
            <circle
              cx={xy(...route[0])[0]}
              cy={xy(...route[0])[1]}
              r="4"
              fill="#43cbbb"
              stroke="#223b39"
              strokeWidth="1.3"
            />
          )}
          {data?.pose && (
            <path
              transform={
                'translate(' + px + ' ' + py + ') rotate(' + (-data.pose[2] * 180) / Math.PI + ')'
              }
              d="M12 0 L-7 -6 L-4 0 L-7 6 Z"
              fill={fresh && data.localized ? '#1d394d' : '#8b8b8b'}
              stroke="#fff"
              strokeWidth="1.5"
            />
          )}
          <g transform={'translate(14 ' + (h - 19) + ')'}>
            <rect
              x="-4"
              y="-13"
              width={Math.max(scaleBar * view.k, 38) + 9}
              height="24"
              rx="3"
              fill="#142330"
              opacity=".86"
            />
            <text fill="#ebf3f5" fontSize="10">
              {Number(scaleBar.toPrecision(2))} m
            </text>
            <path d={'M0 4 h' + scaleBar * view.k} stroke="#ebf3f5" strokeWidth="2" />
          </g>
        </svg>
      </div>
      <div className="nav-caption">
        <span>拖动平移 · 滚轮缩放</span>
        {data && (
          <span className="nav-legend">
            <i />
            规划 <i className="track" />
            轨迹 <i className="goal" />
            目标
          </span>
        )}
      </div>
      {badImage && badImage === liveMapUrl && (
        <p className="nav-warning" role="status">
          现场底图读取失败，仍可查看定位和路线。
        </p>
      )}
      {fresh && !scanFresh && (
        <p className="nav-warning">
          {layer === 'filtered' ? data?.filteredReason || '去地面扫描已过期' : '原始扫描未更新'}
        </p>
      )}
    </>
  );
}
