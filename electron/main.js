'use strict';
// Electron 桌面壳（一体化）：双击图标后自动完成——
//   1. 准备内置上游 muse2api（首次复制到 userData、建 Python venv、装依赖）
//   2. 自动生成 MUSE2API_KEY 并回填平台设置（用户不用手填）
//   3. 启动上游（:18610）+ 平台服务（:8787，内置 FFmpeg）→ 窗口打开创作台
// 生成引擎仍是 muse2api 的无头 Chrome，不做 Muse4AI 式内嵌会话自动化。
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const PORT = 8787;
const UPSTREAM_PORT = 18610;
const BASE = 'http://127.0.0.1:' + PORT;
let serverProc = null;
let upstreamProc = null;
let mainWindow = null;
let upstreamMsg = '';

const isDev = !app.isPackaged;
function dataDir() { const d = path.join(app.getPath('userData'), 'data'); fs.mkdirSync(d, { recursive: true }); return d; }
function binDir() {
  if (!isDev) return path.join(process.resourcesPath, 'bin');
  return path.join(__dirname, '..', 'bin', process.platform + '-' + process.arch);
}
function upstreamTemplateDir() {
  if (!isDev) return path.join(process.resourcesPath, 'upstream');
  return path.join(__dirname, '..', 'upstream', 'muse2api');
}
function upstreamRuntimeDir() {
  const d = path.join(app.getPath('userData'), 'upstream-muse2api');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function setStatus(msg) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.executeJavaScript(
      'var e=document.getElementById("st"); if(e) e.textContent=' + JSON.stringify(msg) + ';').catch(() => {});
  }
}
function logLine(file, text) { try { fs.appendFileSync(file, text + '\n'); } catch {} }

function upstreamStatusFile() { return path.join(app.getPath('userData'), 'upstream-status.json'); }
function setUpstreamStatus(stage, message) {
  try { fs.writeFileSync(upstreamStatusFile(), JSON.stringify({ stage, message, at: Date.now() })); } catch {}
}
let cachedProxyEnv;
function detectProxyEnv() {
  if (cachedProxyEnv !== undefined) return cachedProxyEnv;
  cachedProxyEnv = {};
  if (process.platform === 'win32') {
    try {
      const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
      const q = (name) => spawnSync('reg', ['query', key, '/v', name], { encoding: 'utf8', timeout: 8000 });
      const en = String((q('ProxyEnable') || {}).stdout || '');
      const sv = String((q('ProxyServer') || {}).stdout || '');
      const mSv = sv.match(/ProxyServer\s+REG_SZ\s+(\S+)/);
      if (/0x1\b/.test(en) && mSv) {
        let server = mSv[1];
        const semi = server.match(/https?=([^;]+)/i);
        if (semi) server = semi[1];
        if (!/^https?:\/\//i.test(server)) server = 'http://' + server;
        cachedProxyEnv = { HTTP_PROXY: server, HTTPS_PROXY: server, http_proxy: server, https_proxy: server };
      }
    } catch {}
  }
  return cachedProxyEnv;
}

function findPython() {
  const candidates = process.platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [cmd, pre] of candidates) {
    try {
      const r = spawnSync(cmd, [...pre, '-c', 'import sys; print(sys.version_info[0]*100+sys.version_info[1])'], { encoding: 'utf8', timeout: 15000 });
      const v = parseInt(String(r.stdout || '').trim(), 10);
      if (r.status === 0 && v >= 310) return { cmd, pre, version: v };
    } catch {}
  }
  return null;
}

function ensureUpstreamFiles() {
  const runtime = upstreamRuntimeDir();
  const marker = path.join(runtime, 'app.py');
  if (!fs.existsSync(marker)) {
    const tpl = upstreamTemplateDir();
    if (!fs.existsSync(path.join(tpl, 'app.py'))) return { ok: false, msg: '安装包里缺少上游引擎文件' };
    fs.cpSync(tpl, runtime, {
      recursive: true,
      filter: (src) => !/(\.venv|__pycache__|\.git)([\\/]|$)/.test(src) && !src.endsWith(path.join('data')),
    });
  }
  // .env：生成或读取 MUSE2API_KEY
  const envPath = path.join(runtime, '.env');
  let key = null;
  if (fs.existsSync(envPath)) {
    const m = fs.readFileSync(envPath, 'utf8').match(/^MUSE2API_KEY\s*=\s*(\S+)/m);
    if (m) key = m[1];
  }
  if (!key) {
    key = 'm2a_studio_' + crypto.randomBytes(12).toString('hex');
    let content = '';
    const example = path.join(runtime, '.env.example');
    if (fs.existsSync(example)) content = fs.readFileSync(example, 'utf8');
    const setVar = (text, name, value) => {
      const re = new RegExp('^' + name + '\\s*=.*$', 'm');
      return re.test(text) ? text.replace(re, name + '=' + value) : text + '\n' + name + '=' + value;
    };
    content = setVar(content, 'MUSE2API_KEY', key);
    content = setVar(content, 'MUSE2API_HOST', '127.0.0.1');
    content = setVar(content, 'MUSE2API_PORT', String(UPSTREAM_PORT));
    fs.writeFileSync(envPath, content);
  }
  return { ok: true, key };
}

function runAndLog(cmd, args, opts, logFile) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (d) => logLine(logFile, String(d).trim()));
    p.stderr.on('data', (d) => logLine(logFile, String(d).trim()));
    p.on('error', () => resolve(-1));
    p.on('exit', (code) => resolve(code));
  });
}

async function startUpstreamInBackground(py, key) {
  const runtime = upstreamRuntimeDir();
  const logFile = path.join(app.getPath('userData'), 'upstream-setup.log');
  const childEnv = { ...process.env, ...detectProxyEnv() };
  const venvDir = path.join(runtime, '.venv');
  const venvPy = process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');
  if (!fs.existsSync(venvPy)) {
    setUpstreamStatus('venv', '正在创建 Python 虚拟环境…');
    const code = await runAndLog(py.cmd, [...py.pre, '-m', 'venv', venvDir], { cwd: runtime, env: childEnv }, logFile);
    if (code !== 0) { logLine(logFile, 'venv creation failed: ' + code); setUpstreamStatus('failed', '创建 Python 虚拟环境失败，点「刷新日志」看引擎日志定位。'); return; }
  }
  const depsMarker = path.join(runtime, '.deps_done');
  if (!fs.existsSync(depsMarker)) {
    setUpstreamStatus('pip', '正在安装引擎依赖（已带上你的系统代理）…');
    let code = await runAndLog(venvPy, ['-m', 'pip', 'install', '--timeout', '60', '-r', 'requirements.txt'], { cwd: runtime, env: childEnv }, logFile);
    if (code !== 0) {
      logLine(logFile, 'pip install failed: ' + code + ', retry with Tsinghua mirror');
      setUpstreamStatus('pip-mirror', '官方源装依赖失败，改走清华镜像重试…');
      code = await runAndLog(venvPy, ['-m', 'pip', 'install', '--timeout', '60', '-i', 'https://pypi.tuna.tsinghua.edu.cn/simple', '-r', 'requirements.txt'], { cwd: runtime, env: childEnv }, logFile);
    }
    if (code !== 0) { logLine(logFile, 'pip install failed finally: ' + code); setUpstreamStatus('failed', '装引擎依赖失败：多半是网络连不上软件源。开着代理重启应用再试，或点「刷新日志」把日志截图给我。'); return; }
    fs.writeFileSync(depsMarker, 'ok');
  }
  setUpstreamStatus('starting', '依赖就绪，正在启动引擎…');
  const outLog = fs.openSync(path.join(app.getPath('userData'), 'upstream.log'), 'a');
  upstreamProc = spawn(venvPy, ['-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', String(UPSTREAM_PORT)], {
    cwd: runtime,
    env: { ...childEnv, MUSE2API_KEY: key, MUSE2API_HOST: '127.0.0.1', MUSE2API_PORT: String(UPSTREAM_PORT) },
    stdio: ['ignore', outLog, outLog],
  });
  upstreamProc.on('exit', (code) => setUpstreamStatus('exited', '引擎进程已退出（code ' + code + '），点「刷新日志」看引擎日志定位。'));
  setUpstreamStatus('started', '引擎已启动，正在等它响应（右上角变绿就是好了）。');
}

function seedPlatformSettings(key) {
  if (!key) return;
  const dbPath = path.join(dataDir(), 'db.json');
  let db = null;
  try { db = JSON.parse(fs.readFileSync(dbPath, 'utf8')); } catch {}
  if (!db || typeof db !== 'object') db = { settings: {}, projects: [], exports: [] };
  if (!db.settings) db.settings = {};
  if (!db.settings.upstreamApiKey) {
    db.settings.upstreamBaseUrl = 'http://127.0.0.1:' + UPSTREAM_PORT;
    db.settings.upstreamApiKey = key;
    try { fs.writeFileSync(dbPath, JSON.stringify(db, null, 2)); } catch {}
  }
}

function startServer() {
  const serverPath = path.join(__dirname, '..', 'server', 'index.js');
  serverProc = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      MVS_DATA_DIR: dataDir(),
      MVS_BIN_DIR: binDir(),
      MVS_UPSTREAM_MSG: upstreamMsg || '',
      MVS_UPSTREAM_STATUS_FILE: upstreamStatusFile(),
      MVS_UPSTREAM_LOG_FILES: [path.join(app.getPath('userData'), 'upstream-setup.log'), path.join(app.getPath('userData'), 'upstream.log')].join(path.delimiter),
    },
    stdio: 'ignore',
  });
  serverProc.on('exit', (code) => {
    if (code && code !== 0 && !app.isQuitting) {
      dialog.showErrorBox('Muse Video Studio', '本地服务异常退出（code ' + code + '），请重启应用。');
    }
  });
}

function waitForServer(timeoutMs) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      http.get(BASE + '/api/state', (res) => { res.resume(); res.statusCode === 200 ? resolve() : retry(); }).on('error', retry);
    };
    const retry = () => { Date.now() - started > (timeoutMs || 20000) ? reject(new Error('服务启动超时')) : setTimeout(tick, 300); };
    tick();
  });
}

function killTree(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill();
  } catch {}
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320, height: 880, minWidth: 980, minHeight: 640,
    title: 'Muse Video Studio', backgroundColor: '#0a0d16',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  await mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    '<body style="background:#0a0d16;color:#e6ebf2;font-family:sans-serif;padding:48px">' +
    '<h2 style="color:#4fe3c1">🎬 Muse Video Studio</h2>' +
    '<p id="st">正在启动…</p>' +
    '<p style="color:#7186a5;font-size:13px">一体化版本：内置上游引擎与 FFmpeg，首次启动需要准备 Python 环境，请稍候。</p></body>'));
  // 1) 同步准备上游文件与 Key（快），先把平台打开，上游在后台拉起，不阻塞界面
  let key = null;
  let py = null;
  try {
    const files = ensureUpstreamFiles();
    if (files.ok) key = files.key; else upstreamMsg = files.msg;
  } catch (e) { upstreamMsg = '上游文件准备失败：' + e.message; }
  if (key) {
    py = findPython();
    if (!py) { upstreamMsg = '未检测到 Python 3.11+，内置上游引擎未启动。请安装 Python 后重启应用。'; setUpstreamStatus('failed', '未检测到 Python 3.11+，引擎无法启动。装好 Python 后重启应用即可，不用单独启动任何东西。'); }
    else upstreamMsg = '内置上游引擎正在后台启动（首次需建 Python 环境+装依赖，约 1-3 分钟），就绪后右上角「上游」会变绿。';
  }
  seedPlatformSettings(key);
  setStatus('正在启动创作台…');
  startServer();
  try {
    await waitForServer();
    if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.loadURL(BASE);
  } catch (e) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
        '<body style="background:#0a0d16;color:#e6ebf2;font-family:sans-serif;padding:40px"><h2>本地服务没能启动</h2><p>' +
        e.message + '</p><p>请确认 8787 端口没有被其他程序占用，然后重启应用。</p></body>'));
    }
    return;
  }
  if (key && py) startUpstreamInBackground(py, key).catch(() => {});
}

let adminWindow = null;
function openAdminWindow() {
  if (adminWindow && !adminWindow.isDestroyed()) { adminWindow.focus(); return; }
  adminWindow = new BrowserWindow({
    width: 1080, height: 760, minWidth: 720, minHeight: 520,
    title: '账号管理 · muse2api（多账号池，引擎自动轮换）', backgroundColor: '#0a0d16',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  adminWindow.setMenu(null);
  adminWindow.on('closed', () => { adminWindow = null; });
  adminWindow.loadURL('http://127.0.0.1:' + UPSTREAM_PORT + '/admin');
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开数据目录', click: () => shell.openPath(dataDir()) },
        { label: '打开上游日志', click: () => shell.openPath(path.join(app.getPath('userData'), 'upstream.log')) },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新', accelerator: 'CmdOrCtrl+R', click: () => mainWindow && mainWindow.reload() },
        { label: '放大', accelerator: 'CmdOrCtrl+=', click: () => mainWindow && mainWindow.webContents.setZoomLevel(mainWindow.webContents.getZoomLevel() + 0.5) },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => mainWindow && mainWindow.webContents.setZoomLevel(mainWindow.webContents.getZoomLevel() - 0.5) },
        { label: '实际大小', accelerator: 'CmdOrCtrl+0', click: () => mainWindow && mainWindow.webContents.setZoomLevel(0) },
      ],
    },
    {
      label: '上游',
      submenu: [
        { label: '账号管理（应用内小窗）', click: () => openAdminWindow() },
        { label: '在浏览器打开管理面板', click: () => shell.openExternal('http://127.0.0.1:' + UPSTREAM_PORT + '/admin') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    app.on('activate', () => { if (!mainWindow) createWindow(); });
  });
  app.on('before-quit', () => {
    app.isQuitting = true;
    killTree(serverProc); serverProc = null;
    killTree(upstreamProc); upstreamProc = null;
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
