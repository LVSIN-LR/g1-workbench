import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  SlidersHorizontal,
  Camera,
  Monitor,
  Workflow,
  Network,
  ChevronRight,
  ChevronDown,
  ArrowUpRight,
  Pause,
  Play,
  Undo2,
  Redo2,
  RotateCcw,
  Save,
  Download,
  Upload,
  Trash2,
  X,
  Move3D,
  Info,
  CheckCheck,
  Layers,
  BookOpen,
  Search,
  ExternalLink,
  Map,
} from 'lucide-react';
import { version } from '../package.json';
import type { RobotModel, Pose, TelemetryFrame } from './core/contracts';
import {
  movable,
  zeroPose,
  groupOf,
  groups,
  jointLabel,
  degrees,
  radians,
  clampJoint,
  parsePose,
  serializePose,
  preset,
  type Group,
  type PoseFile,
} from './core/pose';
import { createDemoAdapter } from './adapters/demo';
import RobotScene from './features/RobotScene';
import Trend from './features/Trend';
import { Tasks, Tools } from './features/Pages';
import { LiveSensors, LiveDesktop } from './features/LiveViews';
import Navigation from './features/Navigation';
import { useLiveStream } from './adapters/live';
import { telemetryFromPacket } from './core/live';
import { ConnectionSummary } from './features/ConnectionStatus';
type Page = 'overview' | 'pose' | 'sensors' | 'navigation' | 'desktop' | 'tasks' | 'tools';
const nav = [
  { id: 'overview', label: '机器人总览', icon: Box },
  { id: 'pose', label: '虚拟姿态', icon: SlidersHorizontal },
  { id: 'sensors', label: '传感器', icon: Camera },
  { id: 'navigation', label: '建图与导航', icon: Map },
  { id: 'desktop', label: 'PC2 桌面', icon: Monitor },
  { id: 'tasks', label: '任务中心', icon: Workflow },
  { id: 'tools', label: '连接与工具', icon: Network },
] as const;
const storageKey = 'g1-workbench.v0.poses';
function download(data: unknown, name: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function Value({ value, unit }: { value: number | null | undefined; unit: string }) {
  return (
    <>
      <b>{value == null ? '—' : value.toFixed(1)}</b>
      <small>{unit}</small>
    </>
  );
}
export default function App() {
  const [model, setModel] = useState<RobotModel | null>(null);
  const [loadError, setLoadError] = useState('');
  const [page, setPage] = useState<Page>('overview');
  const [selected, setSelected] = useState('waist_yaw_joint');
  const [group, setGroup] = useState<Group>('全身');
  const [query, setQuery] = useState('');
  const [demoFrame, setFrame] = useState<TelemetryFrame | null>(null);
  const [source, setSource] = useState<'live' | 'demo'>('live');
  const [followBody, setFollowBody] = useState(true);
  const live = useLiveStream('telemetry', !!model && page === 'overview' && source === 'live', (p) => {
    if (model) telemetryFromPacket(p, model);
  }, true);
  const liveFrame = useMemo(
    () => (live.packet && model ? telemetryFromPacket(live.packet, model) : null),
    [live.packet, model],
  );
  const frame = source === 'demo' ? demoFrame : liveFrame;
  const sourceLabel = source === 'demo' ? '演示数据' : live.label;
  const [paused, setPaused] = useState(false);
  const [metric, setMetric] = useState<'position' | 'temperature'>('position');
  const [trendMetric, setTrendMetric] = useState<'position' | 'velocity' | 'temperature'>('position');
  const [detailTab, setDetailTab] = useState<'readings' | 'model'>('readings');
  const pageSurface = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const transition = pageSurface.current?.animate(
      [{ opacity: 0.4, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { duration: 240, easing: 'cubic-bezier(.22,1,.36,1)' },
    );
    return () => transition?.cancel();
  }, [page]);
  const [pose, setPose] = useState<Pose>({});
  const [history, setHistory] = useState<Pose[]>([]);
  const [future, setFuture] = useState<Pose[]>([]);
  const [poses, setPoses] = useState<PoseFile[]>([]);
  const [compare, setCompare] = useState<Pose | null>(null);
  const [poseName, setPoseName] = useState('我的姿态 01');
  const [toast, setToast] = useState('');
  const [help, setHelp] = useState(false);
  const [modelInfo, setModelInfo] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const gesture = useRef<Pose | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const select = useCallback((id: string) => setSelected(id), []);
  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/model.json', { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw Error('模型索引加载失败，请重新构建后启动。');
        return r.json();
      })
      .then((m: RobotModel) => {
        setModel(m);
        setPose(zeroPose(m));
        try {
          const raw = localStorage.getItem(storageKey);
          if (raw) {
            const data = JSON.parse(raw);
            if (!Array.isArray(data) || data.length > 25) throw Error();
            setPoses(data.map((p) => parsePose(p, m)));
          }
        } catch {
          notify('本地姿态库无法读取，原始存储未被覆盖。可从 JSON 备份重新导入。');
        }
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setLoadError(e.message);
      });
    return () => {
      controller.abort();
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [notify]);
  useEffect(() => {
    if (!model || paused || page !== 'overview' || source !== 'demo') return;
    return createDemoAdapter(model).subscribe(setFrame, notify);
  }, [model, paused, page, notify, source]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setHelp(false);
        setModelInfo(false);
        setDrawer(false);
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, []);
  useEffect(() => {
    if (!help && !modelInfo) return;
    const prior = document.activeElement as HTMLElement | null;
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const elements = Array.from(
        document.querySelectorAll<HTMLElement>('.modal button, .modal a[href], .modal input'),
      ).filter((el) => !el.hasAttribute('disabled'));
      const first = elements[0],
        last = elements.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', trap);
    return () => {
      document.removeEventListener('keydown', trap);
      if (prior?.isConnected) prior.focus();
    };
  }, [help, modelInfo]);
  const commit = (next: Pose) => {
    setHistory((h) => [...h, pose].slice(-50));
    setFuture([]);
    setPose(next);
  };
  const beginGesture = () => {
    if (!gesture.current) gesture.current = { ...pose };
  };
  const endGesture = () => {
    if (gesture.current) {
      const before = gesture.current;
      gesture.current = null;
      if (JSON.stringify(before) !== JSON.stringify(pose)) {
        setHistory((h) => [...h, before].slice(-50));
        setFuture([]);
      }
    }
  };
  const persist = (next: PoseFile[]) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setPoses(next);
      return true;
    } catch {
      notify('本地存储不可用，请使用导出 JSON 保存姿态。');
      return false;
    }
  };
  const save = () => {
    if (!model) return;
    if (poses.length >= 25) return notify('本地姿态库已满（25 个），请导出备份或删除旧姿态。');
    if (persist([...poses, serializePose(model, pose, poseName)]))
      notify('已保存到本地姿态库');
  };
  const importFile = async (file: File | undefined) => {
    if (!file || !model) return;
    try {
      if (file.size > 131072) throw Error('姿态文件不能超过 128 KB');
      const parsed = parsePose(JSON.parse(await file.text()), model);
      commit(parsed.positions);
      setPoseName(parsed.name);
      notify('姿态已导入虚拟模型；需要时可再保存到姿态库');
    } catch (e) {
      notify(e instanceof Error ? e.message : '导入失败');
    } finally {
      if (fileInput.current) fileInput.current.value = '';
    }
  };
  const virtual = page === 'pose';
  const joints = model ? movable(model) : [];
  const joint = joints.find((j) => j.name === selected);
  const state = source === 'live' && !live.fresh ? undefined : frame?.joints[selected];
  const visible = joints.filter(
    (j) =>
      (group === '全身' || groupOf(j.name) === group) &&
      (!query || jointLabel(j.name).includes(query) || j.name.includes(query.toLowerCase())),
  );
  const displayedFrame = source === 'demo' || live.fresh ? frame : null;
  const demoPose = Object.fromEntries(
    Object.entries(frame?.joints || {})
      .filter(([, s]) => s.position.value !== null)
      .map(([id, s]) => [id, s.position.value!]),
  );
  const temps = Object.fromEntries(
    Object.entries(displayedFrame?.joints || {})
      .filter(([, s]) => s.caseTemperature.value !== null)
      .map(([id, s]) => [id, s.caseTemperature.value!]),
  );
  const displayPage = (id: Page) => {
    setPage(id);
    setDrawer(false);
  };
  return (
    <div className="app-shell phase-one" data-page={page}>
      {drawer && (
        <button className="nav-scrim" aria-label="关闭导航" onClick={() => setDrawer(false)} />
      )}
      <aside id="workbench-sidebar" className={'sidebar ' + (drawer ? 'expanded' : '')}>
        <a
          href="#"
          className="brand"
          onClick={(e) => {
            e.preventDefault();
            displayPage('overview');
          }}
          aria-label="G1 Workbench 首页"
        >
          <span className="brand-mark">
            <Box size={24} strokeWidth={1.6} />
          </span>
          <span>
            G1<span>WORKBENCH</span>
          </span>
        </a>
        <div className="workspace-label">ROBOT OPERATIONS</div>
        <nav aria-label="主导航">
          {nav.map((item) => (
            <button
              key={item.id}
              className={page === item.id ? 'active' : ''}
              onClick={() => displayPage(item.id)}
              aria-label={item.label}
              title={item.label}
              aria-current={page === item.id ? 'page' : undefined}
            >
              <item.icon size={19} />
              <span>{item.label}</span>
              {page === item.id && <i />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="local-status">
            <span />
            <div>
              <b>本地工作空间</b>
              <small>本机运行 · 独立工作台</small>
            </div>
          </div>
          <button className="help-button" onClick={() => setHelp(true)}>
            <BookOpen size={17} />
            <span>快速使用指南</span>
            <ArrowUpRight size={14} />
          </button>
          <div className="version">
            <span>G1 EDU U2</span>
            <b>V{version}</b>
          </div>
        </div>
      </aside>
      <div className="content-shell">
        <header className="topbar">
          <button
            className="mobile-menu icon-button"
            aria-label="打开导航"
            aria-expanded={drawer}
            aria-controls="workbench-sidebar"
            onClick={() => setDrawer(!drawer)}
          >
            <Layers size={20} />
          </button>
          <div className="breadcrumb">
            工作空间 <ChevronRight size={13} />
            <b>{nav.find((n) => n.id === page)!.label}</b>
          </div>
          <div className="top-right">
            <ConnectionSummary onOpen={() => displayPage('tools')} />
            <span className="avatar">LS</span>
          </div>
        </header>
        <main ref={pageSurface}>
          <div className="mode-banner">
            <span>
              <i /> {page === 'pose' ? 'VIRTUAL STUDIO' : page === 'overview' && source === 'demo' ? 'LOCAL DEMO' : 'READ ONLY'}
            </span>
            <p>
              {page === 'pose' ? '姿态保存在本地，调整只作用于虚拟模型。' : page === 'overview' && source === 'demo' ? '当前为本地演示，所有示例数值均非实测。' : page === 'navigation' ? '工作台只读预览地图、定位与路线。' : '各通道独立连接；数据来源与连接状态始终明确显示。'}
            </p>
            <button onClick={() => setHelp(true)} aria-label="查看工作台使用说明">
              <Info size={16} />
            </button>
          </div>
          {loadError ? (
            <div className="panel fatal" hidden={page === 'navigation'}>
              <h2>暂时无法加载模型</h2>
              <p>{loadError}</p>
              <button className="primary" onClick={() => location.reload()}>
                重新加载
              </button>
            </div>
          ) : !model ? (
            <div className="boot" style={page === 'navigation' ? { display: 'none' } : undefined}>
              <span className="pulse-orb" />
              <h2>正在准备你的工作空间</h2>
              <p>加载本地模型清单…</p>
            </div>
          ) : (
            <>
              <div className={virtual ? 'robot-workspace pose-workspace' : 'robot-workspace overview-workspace'} style={{ display: page === 'overview' || virtual ? 'block' : 'none' }}>
                <div key={page} className="section-lead workspace-lead page-enter">
                  <div>
                    <span className="eyebrow">{virtual ? 'POSE STUDIO' : 'ROBOT OVERVIEW'}</span>
                    <h1>{virtual ? '虚拟姿态工作室' : '机器人总览'}<span className="title-dot" /></h1>
                    <p>
                      {virtual
                        ? '自由调整关节，探索原机模型的姿态。'
                        : '观察全身姿态，查看每一个关节。'}
                    </p>
                  </div>
                  <div className="lead-actions">
                    {virtual ? (
                      <>
                        <button
                          className="icon-button"
                          disabled={!history.length}
                          aria-label="撤销姿态"
                          title="撤销"
                          onClick={() => {
                            const prev = history.at(-1)!;
                            setFuture((f) => [pose, ...f].slice(0, 50));
                            setPose(prev);
                            setHistory((h) => h.slice(0, -1));
                          }}
                        >
                          <Undo2 size={17} />
                        </button>
                        <button
                          className="icon-button"
                          disabled={!future.length}
                          aria-label="重做姿态"
                          title="重做"
                          onClick={() => {
                            setHistory((h) => [...h, pose].slice(-50));
                            setPose(future[0]);
                            setFuture((f) => f.slice(1));
                          }}
                        >
                          <Redo2 size={17} />
                        </button>
                        <button className="secondary" onClick={() => commit(zeroPose(model))}>
                          <RotateCcw size={15} />
                          归零
                        </button>
                      </>
                    ) : source === 'demo' ? (
                      <button className="secondary" onClick={() => setPaused(!paused)}>
                        {paused ? <Play size={15} /> : <Pause size={15} />}{' '}
                        {paused ? '继续演示' : '暂停演示'}
                      </button>
                    ) : (
                      <button className="primary" disabled={!live.active && !live.canStart} title={live.message} onClick={live.active ? live.stop : live.start}>
                        {live.active ? '暂停自动跟随' : live.canStart ? '恢复自动跟随' : '等待遥测配置'}
                      </button>
                    )}
                    <button className="model-pill" onClick={() => setModelInfo(true)}>
                      G1 EDU U2 <ChevronDown size={13} />
                    </button>
                  </div>
                </div>
                {!virtual && (
                  <div className="overview-summary" aria-label="机器人概况">
                    <div><span className="summary-symbol"><Box size={19} /></span><div><small>当前模型</small><b>G1 <em>{joints.length} DOF</em></b></div><span className="summary-end">官方原机</span></div>
                    <div><span className={'summary-dot ' + (source === 'demo' ? 'demo' : live.fresh ? 'online' : '')} /><div><small>总览数据</small><b>{source === 'demo' ? paused ? '演示已暂停' : '本地演示' : sourceLabel}</b></div></div>
                    <div><span className="summary-symbol"><Move3D size={19} /></span><div><small>{source === 'demo' ? '演示关节' : '有效遥测关节'}</small><b>{displayedFrame ? Object.values(displayedFrame.joints).filter(j => j.position.value !== null).length : '—'} <em>/ {joints.length}</em></b></div></div>
                  </div>
                )}
                {!virtual && (
                  <div className="live-overview-bar">
                    <div className="segmented">
                      <button
                        aria-pressed={source === 'live'}
                        className={source === 'live' ? 'selected' : ''}
                        onClick={() => setSource('live')}
                      >
                        真机状态
                      </button>
                      <button
                        aria-pressed={source === 'demo'}
                        className={source === 'demo' ? 'selected' : ''}
                        onClick={() => setSource('demo')}
                      >
                        演示数据
                      </button>
                    </div>
                    <span role="status">
                      {source === 'live' ? live.message : '本地生成的示例值 · 非实测'}
                    </span>
                    {source === 'live' && (
                      <label>
                        <input
                          type="checkbox"
                          checked={followBody}
                          disabled={!liveFrame?.bodyQuaternion}
                          onChange={(e) => setFollowBody(e.target.checked)}
                        />
                        跟随机身朝向
                      </label>
                    )}
                  </div>
                )}
                {!virtual && source === 'live' && (
                  <div className="pose-source-strip" aria-label="真机姿态来源">
                    <span>关节 <b>{live.fresh ? '29 / 29 已接收' : live.receivedAt ? '最近姿态已停止更新' : '等待有效遥测'}</b></span>
                    <span>机身朝向 <b>{!live.fresh ? '无实时数据' : !liveFrame?.bodyQuaternion ? '当前帧无有效骨盆四元数' : followBody ? '跟随骨盆 IMU' : '已关闭跟随'}</b></span>
                    {live.receivedAt && <span>最近接收 <b>{new Date(live.receivedAt).toLocaleTimeString('zh-CN', {hour12:false})}</b></span>}
                  </div>
                )}
                <div className="workspace-grid">
                  <section className="panel model-panel">
                    <div className="model-toolbar">
                      <div className="segmented">
                        {virtual ? (
                          <>
                            <button
                              className={!compare ? 'selected' : ''}
                              onClick={() => setCompare(null)}
                            >
                              姿态编辑
                            </button>
                            <button
                              className={compare ? 'selected' : ''}
                              onClick={() => setCompare(compare ? null : zeroPose(model))}
                            >
                              对比零位
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              className={metric === 'position' ? 'selected' : ''}
                              onClick={() => setMetric('position')}
                            >
                              关节位置
                            </button>
                            <button
                              className={metric === 'temperature' ? 'selected' : ''}
                              onClick={() => setMetric('temperature')}
                            >
                              温度分布
                            </button>
                          </>
                        )}
                      </div>
                      <span className="stage-quality">
                        {virtual
                          ? '虚拟模型'
                          : source === 'demo' && paused
                            ? '演示已暂停'
                            : sourceLabel}
                      </span>
                    </div>
                    <div className={'observed-scene' + (!virtual && source === 'live' && !live.fresh ? ' no-current-pose' : '')}>
                    <RobotScene
                      model={model}
                      active={page === 'overview' || virtual}
                      pose={virtual ? pose : demoPose}
                      machineMode={!virtual && source === 'live' ? liveFrame?.machineMode : undefined}
                      livePose={!virtual && source === 'live'}
                      awaitingPose={!virtual && source === 'live' && !liveFrame}
                      sourceLabel={virtual ? '仅虚拟' : source === 'demo' ? paused ? '演示已暂停' : '演示数据' : live.fresh ? sourceLabel : live.packet ? '保留末次姿态 · 已过期' : '参考模型 · 无实时姿态'}
                      bodyQuaternion={
                        !virtual && source === 'live' && followBody
                          ? liveFrame?.bodyQuaternion
                          : undefined
                      }
                      selected={selected}
                      onSelect={select}
                      virtual={virtual}
                      group={group}
                      metric={metric}
                      temperatures={temps}
                      compare={virtual ? compare : null}
                    />
                    {!virtual && source === 'live' && !!liveFrame && !live.fresh && <div className="pose-wait-label">最近有效姿态 · 当前未更新</div>}
                    </div>
                    <div className="group-tabs" aria-label="身体部位">
                      {groups.map((g) => (
                        <button
                          className={group === g ? 'active' : ''}
                          key={g}
                          aria-pressed={group === g}
                          onClick={() => {
                            setGroup(g);
                            if (g !== '全身' && groupOf(selected) !== g) {
                              const first = joints.find((j) => groupOf(j.name) === g);
                              if (first) setSelected(first.name);
                            }
                          }}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                  </section>
                  <aside className="panel inspector">
                    <div className="panel-heading">
                      <b>{virtual ? '姿态控制' : '关节详情'}</b>
                      <span className={'badge ' + (virtual ? 'amber' : 'cyan')}>
                        {virtual ? '仅虚拟' : sourceLabel}
                      </span>
                    </div>
                    <div className="joint-content" key={selected + String(virtual)}>
                    <div className="joint-title">
                      <span className="joint-glyph">
                        <Move3D size={27} />
                      </span>
                      <div>
                        <small>{groupOf(selected)}</small>
                        <h2>{jointLabel(selected)}</h2>
                      </div>
                    </div>
                    <div className="joint-id mono">{selected}</div>
                    {!virtual && <div className="inspector-tabs" aria-label="关节详情视图">
                      <button aria-pressed={detailTab === 'readings'} className={detailTab === 'readings' ? 'active' : ''} onClick={() => setDetailTab('readings')}>状态与趋势</button>
                      <button aria-pressed={detailTab === 'model'} className={detailTab === 'model' ? 'active' : ''} onClick={() => setDetailTab('model')}>模型参数</button>
                    </div>}
                    {virtual && joint ? (
                      <>
                        <div className="pose-value">
                          <input
                            type="number"
                            aria-label="所选关节角度"
                            step="0.1"
                            min={degrees(joint.lower).toFixed(2)}
                            max={degrees(joint.upper).toFixed(2)}
                            value={Number(degrees(pose[selected] ?? 0).toFixed(1))}
                            onFocus={beginGesture}
                            onChange={(e) => {
                              const v = e.currentTarget.valueAsNumber;
                              if (Number.isFinite(v)) {
                                beginGesture();
                                setPose((p) => ({
                                  ...p,
                                  [selected]: clampJoint(joint, radians(v)),
                                }));
                              }
                            }}
                            onBlur={endGesture}
                          />
                          <span>°</span>
                        </div>
                        <input
                          className="angle-slider"
                          type="range"
                          aria-label="调节所选关节角度"
                          min={joint.lower}
                          max={joint.upper}
                          step="0.001"
                          value={pose[selected] ?? 0}
                          onPointerDown={beginGesture}
                          onKeyDown={beginGesture}
                          onChange={(e) =>
                            setPose((p) => ({ ...p, [selected]: Number(e.target.value) }))
                          }
                          onPointerUp={endGesture}
                          onPointerCancel={endGesture}
                          onKeyUp={endGesture}
                          onBlur={endGesture}
                        />
                        <div className="limit-range">
                          <span>{degrees(joint.lower).toFixed(1)}°</span>
                          <span>{degrees(joint.upper).toFixed(1)}°</span>
                        </div>
                        <p className="microcopy">
                          范围来自 URDF。可视姿态未检查平衡、碰撞或真机可执行性。
                        </p>
                        <div className="inspector-divider" />
                        <div className="subheading">
                          快速姿态 <span>虚拟示例</span>
                        </div>
                        <div className="preset-grid">
                          {[
                            ['neutral', '零位'],
                            ['open', '展开双臂'],
                            ['bend', '屈膝'],
                          ].map(([id, label]) => (
                            <button
                              key={id}
                              onClick={() =>
                                commit(preset(model, id as 'neutral' | 'open' | 'bend'))
                              }
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <div className="save-pose">
                          <label htmlFor="pose-name">姿态名称</label>
                          <input
                            id="pose-name"
                            value={poseName}
                            maxLength={48}
                            onChange={(e) => setPoseName(e.target.value)}
                          />
                          <button className="primary" onClick={save}>
                            <Save size={15} /> 保存到本地姿态库
                          </button>
                        </div>
                        <div className="io-actions">
                          <button
                            onClick={() =>
                              download(serializePose(model, pose, poseName), 'G1-virtual-pose.json')
                            }
                          >
                            <Download size={14} />
                            导出
                          </button>
                          <button onClick={() => fileInput.current?.click()}>
                            <Upload size={14} />
                            导入
                          </button>
                          <input
                            hidden
                            type="file"
                            accept=".json,application/json"
                            ref={fileInput}
                            onChange={(e) => importFile(e.target.files?.[0])}
                          />
                        </div>
                      </>
                    ) : detailTab === 'model' && joint ? (
                      <div className="joint-model-details">
                        <div className="model-detail-lead"><Layers size={22} /><h3>关节模型参数</h3><p>来自当前官方 URDF</p></div>
                        <dl>
                          <dt>关节类型</dt><dd>旋转关节 · {joint.type}</dd>
                          <dt>角度范围</dt><dd>{degrees(joint.lower).toFixed(1)}° ～ {degrees(joint.upper).toFixed(1)}°</dd>
                          <dt>旋转轴</dt><dd className="mono">{joint.axis.join(' / ')}</dd>
                          <dt>父连杆</dt><dd className="mono">{joint.parent}</dd>
                          <dt>子连杆</dt><dd className="mono">{joint.child}</dd>
                        </dl>
                        <p className="microcopy">模型范围用于展示，不代表真机的实时限位、碰撞检查或运动可执行性。</p>
                        <button className="secondary" onClick={() => displayPage('pose')}><SlidersHorizontal size={15} /> 在虚拟姿态中调整</button>
                      </div>
                    ) : (
                      <>
                        <div className="primary-reading">
                          <small>角度</small>
                          <div>
                            <Value
                              value={
                                state?.position.value == null ? null : degrees(state.position.value)
                              }
                              unit="°"
                            />
                          </div>
                          <span>
                            {source === 'demo'
                              ? '示例值 · 非实测'
                              : live.fresh
                                ? '最新有效帧 · 实测关节角'
                                : '未收到新鲜遥测'}
                          </span>
                        </div>
                        {joint && <div className="joint-range" aria-label="模型角度范围">
                          <div><span>{degrees(joint.lower).toFixed(1)}°</span><small>模型角度范围</small><span>{degrees(joint.upper).toFixed(1)}°</span></div>
                          <div className="range-track">{state?.position.value != null && <i style={{ left: `${Math.max(0, Math.min(100, (state.position.value - joint.lower) / (joint.upper - joint.lower) * 100))}%` }} />}</div>
                        </div>}
                        <div className="readings-grid">
                          <div>
                            <small>外壳温度</small>
                            <Value value={state?.caseTemperature.value} unit="°C" />
                          </div>
                          <div>
                            <small>绕组温度</small>
                            <Value value={state?.windingTemperature.value} unit="°C" />
                          </div>
                          <div>
                            <small>角速度</small>
                            <Value
                              value={
                                state?.velocity.value == null ? null : degrees(state.velocity.value)
                              }
                              unit="°/s"
                            />
                          </div>
                          <div>
                            <small>角加速度</small>
                            <Value value={null} unit="°/s²" />
                          </div>
                          <div>
                            <small>力矩</small>
                            <Value value={state?.torque.value} unit="N·m" />
                          </div>
                          <div>
                            <small>错误标志</small>
                            <b className="unknown-value">未接入</b>
                          </div>
                        </div>
                        <div className="inspector-trend">
                          <div className="trend-selector" aria-label="趋势指标">
                            {([['position','角度'],['velocity','角速度'],['temperature','温度']] as const).map(([id, text]) => <button key={id} aria-pressed={trendMetric === id} className={trendMetric === id ? 'active' : ''} onClick={() => setTrendMetric(id)}>{text}</button>)}
                            <span>30 秒</span>
                          </div>
                          <Trend value={trendMetric === 'temperature' ? state?.caseTemperature.value ?? null : trendMetric === 'velocity' ? state?.velocity.value == null ? null : degrees(state.velocity.value) : state?.position.value == null ? null : degrees(state.position.value)}
                            sampleKey={frame?.sequence} resetKey={`${source}:${selected}:${trendMetric}`}
                            paused={(source === 'demo' && paused) || page !== 'overview'}
                            unit={trendMetric === 'temperature' ? '°C' : trendMetric === 'velocity' ? '°/s' : '°'}
                            label={`${jointLabel(selected)} · ${trendMetric === 'temperature' ? '外壳温度' : trendMetric === 'velocity' ? '角速度' : '角度'}`} />
                        </div>
                        <div className="detail-note">
                          <Info size={14} />
                          <span>
                            {source === 'demo'
                              ? '未提供的字段保持空缺。'
                              : `温度原始数组：[${state?.rawTemperature?.join(', ') ?? '—'}]；电机状态原始值：${state?.rawMotorState ?? '—'}。字段含义待现场核对。`}
                          </span>
                        </div>
                        <button className="text-action" onClick={() => displayPage('pose')}>
                          在虚拟姿态中调整
                          <ArrowUpRight size={15} />
                        </button>
                      </>
                    )}
                    </div>
                  </aside>
                </div>
                <div className={'lower-grid ' + (!virtual ? 'overview-lower' : '')}>
                  <section className="panel joint-panel">
                    <div className="panel-heading">
                      <b>
                        关节索引 <span className="count">{visible.length}</span>
                      </b>
                      <label className="search">
                        <Search size={14} />
                        <input
                          placeholder="查找关节"
                          aria-label="查找关节"
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                      </label>
                    </div>
                    <div className="joint-list">
                      {visible.length === 0 ? (
                        <div className="empty-search">没有匹配关节</div>
                      ) : (
                        visible.map((j) => (
                          <button
                            className={selected === j.name ? 'selected' : ''}
                            key={j.name}
                            onClick={() => setSelected(j.name)}
                          >
                            <i />
                            <span>{jointLabel(j.name)}</span>
                            <b>
                              {virtual
                                ? degrees(pose[j.name] ?? 0).toFixed(1) + '°'
                                : metric === 'temperature'
                                  ? (temps[j.name]?.toFixed(1) ?? '—') + '°C'
                                  : !displayedFrame || demoPose[j.name] === undefined
                                    ? '—'
                                    : degrees(demoPose[j.name]).toFixed(1) + '°'}
                            </b>
                            <ChevronRight size={12} />
                          </button>
                        ))
                      )}
                    </div>
                  </section>
                  {virtual ? (
                    <section className="panel library">
                      <div className="panel-heading">
                        <b>本地姿态库</b>
                        <span className="count">{poses.length} / 25</span>
                      </div>
                      {!poses.length ? (
                        <div className="empty-library">
                          <Layers size={25} />
                          <p>留住你的第一个姿态</p>
                          <small>调整关节后点击“保存到本地姿态库”</small>
                        </div>
                      ) : (
                        <div className="pose-list">
                          {poses.map((p, i) => (
                            <div key={i}>
                              <span className="pose-thumbnail">
                                <Move3D size={19} />
                              </span>
                              <button
                                onClick={() => {
                                  commit(p.positions);
                                  setPoseName(p.name);
                                  notify('已载入：' + p.name);
                                }}
                              >
                                <b>{p.name}</b>
                                <small>
                                  {new Date(p.savedAt).toLocaleDateString('zh-CN')} · 虚拟姿态
                                </small>
                              </button>
                              <button
                                title="删除此姿态"
                                aria-label={'删除姿态 ' + p.name}
                                onClick={() => {
                                  if (persist(poses.filter((_, n) => n !== i)))
                                    notify('已从本地姿态库删除');
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  ) : null}
                </div>
                <div className="workspace-foot">
                  <span>
                    <ShieldIcon />{' '}
                    {virtual
                      ? '编辑结果保存在本地姿态库'
                      : source === 'demo'
                        ? '所有遥测数值均由本地演示适配器生成'
                        : '关节角驱动模型；基座位置固定，不展示真实位移或落脚接触'}
                  </span>
                  <button onClick={() => setModelInfo(true)}>
                    模型来源与版本 <ArrowUpRight size={12} />
                  </button>
                </div>
              </div>
              {page === 'sensors' && <LiveSensors />}
              {page === 'desktop' && <LiveDesktop />}
              {page === 'tasks' && <Tasks />}
              {page === 'tools' && <Tools />}
            </>
          )}
          {page === 'navigation' && <Navigation />}
        </main>
        <footer className="app-footer">
          <span>
            G1 WORKBENCH <b>V{version}</b>
          </span>
          <span>从观察开始，让开发更清晰。</span>
          <span>LOCAL FIRST</span>
        </footer>
      </div>
      {toast && (
        <div className="toast" role="status">
          <Info size={17} />
          {toast}
          <button aria-label="关闭提示" onClick={() => setToast('')}>
            <X size={15} />
          </button>
        </div>
      )}
      {(help || modelInfo) && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setHelp(false);
            setModelInfo(false);
          }}
        >
          <section
            className="modal panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="modal-close icon-button"
              autoFocus
              aria-label="关闭说明"
              onClick={() => {
                setHelp(false);
                setModelInfo(false);
              }}
            >
              <X size={20} />
            </button>
            <span className="eyebrow">{modelInfo ? 'MODEL PROVENANCE' : 'QUICK START'}</span>
            <h2 id="modal-title">{modelInfo ? '官方原机模型' : '欢迎来到 G1 Workbench'}</h2>
            {modelInfo && model ? (
              <>
                <p>
                  本版展示不含改装件的原机模型；类型 15 是官方模型模式编号，不代表 15 个自由度。
                </p>
                <dl className="model-info">
                  <dt>模型</dt>
                  <dd>{model.id}</dd>
                  <dt>可动关节</dt>
                  <dd>{joints.length} 个 · 无灵巧手</dd>
                  <dt>来源</dt>
                  <dd>
                    <a
                      href={
                        model.source.repository +
                        '/tree/' +
                        model.source.commit +
                        '/robots/g1_description'
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      Unitree 官方 unitree_ros <ExternalLink size={13} />
                    </a>
                  </dd>
                  <dt>上游提交</dt>
                  <dd className="mono">{model.source.commit}</dd>
                  <dt>URDF SHA-256</dt>
                  <dd className="mono">{model.hash}</dd>
                </dl>
                <p className="microcopy">
                  视觉模型和限位不代表实机验收结果；实时电机编号、字段语义与控制能力仍需逐项核验。
                </p>
              </>
            ) : (
              <>
                <p>
                  这是独立的本地工作台。总览可选择只读真机状态或演示数据；真实接入需开机核对配置。
                </p>
                <ol className="help-steps">
                  <li>
                    <b>观察模型</b>
                    <span>拖动旋转，滚轮缩放。点击机器人部位或关节索引查看详情。</span>
                  </li>
                  <li>
                    <b>编辑虚拟姿态</b>
                    <span>使用滑块或角度输入调整关节，支持撤销、重做、预设与零位对比。</span>
                  </li>
                  <li>
                    <b>保存你的工作</b>
                    <span>将姿态保存到本地姿态库。使用 JSON 导入和导出可备份或转移姿态。</span>
                  </li>
                  <li>
                    <b>探索其他页面</b>
                    <span>
                      在“建图与导航”中查看点云和路线。传感器页可同时预览彩色、深度、点云及惯性传感器。PC2 桌面可手动连接，任务中心显示示例。
                    </span>
                  </li>
                </ol>
                <div className="note">
                  <Info size={16} />
                  总览和传感器页自动读取已配置的数据源。可随时暂停，虚拟姿态仅在本地编辑。
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
function ShieldIcon() {
  return <CheckCheck size={13} />;
}
