import { app, BrowserWindow, dialog, Menu, protocol, session, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { upstream } from '../scripts/model-source.mjs';

const appUrl = 'g1app://workbench/';
const externalLinks = new Set([
  'http://127.0.0.1:8765/',
  'http://127.0.0.1:18768/',
  upstream.repository + '/tree/' + upstream.commit + '/robots/g1_description',
]);
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'g1app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let window;
let gateway;
app.setName('G1 工作台');
app.setAppUserModelId('org.g1.workbench');
const settingsDir = app.getPath('userData');
const mappingSettings = join(settingsDir, 'mapping.json');
process.env.G1_WORKBENCH_HOME = settingsDir;

async function saveSettings(path, text) {
  await mkdir(settingsDir, { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, text, { flag: 'wx' });
  await rename(temporary, path);
}

async function importPC2() {
  const result = await dialog.showOpenDialog(window, {
    title: '导入 PC2 连接配置',
    properties: ['openFile'],
    filters: [{ name: 'PC2 配置', extensions: ['json'] }],
  });
  if (result.canceled) return;
  const raw = await readFile(result.filePaths[0], 'utf8');
  const config = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (
    typeof config?.enabled !== 'boolean' ||
    !config.channels ||
    typeof config.channels !== 'object'
  )
    throw Error('文件缺少 PC2 配置的 enabled 或 channels 字段。');
  await saveSettings(join(settingsDir, 'pc2.local.json'), JSON.stringify(config, null, 2));
  await dialog.showMessageBox(window, { message: '已保存 PC2 配置。请在对应页面手动连接预览。' });
}

async function selectRecords() {
  const result = await dialog.showOpenDialog(window, {
    title: '选择实时建图记录目录',
    properties: ['openDirectory'],
  });
  if (result.canceled) return;
  const records = result.filePaths[0];
  await saveSettings(mappingSettings, JSON.stringify({ records }, null, 2));
  process.env.G1_MAPPING_RECORDS = records;
  delete process.env.G1_MAPPING_PCD;
  await dialog.showMessageBox(window, {
    message: '已选择建图记录目录。请在建图页打开或刷新预览。',
  });
}

function menuAction(action) {
  return () => action().catch((error) => dialog.showErrorBox('G1 工作台', error.message));
}

async function start() {
  await mkdir(settingsDir, { recursive: true });
  if (!process.env.G1_MAPPING_RECORDS && !process.env.G1_MAPPING_PCD) {
    try {
      const { records } = JSON.parse(await readFile(mappingSettings, 'utf8'));
      if (typeof records === 'string') process.env.G1_MAPPING_RECORDS = records;
    } catch (error) {
      if (error.code !== 'ENOENT') dialog.showErrorBox('建图目录配置读取失败', error.message);
    }
  }
  const { startWorkbenchServer } = await import('../scripts/server.mjs');
  const desktopToken = randomUUID();
  gateway = await startWorkbenchServer({ port: 0, desktopToken });

  // The renderer has a stable origin for its pose library. The private HTTP
  // service binds an available loopback port and lives in this process.
  protocol.handle('g1app', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'workbench' || url.username || url.password)
      return new Response(null, { status: 403 });
    const headers = { 'x-g1-desktop': desktopToken };
    for (const name of ['content-type', 'x-workbench-request', 'if-none-match']) {
      if (request.headers.has(name)) headers[name] = request.headers.get(name);
    }
    const upstreamResponse = await fetch(gateway.origin + url.pathname + url.search, {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
      signal: request.signal,
      redirect: 'error',
    });
    const responseHeaders = new Headers(upstreamResponse.headers);
    for (const name of ['connection', 'keep-alive', 'transfer-encoding'])
      responseHeaders.delete(name);
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: responseHeaders,
    });
  });
  const localSession = session.defaultSession;
  localSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  localSession.setPermissionCheckHandler(() => false);
  window = new BrowserWindow({
    title: 'G1 工作台',
    width: 1440,
    height: 940,
    minWidth: 800,
    minHeight: 560,
    backgroundColor: '#0c1018',
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (externalLinks.has(url)) shell.openExternal(url).catch(console.error);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url.split('#')[0] !== appUrl) event.preventDefault();
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => {
    window = undefined;
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: '工作台',
        submenu: [
          { label: '选择建图记录目录…', click: menuAction(selectRecords) },
          { label: '导入 PC2 配置…', click: menuAction(importPC2) },
          {
            label: '打开应用数据目录',
            click: menuAction(async () => {
              const error = await shell.openPath(settingsDir);
              if (error) throw Error(error);
            }),
          },
          { type: 'separator' },
          { label: '退出', role: 'quit' },
        ],
      },
      {
        label: '视图',
        submenu: [
          { label: '实际大小', role: 'resetZoom' },
          { label: '放大', role: 'zoomIn' },
          { label: '缩小', role: 'zoomOut' },
          { type: 'separator' },
          { label: '全屏', role: 'togglefullscreen' },
        ],
      },
    ]),
  );
  await window.loadURL(appUrl);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => gateway?.close());
  app
    .whenReady()
    .then(start)
    .catch((error) => {
      dialog.showErrorBox('G1 工作台启动失败', error.message);
      app.quit();
    });
}
