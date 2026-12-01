export type Vec3 = [number, number, number];
/** LowState.mode_machine hardware revision for the verified 29-joint PR layouts. */
export type G1MachineMode = 5 | 15;
export interface Joint {
  name: string;
  type: string;
  parent: string;
  child: string;
  xyz: Vec3;
  rpy: Vec3;
  axis: Vec3;
  lower: number;
  upper: number;
}
export interface RobotModel {
  id: string;
  hash: string;
  assetHash: string;
  root: string;
  source: { repository: string; commit: string; path: string };
  links: {
    name: string;
    visuals: { xyz: Vec3; rpy: Vec3; scale: Vec3; mesh: string; color: number[] }[];
  }[];
  joints: Joint[];
}
export type Pose = Record<string, number>;
export type DataSource = 'demo' | 'live' | 'replay';
export type Quality = 'valid' | 'stale' | 'unavailable' | 'derived';
export interface Reading {
  value: number | null;
  unit: string;
  quality: Quality;
  source: DataSource;
  sampledAt: number;
  receivedAt: number;
}
export interface JointState {
  id: string;
  position: Reading;
  velocity: Reading;
  acceleration: Reading;
  caseTemperature: Reading;
  windingTemperature: Reading;
  torque: Reading;
  faultCode: string | null;
  rawTemperature?: number[];
  rawMotorState?: number;
}
export interface TelemetryFrame {
  schemaVersion: 1;
  modelId: string;
  source: DataSource;
  sequence: number;
  receivedAt: number;
  joints: Record<string, JointState>;
  machineMode?: G1MachineMode;
  /** Verified pelvis IMU body-to-world quaternion, wxyz. No translation estimate. */
  bodyQuaternion?: [number, number, number, number];
}
export interface TelemetryAdapter {
  id: string;
  subscribe(
    onFrame: (frame: TelemetryFrame) => void,
    onError: (message: string) => void,
  ): () => void;
}
export interface Capability {
  id: string;
  title: string;
  state: 'demo' | 'disconnected' | 'available';
  reason: string;
}
export interface SensorDescriptor {
  id: string;
  label: string;
  kind: 'rgb' | 'depth' | 'point-cloud' | 'thermal' | 'audio' | 'environment';
  state: 'disconnected' | 'live' | 'stale';
  frameId?: string;
  unit?: string;
}
export interface SensorAdapter {
  list(): Promise<SensorDescriptor[]>;
  open(
    id: string,
  ): Promise<{ url: string; transport: 'webrtc' | 'websocket' | 'http'; close: () => void }>;
}
export interface DesktopAdapter {
  status(): Promise<{ connected: boolean; canControl: boolean }>;
  open(mode: 'view' | 'control'): Promise<{ url: string; close: () => void }>;
}
export interface TaskEvent {
  id: string;
  taskId: string;
  actor: string;
  timestamp: number;
  action: string;
  target: string;
  outcome: 'planned' | 'running' | 'succeeded' | 'failed';
  source: DataSource;
  evidence?: string;
}
export interface TaskAdapter {
  subscribe(onEvent: (event: TaskEvent) => void): () => void;
}
// Command capability is intentionally absent from V0: a future module requires its own policy,
// robot mode checks, ownership, interlock and on-device watchdog. UI pose state is not a command.
/** Static feature catalogue only. Live connection state lives in core/connection.ts. */
export const capabilities: Capability[] = [
  { id: 'model', title: '官方三维模型', state: 'available', reason: '本地官方 URDF 与网格' },
  { id: 'pose', title: '虚拟姿态编辑', state: 'available', reason: '仅浏览器模型，支持本地保存' },
  {
    id: 'telemetry',
    title: '关节遥测',
    state: 'disconnected',
    reason: '只读遥测适配器；连接配置和实时状态由连接中心动态读取',
  },
  {
    id: 'sensors',
    title: '传感器画面',
    state: 'disconnected',
    reason: 'RGB / 深度 / 点云分别配置、连接和显示状态',
  },
  {
    id: 'desktop',
    title: 'PC2 远程桌面',
    state: 'disconnected',
    reason: 'X11 只读预览；不接收键鼠，实际状态由连接中心读取',
  },
  {
    id: 'tasks',
    title: '智能体任务事件',
    state: 'demo',
    reason: '示例时间线；未读取任何 Codex 会话',
  },
];
