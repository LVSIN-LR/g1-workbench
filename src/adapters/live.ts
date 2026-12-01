import { useCallback, useEffect, useRef, useState } from 'react';
import type { LiveChannel, LivePacket } from '../core/live';
import { isNewLowStateTick } from '../core/live';
import { configurationMessage, getChannelStateLabel } from '../core/connection';
import { useChannelConnection, useConnectionStore } from '../features/ConnectionStatus';

const freshMs = 2000;
export interface ImuReading {
  packet: LivePacket;
  receivedAt: number;
  freshUntil: number;
}

/** A visible view owns its read-only subscription. Explicit pause survives reconnects. */
export function useLiveStream(
  channel: LiveChannel,
  visible = true,
  validate?: (p: LivePacket) => void,
  autoStart = false,
) {
  const { store } = useConnectionStore();
  const connection = useChannelConnection(channel);
  const [intent, setIntent] = useState<'default' | 'on' | 'off'>('default');
  const [activated, setActivated] = useState(false);
  const needsActivation = connection.requiresActivation === true;
  const wanted = intent === 'on' || (intent === 'default' && autoStart && !needsActivation);
  const [windowVisible, setWindowVisible] = useState(() => !document.hidden);
  const [packet, setPacket] = useState<LivePacket | null>(null);
  const [received, setReceived] = useState(0);
  const [imus, setImus] = useState<Record<string, ImuReading>>({});
  const [fps, setFps] = useState(0);
  const verifier = useRef(validate);
  verifier.current = validate;
  const active =
    wanted &&
    visible &&
    windowVisible &&
    connection.configured === true &&
    (!needsActivation || activated);
  const start = useCallback(() => {
    setActivated(needsActivation);
    setIntent('on');
  }, [needsActivation]);
  const stop = useCallback(() => {
    setActivated(false);
    setIntent('off');
  }, []);
  useEffect(() => {
    if (!visible || !windowVisible || !needsActivation || connection.configured !== true)
      setActivated(false);
  }, [visible, windowVisible, needsActivation, connection.configured]);
  useEffect(() => {
    const changed = () => setWindowVisible(!document.hidden);
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  useEffect(() => {
    setPacket(null);
    setReceived(0);
    setImus({});
  }, [channel]);

  useEffect(() => {
    if (!active) return;
    let closed = false;
    let attempts = 0;
    let nextAttempt: ReturnType<typeof setTimeout>;
    let release: (() => void) | undefined;

    function connect() {
      if (closed || document.hidden) return;
      store.update(channel, 'connecting', '正在读取数据源，等待有效帧…');
      setFps(0);
      if (channel === 'imu') {
        setImus((previous) =>
          Object.fromEntries(
            Object.entries(previous).map(([key, value]) => [key, { ...value, freshUntil: 0 }]),
          ),
        );
      }
      let ended = false,
        deleted = false,
        id = '',
        receivedFrame = false;
      const identities = new Map<string, string>();
      let liveUntil = 0;
      let lastTelemetryTick: number | undefined;
      let frameCount = 0,
        countFrom = performance.now();
      let source: EventSource | null = null;
      let staleTimer: ReturnType<typeof setTimeout>;
      let watchdog: ReturnType<typeof setTimeout>;
      const abort = new AbortController();
      const requestDeadline = setTimeout(() => abort.abort(), 10000);
      function dropRemote() {
        if (!id || deleted) return;
        deleted = true;
        void fetch('/api/live/session/' + id, {
          method: 'DELETE',
          keepalive: true,
          headers: { 'X-Workbench-Request': '1' },
        }).catch(() => {});
      }
      release = () => {
        ended = true;
        clearTimeout(staleTimer);
        clearTimeout(watchdog);
        source?.close();
        dropRemote();
        // A pending POST may still return a session id; its reply releases that session.
      };
      function retry(reason: string) {
        if (closed || ended) return;
        release?.();
        if (needsActivation) {
          store.update(channel, 'error', reason + '；再次开启深度需手动操作');
          stop();
          return;
        }
        const seconds = Math.min(30, 2 ** Math.min(5, ++attempts));
        store.update(channel, 'error', reason + '。' + seconds + ' 秒后重连。');
        nextAttempt = setTimeout(connect, seconds * 1000);
      }
      void (async () => {
        const response = await fetch('/api/live/session', {
          method: 'POST',
          signal: abort.signal,
          headers: { 'Content-Type': 'application/json', 'X-Workbench-Request': '1' },
          body: JSON.stringify(needsActivation ? { channel, activateDevice: true } : { channel }),
        });
        const body = await response.json();
        if (!response.ok) throw Error(body.error || '建立会话失败');
        if (
          typeof body.id !== 'string' ||
          !/^[\w-]+$/.test(body.id) ||
          body.events !== '/api/live/session/' + body.id
        ) {
          throw Error('本地会话响应无效');
        }
        id = body.id;
        if (ended || closed) {
          dropRemote();
          return;
        }
        source = new EventSource(body.events);
        watchdog = setTimeout(() => retry('15 秒内未收到首帧'), 15000);
        source.onmessage = (event) => {
          if (ended || closed) return;
          try {
            const p = JSON.parse(event.data) as LivePacket;
            if (p.type === 'error') {
              retry(p.message || '数据源报错');
              return;
            }
            if (p.type === 'status' || p.type === 'hello') {
              if (p.type === 'status' && p.ended && needsActivation) {
                release?.();
                store.update(channel, 'stopped', p.message || '本次预览已结束');
                stop();
                return;
              }
              if (!receivedFrame && p.message) store.update(channel, 'connecting', p.message);
              if (channel === 'environment' && p.type === 'status') {
                clearTimeout(watchdog);
                watchdog = setTimeout(() => retry('环境测量订阅未应答'), 15000);
                if (receivedFrame && liveUntil <= Date.now() && p.message)
                  store.update(channel, 'stale', p.message);
              }
              return;
            }
            if (p.type !== 'frame') return;
            if (p.channel !== channel) throw Error('数据通道不匹配');
            verifier.current?.(p);
            if (channel === 'telemetry') {
              if (!isNewLowStateTick(lastTelemetryTick, p.tick)) return;
              lastTelemetryTick = p.tick;
            }
            const token =
              channel === 'telemetry' && Number.isFinite(p.tick)
                ? 'tick:' + p.tick
                : p.stamp && (p.stamp.sec || p.stamp.nanosec)
                  ? JSON.stringify(p.stamp)
                  : Number.isFinite(p.sequence)
                    ? 'seq:' + p.sequence
                    : '';
            if (!token) throw Error('帧缺少可识别的序号或时间戳');
            const sourceId = channel === 'imu' ? (p.imuSource ?? '') : channel;
            if (token === identities.get(sourceId)) return;
            identities.set(sourceId, token);
            const now = Date.now();
            if (!Number.isFinite(p.receivedAt)) throw Error('缺少本地接收时间');
            const sourceAge = Math.max(0, p.sourceAgeMs ?? 0);
            const age = sourceAge + Math.max(0, now - p.receivedAt);
            if (!Number.isFinite(age) || age >= freshMs) {
              if (channel !== 'imu' || liveUntil <= now)
                store.update(channel, 'stale', '收到的源数据已过期，等待新帧');
              return;
            }
            receivedFrame = true;
            frameCount++;
            const elapsed = performance.now() - countFrom;
            if (elapsed >= 1000) {
              setFps((frameCount * 1000) / elapsed);
              frameCount = 0;
              countFrom = performance.now();
            }
            attempts = 0;
            setPacket(p);
            setReceived(now);
            if (channel === 'imu')
              setImus((previous) => ({
                ...previous,
                [sourceId]: { packet: p, receivedAt: now, freshUntil: now + freshMs - age },
              }));
            store.update(channel, 'live', '正在接收真实数据');
            clearTimeout(staleTimer);
            clearTimeout(watchdog);
            liveUntil = Math.max(liveUntil, now + freshMs - age);
            staleTimer = setTimeout(
              () => {
                if (!closed && !ended) store.update(channel, 'stale', '数据已停更，显示最近有效帧');
              },
              Math.max(0, liveUntil - now),
            );
            watchdog = setTimeout(() => retry('数据持续停更'), 10000);
          } catch (e) {
            retry(e instanceof Error ? e.message : '数据格式无效');
          }
        };
        source.onerror = () => retry('数据连接中断');
      })()
        .catch((e) =>
          retry(e instanceof Error && e.name !== 'AbortError' ? e.message : '建立会话超时'),
        )
        .finally(() => clearTimeout(requestDeadline));
    }

    // Deferring by one tick also coalesces React's initial development effect replay.
    nextAttempt = setTimeout(connect, 0);
    return () => {
      closed = true;
      clearTimeout(nextAttempt);
      release?.();
      const last = store.getSnapshot().channels[channel];
      const configured = last.configured;
      if (needsActivation && ['error', 'stopped'].includes(last.state) && configured === true)
        return;
      store.update(
        channel,
        configured === true ? 'stopped' : configured === false ? 'unconfigured' : 'unknown',
        configured === true ? '预览已暂停' : configurationMessage(channel, configured),
      );
    };
  }, [active, channel, store, needsActivation, stop]);
  return {
    active,
    wanted,
    needsActivation,
    packet,
    imus,
    fresh: active && connection.state === 'live' && packet !== null,
    fps,
    start,
    stop,
    receivedAt: received || null,
    message: connection.message,
    label: getChannelStateLabel(connection.state),
    status: connection.state,
    canStart: connection.configured === true,
  };
}
