import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  Camera,
  ScanLine,
  Box,
  Monitor,
  Maximize,
  PlugZap,
  Unplug,
  Compass,
  Pause,
  Play,
} from 'lucide-react';
import { useLiveStream, type ImuReading } from '../adapters/live';
import type { LivePacket } from '../core/live';
import { ChannelStatus } from './ConnectionStatus';
import { EnvironmentReadings } from './EnvironmentReadings';
import './sensor-wall.css';

function FrameAge({ receivedAt, active }: { receivedAt: number | null; active: boolean }) {
  const [now, setNow] = useState(Date.now());
  const hasFrame = receivedAt !== null;
  useEffect(() => {
    setNow(Date.now());
    if (!hasFrame) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [hasFrame, active]);
  return <>{receivedAt ? (Math.max(0, now - receivedAt) / 1000).toFixed(1) + ' s' : '—'}</>;
}

function validateVisual(p: LivePacket) {
  if (p.type !== 'frame') return;
  if (p.channel === 'imu') {
    if (
      !['lowstate-pelvis', 'secondary-imu', 'ros-imu'].includes(p.imuSource || '') ||
      (![p.imuAccelerometer, p.imuGyroscope, p.imuRpy].some((v) => vector(v, 3)) &&
        !unitQuaternion(p.imuQuaternion))
    )
      throw Error('IMU 来源或观测值无效');
  } else if (p.channel === 'lidar') {
    if (
      !Array.isArray(p.points) ||
      p.points.length > 9000 ||
      p.points.length % 3 ||
      !p.points.every(Number.isFinite)
    )
      throw Error('点云格式无效');
  } else if (
    typeof p.image !== 'string' ||
    !p.image.startsWith('/9j/') ||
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
    const position = new THREE.BufferAttribute(new Float32Array(9000), 3);
    position.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', position);
    geometry.setDrawRange(0, 0);
    const cloud = new THREE.Points(geometry, material);
    cloud.frustumCulled = false;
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
        position.array.set(data.current);
        position.needsUpdate = true;
        geometry.setDrawRange(0, data.current.length / 3);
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
function vector(values: (number | null)[] | undefined, length: number): values is number[] {
  return (
    !!values &&
    values.length === length &&
    values.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}
function unitQuaternion(values: (number | null)[] | undefined): values is number[] {
  return vector(values, 4) && Math.abs(Math.hypot(...values) - 1) < 0.1;
}
function orientation(packet: LivePacket) {
  if (vector(packet.imuRpy, 3)) return packet.imuRpy.map((v) => (v * 180) / Math.PI);
  if (!unitQuaternion(packet.imuQuaternion)) return null;
  const norm = Math.hypot(...packet.imuQuaternion);
  const [w, x, y, z] = packet.imuQuaternion.map((v) => v / norm);
  return [
    Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
    Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))),
    Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
  ].map((v) => (v * 180) / Math.PI);
}
const imuLabels = {
  'lowstate-pelvis': '骨盆 IMU',
  'secondary-imu': '躯干 IMU',
  'ros-imu': '雷达 IMU',
};
function ImuView({
  readings,
  connected,
}: {
  readings: Record<string, ImuReading>;
  connected: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="imu-readings">
      {Object.entries(imuLabels).map(([id, name]) => {
        const sample = readings[id],
          p = sample?.packet,
          current = !!sample && connected && sample.freshUntil > Math.max(now, Date.now());
        if (!p)
          return (
            <section key={id} className="imu-source">
              <div className="imu-source-heading">
                <b>{name}</b>
                <span>未收到</span>
              </div>
            </section>
          );
        const angles = orientation(p);
        return (
          <section key={id} className="imu-source" data-source={id} data-fresh={current}>
            <div className="imu-source-heading">
              <b>{p.sourceLabel || name}</b>
              <span>
                {current ? '实时' : '最近读数'} ·{' '}
                {new Date(sample.receivedAt).toLocaleTimeString('zh-CN', { hour12: false })}
              </span>
            </div>
            <p className="imu-frame">{p.frameId || name}</p>
            <dl>
              {[
                ['加速度 XYZ（m/s²）', vector(p.imuAccelerometer, 3) ? p.imuAccelerometer : null],
                ['角速度 XYZ（rad/s）', vector(p.imuGyroscope, 3) ? p.imuGyroscope : null],
                ['横滚 / 俯仰 / 偏航（°）', angles],
              ].map(([title, values]) => (
                <div key={String(title)}>
                  <dt>{title}</dt>
                  <dd>
                    {Array.isArray(values) ? values.map((v) => v.toFixed(2)).join(' / ') : '未提供'}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        );
      })}
    </div>
  );
}
const icons = { rgb: Camera, depth: ScanLine, lidar: Box, imu: Compass, desktop: Monitor };
function Preview({
  channel,
  name,
  visible = true,
  automatic = false,
}: {
  channel: keyof typeof icons;
  name: string;
  visible?: boolean;
  automatic?: boolean;
}) {
  const stream = useLiveStream(channel, visible, validateVisual, automatic);
  const viewport = useRef<HTMLDivElement>(null);
  const p = stream.packet,
    Icon = icons[channel];
  const sourceName = p?.sourceLabel || p?.sourceKind || p?.frameId;
  const [imageFailed, setImageFailed] = useState<number | null>(null);
  const broken = !!p?.image && imageFailed === p.sequence;
  const showCurrent = stream.fresh && !broken;
  const enableText = stream.needsActivation
    ? '开启深度（会占用相机）'
    : channel === 'desktop'
      ? '连接预览'
      : '恢复预览';
  return (
    <section className="panel live-panel sensor-tile" aria-label={name + '预览'}>
      <div className="panel-heading">
        <b>
          <Icon size={17} /> {name}
        </b>
        <div className="sensor-heading-actions">
          {broken ? (
            <span className="channel-status state-error">画面解码失败</span>
          ) : (
            <ChannelStatus channel={channel} />
          )}
          {channel === 'imu' && (
            <button
              className="icon-button"
              title="全屏查看"
              aria-label={'全屏查看' + name}
              onClick={() => void viewport.current?.requestFullscreen().catch(() => {})}
            >
              <Maximize size={17} />
            </button>
          )}
        </div>
      </div>
      <div
        className={
          'live-viewport ' +
          (channel === 'imu' ? 'imu-viewport ' : '') +
          (!showCurrent ? 'not-fresh' : '')
        }
        ref={viewport}
      >
        {channel === 'imu' ? (
          <ImuView readings={stream.imus} connected={stream.fresh} />
        ) : p?.image ? (
          <img
            src={'data:image/jpeg;base64,' + p.image}
            alt={name + (showCurrent ? '实时画面' : '最近有效画面')}
            onError={() => setImageFailed(p.sequence)}
            onLoad={() => setImageFailed(null)}
          />
        ) : p?.points ? (
          <PointCloud points={p.points} />
        ) : (
          <div className="live-empty">
            <Icon size={35} strokeWidth={1} />
            <h3>{stream.needsActivation ? '等待手动开启' : '等待' + name}</h3>
          </div>
        )}
        {broken && <div className="live-stale">图像解码失败，等待有效图像</div>}
        {p && channel !== 'imu' && !showCurrent && !broken && (
          <div className="live-stale">最近有效帧 · 当前未更新</div>
        )}
        {channel !== 'imu' && (
          <button
            className="icon-button fullscreen"
            title="全屏查看"
            aria-label={'全屏查看' + name}
            onClick={() => void viewport.current?.requestFullscreen().catch(() => {})}
          >
            <Maximize size={17} />
          </button>
        )}
      </div>
      <div className="live-controls">
        <button
          className={stream.active ? 'secondary' : 'primary'}
          disabled={!visible || (!stream.active && !stream.canStart)}
          title={stream.message}
          onClick={stream.active ? stream.stop : stream.start}
        >
          {stream.active ? <Unplug size={14} /> : <PlugZap size={14} />}
          {stream.active ? '停止预览' : stream.canStart ? enableText : '等待配置'}
        </button>
        <span role="status">{broken ? '当前 JPEG 无法解码' : stream.message}</span>
      </div>
      {stream.needsActivation && (
        <p className="sensor-activation-note">
          仅在 Hiking 待机时短暂读取深度；结束后释放相机，需再次手动开启。
        </p>
      )}
      <dl className="sensor-facts">
        <div>
          <dt>数据来源</dt>
          <dd>{channel === 'imu' ? '各 IMU 独立采样' : sourceName || '等待数据'}</dd>
        </div>
        <div>
          <dt>本机最近收帧</dt>
          <dd>
            {stream.receivedAt
              ? new Date(stream.receivedAt).toLocaleTimeString('zh-CN', { hour12: false })
              : '—'}
            {stream.receivedAt && (
              <>
                {' '}
                · <FrameAge receivedAt={stream.receivedAt} active={stream.active} /> 前
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>接收帧率</dt>
          <dd>{showCurrent && stream.fps > 0 ? stream.fps.toFixed(1) + ' fps' : '—'}</dd>
        </div>
        {p?.stamp && (
          <div>
            <dt>源时间戳（秒）</dt>
            <dd>
              {p.stamp.sec}.{String(p.stamp.nanosec).padStart(9, '0')}
            </dd>
          </div>
        )}
        {p?.frameId && channel !== 'imu' && (
          <div>
            <dt>坐标系 / 设备</dt>
            <dd>{p.frameId}</dd>
          </div>
        )}
        {p?.width && p.height ? (
          <div>
            <dt>预览分辨率</dt>
            <dd>
              {p.width} × {p.height}
            </dd>
          </div>
        ) : null}
        {channel === 'depth' && (
          <>
            <div>
              <dt>有效像素</dt>
              <dd>
                {Number.isFinite(p?.validFraction)
                  ? (100 * p!.validFraction!).toFixed(1) + '%'
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>实测深度范围</dt>
              <dd>
                {p?.depthRangeMeters?.length === 2
                  ? p.depthRangeMeters.map((v) => v.toFixed(2)).join(' – ') + ' m'
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>显示范围</dt>
              <dd>
                {p?.displayRangeMeters?.length === 2
                  ? p.displayRangeMeters.join(' – ') + ' m'
                  : '—'}
              </dd>
            </div>
          </>
        )}
        {channel === 'lidar' && (
          <div>
            <dt>显示点数 / 原始点数</dt>
            <dd>
              {p?.points ? p.points.length / 3 : '—'} / {p?.pointCount ?? '—'}
            </dd>
          </div>
        )}
      </dl>
    </section>
  );
}
export function LiveDesktop() {
  return (
    <div className="page-enter">
      <div className="section-lead">
        <div>
          <h2>PC2 桌面</h2>
          <p>手动连接以只读方式查看 PC2 桌面。</p>
        </div>
      </div>
      <Preview channel="desktop" name="PC2 桌面" />
    </div>
  );
}
const sensorTiles = [
  { channel: 'rgb', name: '彩色相机' },
  { channel: 'depth', name: '深度相机' },
  { channel: 'lidar', name: '三维点云' },
  { channel: 'imu', name: '惯性传感器' },
] as const;
export function LiveSensors() {
  const [enabled, setEnabled] = useState(true);
  return (
    <div className="page-enter">
      <div className="section-lead">
        <div>
          <h2>传感器</h2>
          <p>各数据源独立采样，按各自的收帧时间更新。</p>
        </div>
        <button className="secondary" onClick={() => setEnabled(!enabled)}>
          {enabled ? <Pause size={14} /> : <Play size={14} />}{' '}
          {enabled ? '暂停所有预览' : '恢复只读预览'}
        </button>
      </div>
      <div className="sensor-wall">
        {sensorTiles.map((t) => (
          <Preview key={t.channel} {...t} automatic visible={enabled} />
        ))}
      </div>
      <EnvironmentReadings visible={enabled} />
    </div>
  );
}
