import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './model-source.mjs';
import { modelAsset } from './assets.mjs';
import { createLiveGateway } from './live-gateway.mjs';
import { createNavigationGateway } from './navigation.mjs';
const dist = resolve(root, 'dist');
const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
export async function startWorkbenchServer({ port = 8780, desktopToken } = {}) {
  await stat(resolve(dist, 'index.html')).catch(() => {
    throw Error('请先运行 npm run build');
  });
  const live = createLiveGateway();
  const navigation = createNavigationGateway();
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'",
    );
    const localPort = server.address()?.port;
    if (
      (desktopToken && req.headers['x-g1-desktop'] !== desktopToken) ||
      ![`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(req.headers.host || '')
    ) {
      res.writeHead(403);
      return res.end('Invalid host');
    }
    if (!req.url.startsWith('/api/live/') && !['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405);
      return res.end('Read only');
    }
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      if (await live.handle(req, res, pathname)) return;
      if (await navigation.handle(req, res, pathname)) return;
      if (pathname === '/health') {
        res.setHeader('Content-Type', 'application/json');
        return res.end(
          JSON.stringify({
            product: 'g1-workbench',
            version,
            mode: 'local-workbench',
            robotConnected: live.telemetryFresh(),
            pid: process.pid,
            instanceId: process.env.G1_WORKBENCH_INSTANCE || 'foreground',
          }),
        );
      }
      if (pathname.startsWith('/model-assets/')) {
        const data = await modelAsset(pathname);
        if (!data) {
          res.writeHead(404);
          return res.end();
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.end(req.method === 'HEAD' ? undefined : data);
      }
      const file = resolve(dist, pathname === '/' ? 'index.html' : '.' + pathname);
      if (!file.startsWith(dist + sep)) {
        res.writeHead(403);
        return res.end();
      }
      const data = await readFile(file);
      res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
      res.setHeader(
        'Cache-Control',
        pathname.includes('/assets/') ? 'public, max-age=86400' : 'no-cache',
      );
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise((ready, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', ready);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close() {
      live.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.G1_WORKBENCH_PORT || 8780);
  try {
    const instance = await startWorkbenchServer({ port });
    console.log(`G1 Workbench · ${instance.origin}`);
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => instance.close());
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用` : error.message);
    process.exitCode = 1;
  }
}
