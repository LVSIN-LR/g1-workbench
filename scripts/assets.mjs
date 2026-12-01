import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sourceRoot, root } from './model-source.mjs';
// Only paths explicitly present in the prepared manifest can be served.
export async function modelAsset(pathname) {
  const manifest = JSON.parse(await readFile(resolve(root, 'public/model-manifest.json'), 'utf8'));
  const relative = pathname.startsWith('/model-assets/')
    ? pathname.slice('/model-assets/'.length)
    : '';
  if (!Object.hasOwn(manifest.meshSha256, relative)) return null;
  return readFile(resolve(sourceRoot, relative));
}
