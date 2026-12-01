import { packager } from '@electron/packager';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
  readdir,
} from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { root, sourceRoot, modelFile } from '../scripts/model-source.mjs';

if (process.platform !== 'win32') throw Error('请使用 Windows 构建 Windows x64 发布包。');
const meta = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(await readFile(join(root, 'public/model-manifest.json'), 'utf8'));
const out = join(root, 'release', 'v' + meta.version);
const temp = await mkdtemp(join(tmpdir(), 'g1-workbench-build-'));
const stage = join(temp, 'app');
async function copy(from, relative) {
  const destination = join(stage, relative);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(from, destination);
}
try {
  await mkdir(stage);
  const { name, productName, version, main, type, license } = meta;
  await writeFile(
    join(stage, 'package.json'),
    JSON.stringify({ name, productName, version, main, type, license }),
  );
  for (const file of [
    'desktop/main.mjs',
    'desktop/workbench.ico',
    'scripts/server.mjs',
    'scripts/live-gateway.mjs',
    'scripts/model-source.mjs',
    'scripts/assets.mjs',
    'scripts/navigation.mjs',
    'scripts/navigation-pcd.mjs',
    'scripts/pc2/observer.py',
    'scripts/pc2/environment_observer.py',
    'scripts/pc2/depth_lease.py',
    'public/model-manifest.json',
    'pc2.example.json',
    'LICENSE',
    'third-party/UNITREE-LICENSE.txt',
  ]) {
    await copy(join(root, file), file);
  }
  for (const file of ['index.html', 'model.json', 'model-manifest.json', 'third-party-licenses.md'])
    await copy(join(root, 'dist', file), join('dist', file));
  for (const file of await readdir(join(root, 'dist/assets'))) {
    if (!/^[\w.-]+\.(?:js|css|woff2|png|svg)$/.test(file)) throw Error('未识别的前端资源：' + file);
    await copy(join(root, 'dist/assets', file), join('dist/assets', file));
  }
  for (const [file, expected] of Object.entries({
    [modelFile]: manifest.urdfSha256,
    ...manifest.meshSha256,
  })) {
    if (file !== modelFile && !/^meshes\/[a-zA-Z0-9_.-]+\.stl$/i.test(file))
      throw Error('模型文件路径不合法');
    const data = await readFile(join(sourceRoot, file));
    if (createHash('sha256').update(data).digest('hex') !== expected)
      throw Error('模型文件校验失败：' + file);
    await copy(join(sourceRoot, file), join('model', file));
  }
  const [folder] = await packager({
    dir: stage,
    out,
    name: productName,
    executableName: productName,
    platform: 'win32',
    arch: 'x64',
    electronVersion: meta.devDependencies.electron,
    download: {
      checksums: JSON.parse(
        await readFile(join(root, 'node_modules/electron/checksums.json'), 'utf8'),
      ),
    },
    icon: join(root, 'desktop/workbench.ico'),
    prune: false,
    asar: false,
    overwrite: true,
    appVersion: version,
    win32metadata: {
      CompanyName: 'Lvsin',
      ProductName: productName,
      FileDescription: 'G1 机器人工作台',
    },
  });
  const examples = join(folder, 'examples');
  await mkdir(examples);
  for (const name of ['demo-cloud.pcd', 'demo-route.csv']) {
    await copyFile(join(root, 'examples', name), join(examples, name));
  }
  const zipName = 'G1-Workbench-' + version + '-windows-x64.zip';
  const draftZip = join(out, 'package-' + process.pid + '.zip');
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:G1_ZIP_FOLDER, $env:G1_ZIP_OUTPUT, [IO.Compression.CompressionLevel]::Optimal, $false, [Text.Encoding]::UTF8)",
    ],
    {
      stdio: 'inherit',
      windowsHide: true,
      env: { ...process.env, G1_ZIP_FOLDER: folder, G1_ZIP_OUTPUT: draftZip },
    },
  );
  await rename(draftZip, join(out, zipName));
  console.log(join(folder, productName + '.exe') + '\n' + join(out, zipName));
} finally {
  const tempParent = resolve(tmpdir()) + sep;
  if (!temp.startsWith(tempParent + 'g1-workbench-build-')) throw Error('临时目录异常');
  await rm(temp, { recursive: true, force: true });
}
