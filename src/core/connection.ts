import type { LiveChannel } from './live';

export const connectionChannels: LiveChannel[] = [
  'telemetry',
  'rgb',
  'depth',
  'lidar',
  'imu',
  'environment',
  'desktop',
];
export type ConnectionState =
  'unknown' | 'unconfigured' | 'idle' | 'connecting' | 'live' | 'stale' | 'stopped' | 'error';
export type GatewayState = 'loading' | 'ready' | 'error';
export interface ChannelConnection {
  configured: boolean | null;
  requiresActivation?: boolean;
  state: ConnectionState;
  message: string;
}
export interface ConnectionSnapshot {
  gateway: GatewayState;
  channels: Record<LiveChannel, ChannelConnection>;
}
export const channelNames: Record<LiveChannel, string> = {
  telemetry: '关节遥测',
  rgb: '彩色相机',
  depth: '深度视图',
  lidar: '三维点云',
  imu: '惯性传感器',
  environment: '环境测量',
  desktop: 'PC2 桌面',
};
const labels: Record<ConnectionState, string> = {
  unknown: '状态未知',
  unconfigured: '待配置',
  idle: '未连接',
  connecting: '连接中',
  live: '实时',
  stale: '已过期',
  stopped: '已停止',
  error: '连接异常',
};
export function getChannelStateLabel(state: ConnectionState) {
  return labels[state];
}
export function configurationMessage(channel: LiveChannel, configured: boolean | null) {
  if (configured === null) return '尚未读取本地连接配置';
  if (configured) return '通道已配置，等待预览读取数据';
  return channel === 'telemetry'
    ? '请先导入或启用本机 PC2 遥测配置'
    : `${channelNames[channel]}数据源尚未配置或核对`;
}
export function readConfiguration(body: unknown): Record<LiveChannel, boolean> {
  if (!body || typeof body !== 'object') throw Error('本地连接状态格式无效');
  const b = body as { enabled?: unknown; channels?: Record<string, { configured?: unknown }> };
  if (
    typeof b.enabled !== 'boolean' ||
    !b.channels ||
    connectionChannels.some(
      (c) =>
        !(['imu', 'environment'].includes(c) && b.channels?.[c] === undefined) &&
        typeof b.channels?.[c]?.configured !== 'boolean',
    )
  )
    throw Error('本地连接状态格式无效');
  return Object.fromEntries(
    connectionChannels.map((c) => [c, b.enabled && b.channels![c]?.configured === true]),
  ) as Record<LiveChannel, boolean>;
}

/** A shared status registry, never a robot connection initiator. */
export function createConnectionStore() {
  let snapshot: ConnectionSnapshot = {
    gateway: 'loading',
    channels: Object.fromEntries(
      connectionChannels.map((c) => [
        c,
        {
          configured: null,
          state: 'unknown',
          message: configurationMessage(c, null),
        },
      ]),
    ) as Record<LiveChannel, ChannelConnection>,
  };
  const listeners = new Set<() => void>();
  const publish = (next: ConnectionSnapshot) => {
    if (next === snapshot) return;
    snapshot = next;
    listeners.forEach((fn) => fn());
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    configure(config: Record<LiveChannel, boolean>, depthRequiresActivation = true) {
      const channels = { ...snapshot.channels };
      for (const channel of connectionChannels) {
        const old = channels[channel],
          configured = config[channel];
        const requiresActivation = channel === 'depth' && depthRequiresActivation;
        if (old.configured === configured && !!old.requiresActivation === requiresActivation)
          continue;
        const state = configured ? 'idle' : 'unconfigured';
        // Existing sessions keep their observed state until their owner closes them.
        const running = ['connecting', 'live', 'stale'].includes(old.state);
        channels[channel] = {
          configured,
          requiresActivation,
          state: running ? old.state : state,
          message: running ? old.message : configurationMessage(channel, configured),
        };
      }
      if (
        snapshot.gateway !== 'ready' ||
        connectionChannels.some((c) => channels[c] !== snapshot.channels[c])
      )
        publish({ gateway: 'ready', channels });
    },
    unavailable() {
      const channels = { ...snapshot.channels };
      for (const c of connectionChannels) {
        const old = channels[c];
        if (['connecting', 'live', 'stale'].includes(old.state)) continue;
        if (
          old.state !== 'unknown' ||
          old.configured !== null ||
          old.message !== '无法读取本地服务状态；请检查工作台是否已启动'
        )
          channels[c] = {
            configured: null,
            state: 'unknown',
            message: '无法读取本地服务状态；请检查工作台是否已启动',
          };
      }
      publish({ gateway: 'error', channels });
    },
    update(channel: LiveChannel, state: ConnectionState, message: string) {
      const old = snapshot.channels[channel];
      if (state === old.state && message === old.message) return;
      publish({
        ...snapshot,
        channels: { ...snapshot.channels, [channel]: { ...old, state, message } },
      });
    },
  };
}
