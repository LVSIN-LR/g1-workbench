import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { get } from 'node:http';
import { fileURLToPath } from 'node:url';
test('local product server serves expected assets and blocks writes, arbitrary files and other hosts', async () => {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../scripts/server.mjs', import.meta.url))],
    {
      env: {
        ...process.env,
        G1_WORKBENCH_PORT: String(port),
        G1_WORKBENCH_INSTANCE: 'test-instance',
        G1_WORKBENCH_DISABLE_REMOTE: '1',
      },
      stdio: 'pipe',
      windowsHide: true,
    },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Test server readiness timeout')), 5000);
      child.stdout.on('data', (d) => {
        if (d.toString().includes('G1 Workbench')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code) reject(Error('Server exited ' + code));
      });
    });
    const base = `http://127.0.0.1:${port}`;
    const health = await (await fetch(base + '/health')).json();
    assert.equal(health.product, 'g1-workbench');
    assert.equal(health.robotConnected, false);
    assert.equal(health.instanceId, 'test-instance');
    assert.equal(health.pid, child.pid);
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') || '', /connect-src 'self'/);
    assert.equal((await fetch(base + '/health', { method: 'POST' })).status, 405);
    assert.equal((await fetch(base + '/api/live/session', { method: 'POST' })).status, 403);
    assert.equal((await (await fetch(base + '/api/live/status')).json()).enabled, false);
    for (const channel of ['telemetry', 'rgb', 'depth', 'lidar', 'desktop']) {
      const offline = await fetch(base + '/api/live/session', {
        method: 'POST',
        headers: { 'X-Workbench-Request': '1' },
        body: JSON.stringify({ channel }),
      });
      assert.equal(offline.status, 409);
    }
    // Fetch normalizes the Host header; use the HTTP client to exercise the actual host guard.
    const badHost = await new Promise<number | undefined>((resolve, reject) => {
      get(base + '/health', { headers: { host: 'attacker.invalid' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(badHost, 403);
    for (const path of [
      '/package.json',
      '/scripts/server.mjs',
      '/model-assets/README.md',
      '/model-assets/meshes/../../../package.json',
      '/model-assets/%2e%2e%2fpackage.json',
      '/model-assets/meshes%5c..%5c..%5cpackage.json',
    ])
      assert.ok((await fetch(base + path)).status >= 400, path);
    const mesh = await fetch(base + '/model-assets/meshes/head_link.STL');
    assert.equal(mesh.status, 200);
    assert.ok((await mesh.arrayBuffer()).byteLength > 1000);
  } finally {
    child.kill();
  }
});
