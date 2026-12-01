import { spawn, execFile } from 'node:child_process';
import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { root } from './model-source.mjs';
const port = Number(process.env.G1_WORKBENCH_PORT || 8780);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid local port');
const url = `http://127.0.0.1:${port}`;
const runtime = resolve(root, 'runtime');
const pidFile = resolve(runtime, `server-${port}.json`);
async function health() {
  try {
    const res = await fetch(url + '/health', { signal: AbortSignal.timeout(700) });
    return await res.json();
  } catch {
    return null;
  }
}
function openBrowser() {
  if (process.argv.includes('--open') && process.platform === 'win32')
    execFile(
      'powershell.exe',
      ['-NoProfile', '-Command', `Start-Process '${url}/'`],
      { windowsHide: true },
      () => {},
    );
}
if (process.argv[2] === 'start') {
  const existing = await health();
  if (existing) {
    if (existing.product !== 'g1-workbench')
      throw Error('端口已被其他产品占用，未更改任何现有进程。');
    console.log('工作台已运行：' + url);
    openBrowser();
  } else {
    await mkdir(runtime, { recursive: true });
    const instanceId = randomUUID();
    const log = openSync(resolve(runtime, 'server.log'), 'a');
    const child = spawn(process.execPath, [resolve(root, 'scripts/server.mjs')], {
      cwd: root,
      env: { ...process.env, G1_WORKBENCH_INSTANCE: instanceId },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log, log],
    });
    closeSync(log);
    child.unref();
    let ready = null;
    for (let i = 0; i < 30; i++) {
      ready = await health();
      if (ready?.instanceId === instanceId) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    if (ready?.instanceId !== instanceId)
      throw Error('启动失败，查看 runtime/server.log；未停止任何其他进程。');
    await writeFile(pidFile, JSON.stringify({ pid: ready.pid, instanceId, port, root }, null, 2));
    console.log(
      'G1 Workbench 已启动：' + url + '\n后台进程仅服务本地工作台；用“停止工作台.cmd”结束。',
    );
    openBrowser();
  }
} else if (process.argv[2] === 'stop') {
  let record;
  try {
    record = JSON.parse(await readFile(pidFile, 'utf8'));
  } catch {
    throw Error('没有本目录的启动记录；未终止任何进程。');
  }
  const current = await health();
  if (!current) {
    console.log('该工作台未响应，未终止任何进程。');
  } else if (
    record.root !== root ||
    current.product !== 'g1-workbench' ||
    current.pid !== record.pid ||
    current.instanceId !== record.instanceId
  ) {
    throw Error('当前端口与本目录的启动记录不一致，拒绝停止。');
  } else {
    process.kill(record.pid);
    await unlink(pidFile);
    console.log('本目录 G1 Workbench 已停止，其他产品未受影响。');
  }
} else throw Error('Use start or stop');
