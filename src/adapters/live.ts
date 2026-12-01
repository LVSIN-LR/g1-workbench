import { useCallback, useEffect, useRef, useState } from 'react';
import type { LiveChannel, LivePacket } from '../core/live';
import { configurationMessage, getChannelStateLabel } from '../core/connection';
import { useChannelConnection, useConnectionStore } from '../features/ConnectionStatus';

export function useLiveStream(
  channel: LiveChannel,
  visible = true,
  validate?: (p: LivePacket) => void,
) {
  const { store } = useConnectionStore();
  const connection = useChannelConnection(channel);
  const [active, setActive] = useState(false);
  const [packet, setPacket] = useState<LivePacket | null>(null);
  const [received, setReceived] = useState(0);
  const [fps, setFps] = useState(0);
  const [fresh, setFresh] = useState(false);
  const verifier = useRef(validate);
  verifier.current = validate;
  const close = useRef<((message: string) => void) | null>(null);
  const start = useCallback(() => {
    const current = store.getSnapshot().channels[channel];
    if (
      active ||
      close.current ||
      current.state === 'connecting' ||
      !visible ||
      document.hidden ||
      current.configured !== true
    )
      return;
    setPacket(null);
    setReceived(0);
    setFps(0);
    setFresh(false);
    store.update(channel, 'connecting', '正在连接 PC2，等待第一帧真实数据…');
    setActive(true);
  }, [active, channel, visible, store]);
  const stopWithMessage = useCallback(
    (message: string) => {
      if (close.current) close.current(message);
      else {
        // start/stop may occur before React mounts the session effect.
        const current = store.getSnapshot().channels[channel];
        if (['connecting', 'live', 'stale'].includes(current.state))
          store.update(
            channel,
            current.configured === false ? 'unconfigured' : 'stopped',
            current.configured === false ? configurationMessage(channel, false) : message,
          );
      }
      setActive(false);
      setFresh(false);
    },
    [channel, store],
  );
  const stop = useCallback(
    () => stopWithMessage('预览已停止；点击连接可重新开始'),
    [stopWithMessage],
  );
  useEffect(() => {
    setActive(false);
    setPacket(null);
    setReceived(0);
    setFps(0);
    setFresh(false);
  }, [channel]);
  useEffect(() => {
    if (!visible || connection.configured === false) {
      stopWithMessage(!visible ? '已离开当前页面，预览已停止' : '通道配置已改变，预览已停止');
    }
  }, [visible, connection.configured, stopWithMessage]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        stopWithMessage('页面已隐藏，预览已停止');
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [stopWithMessage]);
  useEffect(() => {
    if (!active || !visible) return;
    let dead = false,
      remoteClosed = false;
    let source: EventSource | null = null,
      id = '',
      identity = '',
      count = 0;
    let windowStart = Date.now();
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    let firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
    const closeRemote = () => {
      if (!id || remoteClosed) return;
      remoteClosed = true;
      void fetch(`/api/live/session/${id}`, {
        method: 'DELETE',
        headers: { 'X-Workbench-Request': '1' },
        keepalive: true,
      }).catch(() => {});
    };
    const finish = (message: string, failed = false) => {
      if (dead) return;
      dead = true;
      clearTimeout(staleTimer);
      clearTimeout(firstFrameTimer);
      source?.close();
      closeRemote();
      const configured = store.getSnapshot().channels[channel].configured;
      store.update(
        channel,
        failed ? 'error' : configured === false ? 'unconfigured' : 'stopped',
        configured === false && !failed ? configurationMessage(channel, false) : message,
      );
      setFresh(false);
      setActive(false);
    };
    close.current = finish;
    store.update(channel, 'connecting', '正在连接 PC2，等待第一帧真实数据…');
    const request = new AbortController();
    // The gateway expires every created-but-unattached session after 8s.
    // Normal late replies still supply their id and are DELETEd below; timeout
    // cannot leave an attached SSE session because no EventSource exists yet.
    const requestDeadline = setTimeout(() => {
      request.abort();
      if (!dead) finish('建立本地预览会话超时；请检查服务后重试', true);
    }, 10000);
    void (async () => {
      const res = await fetch('/api/live/session', {
        method: 'POST',
        signal: request.signal,
        headers: { 'Content-Type': 'application/json', 'X-Workbench-Request': '1' },
        body: JSON.stringify({ channel }),
      });
      const body = await res.json();
      if (!res.ok) throw Error(body.error || '连接失败');
      if (
        typeof body.id !== 'string' ||
        typeof body.events !== 'string' ||
        !body.events.startsWith('/api/live/session/')
      )
        throw Error('工作台会话响应无效');
      id = body.id;
      // A pending POST can finish after the page is left. Close that returned session immediately.
      if (dead) {
        closeRemote();
        return;
      }
      source = new EventSource(body.events);
      firstFrameTimer = setTimeout(() => {
        if (!dead) finish('会话已建立，但 15 秒内未收到有效数据；请检查数据源后重试', true);
      }, 15000);
      source.onmessage = (e) => {
        if (dead) return;
        try {
          const p = JSON.parse(e.data) as LivePacket;
          if (p.type === 'error') {
            finish(p.message || '远端数据错误', true);
            return;
          }
          if (p.type !== 'frame') return;
          if (p.channel !== channel) throw Error('数据通道不匹配');
          verifier.current?.(p);
          const nextId =
            channel === 'telemetry'
              ? String(p.tick)
              : p.stamp && (p.stamp.sec || p.stamp.nanosec)
                ? JSON.stringify(p.stamp)
                : String(p.sequence);
          if (nextId === identity) return;
          identity = nextId;
          clearTimeout(firstFrameTimer);
          const t = Date.now();
          count++;
          if (t - windowStart >= 1000) {
            setFps((count * 1000) / (t - windowStart));
            count = 0;
            windowStart = t;
          }
          setPacket(p);
          setReceived(t);
          setFresh(true);
          store.update(channel, 'live', '正在接收真实数据');
          clearTimeout(staleTimer);
          staleTimer = setTimeout(() => {
            if (dead) return;
            setFresh(false);
            store.update(channel, 'stale', '超过 2 秒没有新数据；末帧仅供参考');
          }, 2000);
        } catch (err) {
          finish(err instanceof Error ? err.message : '数据格式错误', true);
        }
      };
      source.onerror = () => {
        if (!dead) finish('连接已中断；点击连接重试', true);
      };
    })()
      .catch((e) => {
        if (!dead) finish(e instanceof Error ? e.message : '连接失败', true);
      })
      .finally(() => clearTimeout(requestDeadline));
    return () => {
      finish('已离开当前页面，预览已停止');
      if (close.current === finish) close.current = null;
    };
  }, [active, channel, visible, store]);
  return {
    active,
    packet,
    fresh: active && visible && fresh && connection.state === 'live',
    fps,
    start,
    stop,
    receivedAt: received || null,
    age: received ? Math.max(0, Date.now() - received) : null,
    message: connection.message,
    label: getChannelStateLabel(connection.state),
    status: connection.state,
    configured: connection.configured,
    canStart: connection.configured === true,
  };
}
