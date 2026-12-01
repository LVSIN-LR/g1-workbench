import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Camera, ScanLine, Box, Monitor, Maximize, PlugZap, Unplug } from 'lucide-react';
import { useLiveStream } from '../adapters/live';
import type { LiveChannel, LivePacket } from '../core/live';
import { ChannelStatus } from './ConnectionStatus';

function FrameAge({ receivedAt, active }: { receivedAt: number | null; active: boolean }) {
  const [now, setNow] = useState(Date.now());
  const hasFrame = receivedAt !== null;
  useEffect(() => {
    setNow(Date.now());
    if (!active || !hasFrame) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [hasFrame, active]);
  return <>{receivedAt ? (Math.max(0, now - receivedAt) / 1000).toFixed(1) + ' s' : '—'}</>;
}

function validateVisual(p: LivePacket) {
  if (p.type !== 'frame') return;
  if (p.channel === 'lidar') {
    if (
      !Array.isArray(p.points) ||
      p.points.length > 9000 ||
      p.points.length % 3 ||
      !p.points.every(Number.isFinite)
    )
      throw Error('点云格式无效');
  } else if (
    typeof p.image !== 'string' ||
    p.image.length > 1200000 ||
    !/^[a-zA-Z0-9+/=]+$/.test(p.image)
  )
    throw Error('图像格式无效');
}
function PointCloud({ points }: { points: number[] }) {
  const host = useRef<HTMLDivElement>(null),
    data = useRef(points);
  data.current = points;
  const [error, setError] = useState('');
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setError('WebGL 不可用');
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene(),
      camera = new THREE.PerspectiveCamera(50, 1, 0.05, 200);
    camera.position.set(4, 3, 4);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    const geometry = new THREE.BufferGeometry(),
      material = new THREE.PointsMaterial({ color: '#79dbe9', size: 0.027 });
    const cloud = new THREE.Points(geometry, material);
    cloud.rotation.x = -Math.PI / 2;
    scene.add(cloud);
    const grid = new THREE.GridHelper(10, 20, '#3a5c6d', '#253541');
    scene.add(grid);
    const resize = new ResizeObserver(() => {
      if (el.clientWidth && el.clientHeight) {
        renderer.setSize(el.clientWidth, el.clientHeight);
        camera.aspect = el.clientWidth / el.clientHeight;
        camera.updateProjectionMatrix();
      }
    });
    resize.observe(el);
    let animation = 0,
      previous: number[] | null = null;
    const draw = () => {
      animation = requestAnimationFrame(draw);
      if (document.hidden) return;
      if (previous !== data.current) {
        previous = data.current;
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.current, 3));
        geometry.computeBoundingSphere();
      }
      controls.update();
      renderer.render(scene, camera);
    };
    draw();
    return () => {
      cancelAnimationFrame(animation);
      resize.disconnect();
      controls.dispose();
      geometry.dispose();
      material.dispose();
      grid.geometry.dispose();
      (grid.material as THREE.Material).dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  return (
    <div className="live-cloud" ref={host}>
      {error && <p>{error}</p>}
    </div>
  );
}
function Preview({ channel, name }: { channel: LiveChannel; name: string }) {
  const stream = useLiveStream(channel, true, validateVisual),
    viewport = useRef<HTMLDivElement>(null);
  const p = stream.packet;
  return (
    <div className="panel live-panel">
      <div className="panel-heading">
        <b>{name}</b>
        <ChannelStatus channel={channel} />
      </div>
      <div className={'live-viewport ' + (!stream.fresh ? 'not-fresh' : '')} ref={viewport}>
        {p?.image ? (
          <img src={'data:image/jpeg;base64,' + p.image} alt={`${name}真实末帧`} />
        ) : p?.points ? (
          <PointCloud points={p.points} />
        ) : (
          <div className="live-empty">
            <Monitor size={48} strokeWidth={1} />
            <h3>{stream.status === 'unconfigured' ? `${name}待接入` : `等待${name}`}</h3>
            <p>{stream.message}</p>
            <small>
              {stream.canStart
                ? '点击连接后读取真实画面；不会自动连接'
                : '完成数据源核对后，即可在这里预览'}
            </small>
          </div>
        )}
        {p && !stream.fresh && <div className="live-stale">已停止或过期 · 此画面不是当前状态</div>}
        <button
          className="icon-button fullscreen"
          title="全屏查看"
          aria-label="全屏查看"
          onClick={() => void viewport.current?.requestFullscreen().catch(() => {})}
        >
          <Maximize size={18} />
        </button>
      </div>
      <div className="live-controls">
        <button
          className={stream.active ? 'secondary' : 'primary'}
          onClick={stream.active ? stream.stop : stream.start}
          disabled={!stream.active && !stream.canStart}
          title={!stream.canStart ? stream.message : undefined}
        >
          {stream.active ? <Unplug size={15} /> : <PlugZap size={15} />}{' '}
          {stream.active ? '停止预览' : stream.status === 'unconfigured' ? '等待配置' : '连接预览'}
        </button>
        <span role="status">{stream.message}</span>
      </div>
      <div className="source-fields">
        <div>
          <small>来源 / 坐标系</small>
          <b>{p?.frameId || '待核对'}</b>
        </div>
        <div>
          <small>源时间戳（原时钟）</small>
          <b className="mono">
            {p?.stamp ? `${p.stamp.sec}.${String(p.stamp.nanosec).padStart(9, '0')}` : '未提供'}
          </b>
        </div>
        <div>
          <small>显示帧率 / 本地新鲜度</small>
          <b>
            {stream.fresh ? stream.fps.toFixed(1) + ' fps' : '—'} /{' '}
            <FrameAge receivedAt={stream.receivedAt} active={stream.active} />
          </b>
        </div>
        <div>
          <small>
            {channel === 'lidar'
              ? '抽样点数 / 原始点数'
              : channel === 'depth'
                ? '显示距离 / 有效像素'
                : '查看方式'}
          </small>
          <b>
            {channel === 'lidar'
              ? `${(p?.points?.length ?? 0) / 3} / ${p?.pointCount ?? '—'}`
              : channel === 'depth'
                ? p?.displayRangeMeters
                  ? `${p.displayRangeMeters.join('–')} m / ${((p.validFraction ?? 0) * 100).toFixed(0)}%`
                  : '待数据'
                : '只读 · 不接收键鼠'}
          </b>
        </div>
      </div>
    </div>
  );
}
export function LiveDesktop() {
  return (
    <div className="page-enter">
      <div className="section-lead">
        <div>
          <span className="eyebrow">PC2 · LIVE DESKTOP</span>
          <h2>把 PC2，放在眼前</h2>
          <p>查看 PC2 当前桌面，支持全屏预览。连接与画面新鲜度独立显示。</p>
        </div>
        <span className="badge">只看画面</span>
      </div>
      <Preview channel="desktop" name="PC2 桌面" />
      <div className="note">
        当前网页提供只读画面，不接收键鼠。NoMachine 交互连接仍在排查，桌面预览与它分别验证。
      </div>
    </div>
  );
}
export function LiveSensors() {
  const [channel, setChannel] = useState<'rgb' | 'depth' | 'lidar'>('rgb');
  const items = [
    { id: 'rgb', name: '彩色相机', icon: Camera },
    { id: 'depth', name: '深度视图', icon: ScanLine },
    { id: 'lidar', name: '三维点云', icon: Box },
  ] as const;
  return (
    <div className="page-enter">
      <div className="section-lead">
        <div>
          <span className="eyebrow">SENSOR STUDIO</span>
          <h2>感知世界的每一层</h2>
          <p>订阅已有 RGB、深度和雷达数据；切换通道即结束上一条预览。</p>
        </div>
      </div>
      <div className="live-tabs">
        {items.map((i) => (
          <button
            key={i.id}
            className={i.id === channel ? 'primary' : 'secondary'}
            onClick={() => setChannel(i.id)}
          >
            <i.icon size={18} />
            {i.name}
            <ChannelStatus channel={i.id} compact />
          </button>
        ))}
      </div>
      <Preview key={channel} channel={channel} name={items.find((i) => i.id === channel)!.name} />
      <div className="note">
        深度颜色图用于预览，点云最多显示 3,000
        个抽样点。各通道未做时间同步，不能作为已标定融合结果。热成像、声音与环境接口保留后续扩展。
      </div>
    </div>
  );
}
