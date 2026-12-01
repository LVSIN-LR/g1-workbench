import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { root, sourceRoot, modelFile, upstream } from './model-source.mjs';
const bytes = await readFile(resolve(sourceRoot, modelFile));
const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(
  bytes.toString(),
);
const r = xml.robot;
const list = (x) => (x ? (Array.isArray(x) ? x : [x]) : []);
const vec = (x, fallback = [0, 0, 0]) => (x ? String(x).trim().split(/\s+/).map(Number) : fallback);
const origin = (x) => ({ xyz: vec(x?.xyz), rpy: vec(x?.rpy) });
const materials = Object.fromEntries(
  list(r.material).map((m) => [m.name, vec(m.color?.rgba, [0.7, 0.7, 0.7, 1])]),
);
const links = list(r.link).map((l) => ({
  name: l.name,
  visuals: list(l.visual)
    .map((v) => ({
      ...origin(v.origin),
      mesh: v.geometry?.mesh?.filename,
      scale: vec(v.geometry?.mesh?.scale, [1, 1, 1]),
      color: v.material?.color
        ? vec(v.material.color.rgba)
        : materials[v.material?.name] || [0.65, 0.65, 0.65, 1],
    }))
    .filter((v) => v.mesh),
}));
const joints = list(r.joint).map((j) => ({
  name: j.name,
  type: j.type,
  parent: j.parent.link,
  child: j.child.link,
  ...origin(j.origin),
  axis: vec(j.axis?.xyz, [1, 0, 0]),
  lower: Number(j.limit?.lower || 0),
  upper: Number(j.limit?.upper || 0),
}));
const children = new Set(joints.map((j) => j.child));
const roots = links.filter((l) => !children.has(l.name));
if (roots.length !== 1 || joints.filter((j) => j.type === 'revolute').length !== 29)
  throw Error('Unexpected model graph; review source before preparing.');
const meshes = [...new Set(links.flatMap((l) => l.visuals.map((v) => v.mesh)))];
const hashes = {};
for (const mesh of meshes) {
  if (!/^meshes\/[A-Za-z0-9_.-]+\.STL$/i.test(mesh)) throw Error('Unexpected mesh path: ' + mesh);
  hashes[mesh] = createHash('sha256')
    .update(await readFile(resolve(sourceRoot, mesh)))
    .digest('hex');
}
const hash = createHash('sha256').update(bytes).digest('hex');
const assetHash = createHash('sha256')
  .update(hash + JSON.stringify(hashes))
  .digest('hex');
const model = { id: r.name, hash, assetHash, root: roots[0].name, source: upstream, links, joints };
await mkdir(resolve(root, 'public'), { recursive: true });
await writeFile(resolve(root, 'public/model.json'), JSON.stringify(model));
await writeFile(
  resolve(root, 'public/model-manifest.json'),
  JSON.stringify(
    { id: r.name, urdfSha256: hash, assetHash, source: upstream, meshSha256: hashes },
    null,
    2,
  ),
);
console.log(
  `Prepared ${model.id}: ${joints.filter((j) => j.type === 'revolute').length} movable joints, ${meshes.length} verified meshes. Originals unchanged.`,
);
