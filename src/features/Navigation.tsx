import { useEffect, useRef, useState } from 'react';
import { Crosshair, ExternalLink, FileUp, Map, Radio, Square, View } from 'lucide-react';
import { parseMappingPcd, maxPcdBytes } from '../../scripts/navigation-pcd.mjs';
import { readRouteCsv } from '../core/navigation';
import type { MappingPreview, NavigationPreview, XY } from '../core/navigation';
import { CloudView, RouteView } from './NavigationViews';
import './navigation.css';

type Tab = 'mapping' | 'navigation';
type Reading = MappingPreview | NavigationPreview;
type FileData =
  | { tab: 'mapping'; name: string; cloud: Pick<MappingPreview, 'points' | 'totalPoints'> }
  | { tab: 'navigation'; name: string; route: XY[] };

const urls = { mapping: '/api/navigation/mapping', navigation: '/api/navigation/state' };

function timestamp(value: number | null | undefined) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
}

function Preview({ tab, visible }: { tab: Tab; visible: boolean }) {
  const isMapping = tab === 'mapping';
  const [reading, setReading] = useState(false);
  const [sample, setSample] = useState<Reading | null>(null);
  const [requestAt, setRequestAt] = useState(0);
  const [, expire] = useState(0);
  const [imported, setImported] = useState<FileData | null>(null);
  const [error, setError] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [generation, setGeneration] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileVersion = useRef(0);
  useEffect(
    () => () => {
      fileVersion.current++;
    },
    [],
  );
  useEffect(() => {
    if (!visible) setReading(false);
  }, [visible]);
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) setReading(false);
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, []);
  useEffect(() => {
    if (!reading || !visible) return;
    const cancelled = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const pull = async () => {
      const began = performance.now();
      try {
        const response = await fetch(urls[tab], {
          cache: 'no-store',
          signal: AbortSignal.any([cancelled.signal, AbortSignal.timeout(4500)]),
        });
        if (!response.ok) throw Error('工作台数据服务未就绪。');
        const data = (await response.json()) as Reading;
        if (data.source !== tab || !['live', 'stale', 'unavailable'].includes(data.state))
          throw Error('工作台数据服务返回了未知格式。');
        if (!cancelled.signal.aborted) {
          setRequestAt(began);
          setSample(data);
          setError('');
        }
      } catch (e) {
        if (!cancelled.signal.aborted) {
          setSample(null);
          setError(
            e instanceof Error && e.name === 'Error' ? e.message : '预览读取中断，正在重新连接。',
          );
        }
      } finally {
        if (!cancelled.signal.aborted) timer = setTimeout(pull, isMapping ? 1500 : 250);
      }
    };
    void pull();
    return () => {
      cancelled.abort();
      clearTimeout(timer);
    };
  }, [tab, visible, reading, isMapping]);

  // Expire the displayed observations even when a newer HTTP request stalls.
  useEffect(() => {
    if (!reading || sample?.state !== 'live') return;
    const elapsed = performance.now() - requestAt;
    const remaining =
      sample.source === 'mapping'
        ? [(sample.updatedAt ?? 0) + 5000 - Date.now()]
        : [
            2000 - elapsed,
            (1 - (sample.scanAgeSeconds ?? 1)) * 1000 - elapsed,
            (0.5 - (sample.filteredAgeSeconds ?? 0.5)) * 1000 - elapsed,
          ];
    const timers = remaining
      .filter((ms) => ms >= 0)
      .map((ms) => setTimeout(() => expire((n) => n + 1), Math.ceil(ms) + 1));
    return () => timers.forEach(clearTimeout);
  }, [sample, reading, requestAt]);

  function start() {
    fileVersion.current++;
    setLoadingFile(false);
    setImported(null);
    setSample(null);
    setError('');
    setGeneration((n) => n + 1);
    setReading(true);
  }

  async function openFile(file?: File) {
    if (!file) return;
    const version = ++fileVersion.current;
    setLoadingFile(true);
    setError('');
    setReading(false);
    try {
      let parsed: FileData;
      if (isMapping) {
        if (file.size > maxPcdBytes) throw Error('点云文件上限为 64 MiB。');
        const cloud = parseMappingPcd(new Uint8Array(await file.arrayBuffer()));
        parsed = { tab: 'mapping', name: file.name, cloud };
      } else {
        if (file.size > 8 * 1024 * 1024) throw Error('路线 CSV 上限为 8 MiB。');
        parsed = { tab: 'navigation', name: file.name, route: readRouteCsv(await file.text()) };
      }
      if (version !== fileVersion.current) return;
      setSample(null);
      setGeneration((n) => n + 1);
      setImported(parsed);
    } catch (e) {
      if (version === fileVersion.current)
        setError(e instanceof Error ? e.message : '文件读取失败。');
    } finally {
      if (version === fileVersion.current) setLoadingFile(false);
    }
  }
  const cloud =
    imported?.tab === 'mapping' ? imported.cloud : sample?.source === 'mapping' ? sample : null;
  const navigation = sample?.source === 'navigation' ? sample : null;
  const route = imported?.tab === 'navigation' ? imported.route : navigation?.path || [];
  const drawCloud = !!cloud?.points.length;
  const drawRoute = !!(
    navigation?.map ||
    navigation?.pose ||
    route.length ||
    navigation?.track.length
  );
  const elapsed = (performance.now() - requestAt) / 1000;
  const timedOut =
    sample?.state === 'live' &&
    (isMapping ? Date.now() - (sample.updatedAt ?? 0) >= 5000 : elapsed >= 2);
  const fresh = reading && sample?.state === 'live' && !timedOut;
  const stateLabel = loadingFile
    ? '正在读取文件'
    : imported
      ? '本地文件'
      : !reading
        ? sample
          ? '预览已停止'
          : '未连接'
        : fresh
          ? isMapping
            ? '快照已更新'
            : '定位更新中'
          : timedOut || sample?.state === 'stale'
            ? isMapping
              ? '历史快照'
              : '定位未更新'
            : sample?.state === 'unavailable' || error
              ? '未收到数据'
              : '正在连接';
  const detail =
    error ||
    (imported
      ? imported.name
      : reading && timedOut
        ? '等待下一次数据更新。'
        : reading && sample
          ? sample.message
          : '');
  return (
    <section
      className="panel navigation-panel"
      hidden={!visible}
      aria-label={isMapping ? '实时建图预览' : '可视化导航预览'}
    >
      <div className="navigation-actions">
        <div className="navigation-source" aria-live="polite">
          <span className={'nav-status' + (fresh ? ' fresh' : imported ? ' file' : '')}>
            <i />
            {stateLabel}
          </span>
          {detail && (
            <span className={error ? 'nav-warning' : 'nav-source-detail'} title={detail}>
              {detail}
            </span>
          )}
        </div>
        <div className="nav-buttons">
          <button className="secondary" onClick={() => fileInput.current?.click()}>
            <FileUp size={15} />
            {isMapping ? '打开 PCD' : '打开路线 CSV'}
          </button>
          <input
            hidden
            type="file"
            aria-label={isMapping ? '选择点云 PCD' : '选择路线 CSV'}
            accept={isMapping ? '.pcd' : '.csv'}
            ref={fileInput}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              void openFile(file);
            }}
          />
          <button
            className={reading ? 'secondary' : 'primary'}
            onClick={reading ? () => setReading(false) : start}
          >
            {reading ? <Square size={14} /> : <Radio size={16} />}
            {reading ? '停止预览' : isMapping ? '跟踪建图记录' : '连接导航预览'}
          </button>
        </div>
      </div>
      {isMapping && drawCloud ? (
        <CloudView key={generation} points={cloud!.points} />
      ) : !isMapping && drawRoute ? (
        <RouteView
          key={generation}
          data={navigation}
          route={route}
          fresh={fresh}
          elapsed={elapsed}
          liveMapUrl={navigation?.map ? '/api/navigation/map.png?view=' + generation : undefined}
        />
      ) : (
        <div className="navigation-empty">
          {isMapping ? <View size={40} strokeWidth={1.2} /> : <Map size={40} strokeWidth={1.2} />}
          <h3>{isMapping ? '查看累计点云' : '查看地图与路线'}</h3>
          <p>
            {isMapping
              ? '跟踪采集程序写入的累计点云，也可打开已保存的 PCD。'
              : '打开现场控制台后连接预览，查看定位与轨迹。离线时可打开已有的路线 CSV。'}
          </p>
        </div>
      )}
      {(drawCloud || drawRoute) && (
        <dl className="nav-facts">
          {isMapping ? (
            <>
              <div>
                <dt>快照点数</dt>
                <dd>{cloud!.totalPoints.toLocaleString()}</dd>
              </div>
              <div>
                <dt>显示点数</dt>
                <dd>{cloud!.points.length.toLocaleString()}</dd>
              </div>
              <div>
                <dt>{imported ? '来源' : '快照写入时间'}</dt>
                <dd>{imported ? '本地 PCD' : timestamp(sample?.updatedAt)}</dd>
              </div>
            </>
          ) : (
            <>
              <div>
                <dt>路线点数</dt>
                <dd>{route.length.toLocaleString()}</dd>
              </div>
              {imported ? (
                <div>
                  <dt>路线坐标</dt>
                  <dd>地图 X / Y，米</dd>
                </div>
              ) : (
                <>
                  <div>
                    <dt>最近位置（米）</dt>
                    <dd>
                      {navigation?.pose
                        ? navigation.pose
                            .slice(0, 2)
                            .map((n) => n.toFixed(2))
                            .join('，')
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>源时间</dt>
                    <dd>{timestamp(navigation?.updatedAt)}</dd>
                  </div>
                </>
              )}
            </>
          )}
        </dl>
      )}
      {!isMapping && (
        <div className="nav-console-link">
          <span>选点规划和现场运动控制由原导航控制台提供。</span>
          <a href="http://127.0.0.1:18768/" target="_blank" rel="noreferrer">
            打开原导航控制台 <ExternalLink size={14} />
          </a>
        </div>
      )}
    </section>
  );
}

export default function Navigation() {
  const [tab, setTab] = useState<Tab>('mapping');
  return (
    <div className="page-enter navigation-page">
      <div className="section-lead">
        <div>
          <h2>建图与导航</h2>
        </div>
      </div>
      <div className="live-tabs navigation-tabs" aria-label="建图与导航视图">
        <button
          className={tab === 'mapping' ? 'primary' : 'secondary'}
          aria-pressed={tab === 'mapping'}
          onClick={() => setTab('mapping')}
        >
          <View size={17} />
          实时建图
        </button>
        <button
          className={tab === 'navigation' ? 'primary' : 'secondary'}
          aria-pressed={tab === 'navigation'}
          onClick={() => setTab('navigation')}
        >
          <Crosshair size={17} />
          可视化导航
        </button>
      </div>
      <Preview tab="mapping" visible={tab === 'mapping'} />
      <Preview tab="navigation" visible={tab === 'navigation'} />
    </div>
  );
}
