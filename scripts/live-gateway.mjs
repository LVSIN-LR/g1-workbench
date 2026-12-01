import { readFile, mkdir, appendFile, writeFile } from 'node:fs/promises';
import { resolve, isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { root } from './model-source.mjs';

const channels = ['telemetry', 'rgb', 'depth', 'lidar', 'desktop'];
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
export function validateConfig(c, channel) {
  if (!channels.includes(channel)) throw Error('未知通道');
  if (!c.enabled) throw Error('尚未启用 PC2 接入；机器人开机后先核对连接配置');
  if (!c.channels?.[channel]?.verified) throw Error('此通道尚未完成开机核对，未发起远程连接');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,127}$/.test(c.host) || !/^[a-z_][a-z0-9_-]{0,31}$/.test(c.user))
    throw Error('Invalid SSH target');
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535 || !isAbsolute(c.identityFile))
    throw Error('Invalid SSH configuration');
  const unixPath = (s) =>
    typeof s === 'string' && /^\/[a-zA-Z0-9_./-]+$/.test(s) && !s.split('/').includes('..');
  if (!unixPath(c.python) || !Array.isArray(c.rosSetups) || c.rosSetups.some((s) => !unixPath(s)))
    throw Error('Invalid runtime path');
  for (const [k, v] of Object.entries(c.rosEnv || {})) {
    if (
      !['ROS_DOMAIN_ID', 'RMW_IMPLEMENTATION', 'CYCLONEDDS_URI'].includes(k) ||
      typeof v !== 'string' ||
      v.length > 256 ||
      /[\r\n\0]/.test(v)
    )
      throw Error('Invalid ROS environment');
  }
  const cfg = c.channels[channel];
  if (channel !== 'desktop' && !/^\/[a-zA-Z0-9_/]+$/.test(cfg.topic))
    throw Error('请先配置实际存在的话题');
  if (channel === 'desktop' && (!/^:\d+(\.\d+)?$/.test(cfg.display) || !unixPath(cfg.xauthority)))
    throw Error('请先核对 X11 会话与认证文件');
  if (channel === 'desktop' && !['ffmpeg', 'gstreamer'].includes(cfg.captureBackend || 'ffmpeg'))
    throw Error('不支持的桌面采集方式');
  if (
    channel === 'depth' &&
    (!(cfg.metersPerUnit > 0) ||
      !Number.isFinite(cfg.metersPerUnit) ||
      !(cfg.maxMeters > 0) ||
      !Number.isFinite(cfg.maxMeters))
  )
    throw Error('请先核对深度单位及显示范围');
  return cfg;
}
export function sshInvocation(c, channel) {
  validateConfig(c, channel);
  const setup =
    channel === 'desktop' ? [] : c.rosSetups.map((p) => '. ' + quote(p) + ' >/dev/null');
  const env =
    channel === 'desktop'
      ? []
      : Object.entries(c.rosEnv || {}).map(([k, v]) => `export ${k}=${quote(v)}`);
  const command = [...setup, ...env, 'exec ' + quote(c.python) + ' -u -'].join(' && ');
  return [
    '-T',
    '-i',
    c.identityFile,
    '-p',
    String(c.port),
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ConnectTimeout=6',
    '-o',
    'ConnectionAttempts=1',
    '-o',
    'ServerAliveInterval=3',
    '-o',
    'ServerAliveCountMax=2',
    `${c.user}@${c.host}`,
    'bash -lc ' + quote(command),
  ];
}
async function configuration() {
  // Integration tests must never use an operator's real PC2 configuration.
  if (process.env.G1_WORKBENCH_DISABLE_REMOTE === '1') return { enabled: false };
  try {
    return JSON.parse(
      await readFile(resolve(process.env.G1_WORKBENCH_HOME || root, 'pc2.local.json'), 'utf8'),
    );
  } catch {
    throw Error('机器人尚未接入：请先开机，再完成连接配置');
  }
}
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
export function createLiveGateway({
  launch = spawn,
  readConfig = configuration,
  auditRoot = resolve(process.env.G1_WORKBENCH_HOME || root, 'runtime/live'),
} = {}) {
  const sessions = new Map();
  const pendingChannels = new Set();
  let closing = false;
  async function audit(id, data) {
    await mkdir(auditRoot, { recursive: true });
    await appendFile(
      resolve(auditRoot, id + '.jsonl'),
      JSON.stringify({ time: new Date().toISOString(), ...data }) + '\n',
    );
  }
  function stop(s, reason) {
    if (s.closed) return;
    s.closed = true;
    clearTimeout(s.timer);
    clearTimeout(s.attachTimer);
    s.response?.end();
    s.child.kill();
    sessions.delete(s.id);
    audit(s.id, {
      event: 'stop',
      reason,
      receivedFrames: s.frames,
      coalescedFrames: s.dropped,
      rawFramesSaved: false,
      remoteExitVerified: false,
      remoteMaxSeconds: 600,
    }).catch(console.error);
  }
  function send(s, packet) {
    const data = `data: ${JSON.stringify({ ...packet, receivedAt: Date.now() })}\n\n`;
    if (!s.response || s.blocked) {
      if (s.pending) s.dropped++;
      s.pending = data;
      return;
    }
    s.blocked = !s.response.write(data);
  }
  async function handle(req, res, pathname) {
    if (!pathname.startsWith('/api/live/')) return false;
    const origin = 'http://' + req.headers.host;
    if (
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    ) {
      json(res, 403, { error: 'Origin rejected' });
      return true;
    }
    if (pathname === '/api/live/status' && req.method === 'GET') {
      let c;
      try {
        c = await readConfig();
      } catch {}
      json(res, 200, {
        enabled: !!c?.enabled,
        channels: Object.fromEntries(
          channels.map((id) => [id, { configured: !!(c?.enabled && c.channels?.[id]?.verified) }]),
        ),
        sessions: sessions.size,
        canControl: false,
      });
      return true;
    }
    if (req.method !== 'GET' && req.headers['x-workbench-request'] !== '1') {
      json(res, 403, { error: 'Missing local request header' });
      return true;
    }
    if (pathname === '/api/live/session' && req.method === 'POST') {
      let reserved;
      try {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 2048) throw Error('Request too large');
        }
        const { channel } = JSON.parse(body);
        const c = await readConfig(),
          cfg = validateConfig(c, channel);
        if (
          sessions.size + pendingChannels.size >= 4 ||
          pendingChannels.has(channel) ||
          [...sessions.values()].some((s) => s.channel === channel)
        )
          throw Error('此通道已有会话，或已达到 4 路上限；请先关闭旧会话');
        pendingChannels.add(channel);
        reserved = channel;
        const source = await readFile(resolve(root, 'scripts/pc2/observer.py'), 'utf8');
        const remoteConfig = { ...cfg, channel, maxSeconds: 600 };
        const program = `CONFIG = ${JSON.stringify(JSON.stringify(remoteConfig))}\n` + source;
        const id = randomUUID();
        await audit(id, {
          event: 'start_requested',
          channel,
          target: `${c.user}@${c.host}:${c.port}`,
          scriptSHA256: createHash('sha256').update(source).digest('hex'),
          configSHA256: createHash('sha256').update(JSON.stringify(c)).digest('hex'),
          programSHA256: createHash('sha256').update(program).digest('hex'),
          maxSeconds: 600,
          motorCommands: 0,
          coverage: 'session events and counters; no raw frames',
        });
        await writeFile(resolve(auditRoot, id + '.program.py'), program, { flag: 'wx' });
        await writeFile(
          resolve(auditRoot, id + '.runtime.json'),
          JSON.stringify(
            {
              target: { host: c.host, user: c.user, port: c.port },
              python: c.python,
              rosSetups: c.rosSetups,
              rosEnv: c.rosEnv,
              channel,
              authentication: 'existing dedicated SSH key; no credential contents recorded',
            },
            null,
            2,
          ),
          { flag: 'wx' },
        );
        if (closing || res.destroyed) throw Error('预览请求已经结束');
        const child = launch('ssh', sshInvocation(c, channel), {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        const s = {
          id,
          channel,
          child,
          frames: 0,
          dropped: 0,
          pending: null,
          blocked: false,
          response: null,
          closed: false,
        };
        sessions.set(id, s);
        s.timer = setTimeout(() => stop(s, '600s session budget'), 610000);
        s.attachTimer = setTimeout(() => stop(s, 'browser did not attach'), 8000);
        let buffer = '',
          stderr = '';
        child.stderr.on('data', (d) => {
          stderr = (stderr + d.toString()).slice(-3000);
        });
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (d) => {
          buffer += d;
          if (buffer.length > 2000000) return stop(s, 'output bound exceeded');
          let end;
          while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            try {
              const p = JSON.parse(line);
              if (p.channel !== channel || !['frame', 'status', 'error', 'hello'].includes(p.type))
                throw Error('Bad protocol');
              if (p.type === 'frame') {
                s.frames++;
                if (
                  channel === 'telemetry' &&
                  p.modeMachine === 15 &&
                  p.modePr === 0 &&
                  Array.isArray(p.motors) &&
                  p.motors.length === 29 &&
                  p.motors.every((m) => Number.isFinite(m.q)) &&
                  p.tick !== s.lastTick
                ) {
                  s.lastFrameAt = Date.now();
                  s.lastTick = p.tick;
                }
              } else audit(id, { event: 'remote', packet: p }).catch(console.error);
              send(s, p);
            } catch {
              stop(s, 'invalid bridge protocol');
            }
          }
        });
        child.stdin.on('error', () => {});
        child.on('error', (e) => {
          send(s, { type: 'error', message: e.message });
          setTimeout(() => stop(s, 'ssh launch failed'), 300);
        });
        child.on('close', (code, signal) => {
          audit(id, { event: 'ssh_exit', code, signal, stderr }).catch(console.error);
          if (!s.closed) {
            send(s, {
              type: 'error',
              message: code ? 'PC2 连接失败；检查电源、网络或运行依赖。' : '本次预览已结束。',
            });
            setTimeout(() => stop(s, 'ssh exited'), 500);
          }
        });
        child.stdin.end(program);
        json(res, 201, { id, events: `/api/live/session/${id}`, maxSeconds: 600 });
      } catch (e) {
        json(res, 409, { error: e.message });
      } finally {
        if (reserved) pendingChannels.delete(reserved);
      }
      return true;
    }
    const match = pathname.match(/^\/api\/live\/session\/([a-f0-9-]{36})$/);
    if (match) {
      const s = sessions.get(match[1]);
      if (!s) {
        json(res, 404, { error: '会话已结束' });
        return true;
      }
      if (req.method === 'DELETE') {
        stop(s, 'browser closed session');
        json(res, 200, { closed: true });
        return true;
      }
      if (req.method === 'GET' && !s.response) {
        s.response = res;
        clearTimeout(s.attachTimer);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(': connected\n\n');
        if (s.pending) {
          s.blocked = !res.write(s.pending);
          s.pending = null;
        }
        res.on('drain', () => {
          s.blocked = false;
          if (s.pending) {
            const p = s.pending;
            s.pending = null;
            s.blocked = !res.write(p);
          }
        });
        res.on('close', () => stop(s, 'event stream closed'));
        return true;
      }
    }
    json(res, 405, { error: 'Unsupported operation' });
    return true;
  }
  return {
    handle,
    telemetryFresh() {
      return [...sessions.values()].some(
        (s) => s.channel === 'telemetry' && Date.now() - (s.lastFrameAt || 0) < 2000,
      );
    },
    close() {
      closing = true;
      for (const s of sessions.values()) stop(s, 'gateway stopped');
    },
  };
}
