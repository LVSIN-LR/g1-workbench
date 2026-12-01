import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error Local ESM runtime utility.
import { modelAsset } from './scripts/assets.mjs';
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'official-model-readonly',
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (!req.url?.startsWith('/model-assets/')) return next();
          try {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              res.statusCode = 405;
              return res.end();
            }
            const data = await modelAsset(new URL(req.url, 'http://localhost').pathname);
            if (!data) {
              res.statusCode = 404;
              return res.end();
            }
            res.setHeader('Content-Type', 'application/octet-stream');
            res.end(req.method === 'HEAD' ? undefined : data);
          } catch {
            res.statusCode = 500;
            res.end('Model unavailable');
          }
        });
      },
    },
  ],
  build: { chunkSizeWarningLimit: 1100, license: { fileName: 'third-party-licenses.md' } },
  server: { host: '127.0.0.1', port: 8781, strictPort: true },
});
