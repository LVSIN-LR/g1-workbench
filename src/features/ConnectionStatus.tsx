import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ArrowUpRight, Radio } from 'lucide-react';
import {
  createConnectionStore,
  connectionChannels,
  getChannelStateLabel,
  readConfiguration,
} from '../core/connection';
import type { LiveChannel } from '../core/live';
import './connection.css';

const ConnectionContext = createContext<{
  store: ReturnType<typeof createConnectionStore>;
  refresh: () => void;
  refreshing: boolean;
} | null>(null);

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createConnectionStore);
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(true);
    const timeout = setTimeout(() => controller.abort(), 5000);
    fetch('/api/live/status', { signal: controller.signal, cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw Error('无法读取本地连接配置');
        const body = await r.json();
        const config = readConfiguration(body);
        if (request.current === controller)
          store.configure(config, body.channels.depth.requiresActivation !== false);
      })
      .catch(() => {
        if (request.current === controller) store.unavailable();
      })
      .finally(() => {
        clearTimeout(timeout);
        if (request.current === controller) {
          request.current = null;
          setRefreshing(false);
        }
      });
  }, [store]);
  useEffect(() => {
    refresh();
    const interval = setInterval(() => {
      if (!document.hidden) refresh();
    }, 15000);
    const visible = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', visible);
      const controller = request.current;
      request.current = null;
      controller?.abort();
    };
  }, [refresh]);
  return (
    <ConnectionContext.Provider value={{ store, refresh, refreshing }}>
      {children}
    </ConnectionContext.Provider>
  );
}
export function useConnectionStore() {
  const context = useContext(ConnectionContext);
  if (!context) throw Error('ConnectionProvider is required');
  return context;
}
export function useConnections() {
  const { store, refresh, refreshing } = useConnectionStore();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { ...snapshot, refresh, refreshing };
}
export function useChannelConnection(channel: LiveChannel) {
  const { store } = useConnectionStore();
  return useSyncExternalStore(store.subscribe, () => store.getSnapshot().channels[channel]);
}
export function ChannelStatus({
  channel,
  compact = false,
}: {
  channel: LiveChannel;
  compact?: boolean;
}) {
  const status = useChannelConnection(channel);
  return (
    <span
      className={`channel-status state-${status.state}${compact ? ' compact' : ''}`}
      title={status.message}
    >
      <i aria-hidden="true" />
      {getChannelStateLabel(status.state)}
    </span>
  );
}
export function ConnectionSummary({ onOpen }: { onOpen?: () => void }) {
  const { channels, gateway } = useConnections();
  const live = connectionChannels.filter((c) => channels[c].state === 'live').length;
  const connecting = connectionChannels.filter((c) => channels[c].state === 'connecting').length;
  const issue = connectionChannels.some((c) => ['error', 'stale'].includes(channels[c].state));
  const label = live
    ? `${live} 路实时数据`
    : connecting
      ? '正在连接'
      : issue
        ? '连接需检查'
        : gateway === 'error'
          ? '服务状态未知'
          : gateway === 'loading'
            ? '正在读取连接状态'
            : '真实数据未连接';
  return (
    <button
      className={`connection-summary ${live ? 'is-live' : issue ? 'has-issue' : ''}`}
      onClick={onOpen}
      title="查看各通道状态。配置完成不代表设备在线。"
      aria-label={`连接状态：${label}，查看连接与工具`}
    >
      <Radio size={15} />
      <span>{label}</span>
      <ArrowUpRight size={13} />
    </button>
  );
}
