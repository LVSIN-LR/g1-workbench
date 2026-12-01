import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
// @ts-expect-error Local ESM runtime utility.
import { modelAsset } from '../scripts/assets.mjs';
test('only manifest-listed STL assets are accessible', async () => {
  const manifest = JSON.parse(
    await readFile(new URL('../public/model-manifest.json', import.meta.url), 'utf8'),
  );
  const entries = Object.entries(manifest.meshSha256);
  assert.equal(entries.length, 34);
  for (const [path, hash] of entries) {
    const bytes = await modelAsset('/model-assets/' + path);
    assert.ok(bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
  }
});
test('asset reader rejects arbitrary files, traversal, absolute paths and URI tricks', async () => {
  for (const path of [
    '/model-assets/../../package.json',
    '/model-assets/meshes/../../../README.md',
    '/model-assets/C:/Windows/win.ini',
    '/model-assets/meshes%2fhead_link.STL',
    '/model-assets/meshes\\head_link.STL',
    '/model-assets/meshes/head_link.STL?x=1',
    '/other/meshes/head_link.STL',
    '/model-assets/__proto__',
  ])
    assert.equal(await modelAsset(path), null);
});
