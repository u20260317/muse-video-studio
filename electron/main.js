'use strict';
// Electron 桌面壳（一体化）：双击图标后自动完成——
//   1. 准备内置上游 muse2api（首次复制到 userData、建 Python venv、装依赖）
//   2. 自动生成 MUSE2API_KEY 并回填平台设置（用户不用手填）
//   3. 启动上游（:18610）+ 平台服务（:8787，内置 FFmpeg）→ 窗口打开创作台
// 生成引擎仍是 muse2api 的无头 Chrome，不做 Muse4AI 式内嵌会话自动化。
const { app, BrowserWindow, Menu, shell, dialog, session, Tray, ipcMain, nativeImage, screen } = require('electron');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const PORT = 8787;
const UPSTREAM_PORT = 18610;
// 应用图标（莲花）：打包后 web/ 在 app.asar.unpacked 里，开发时在项目 web/ 下，两处都探。
function appIconPath() {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'app.asar.unpacked', 'web', 'icon.png'),
       path.join(process.resourcesPath, 'app.asar', 'web', 'icon.png'),
       path.join(__dirname, '..', 'web', 'icon.png')]
    : [path.join(__dirname, '..', 'web', 'icon.png')];
  for (const p of candidates) { try { if (fs.existsSync(p)) return p; } catch {} }
  return candidates[candidates.length - 1];
}
const BASE = 'http://127.0.0.1:' + PORT;
let serverProc = null;
let upstreamProc = null;
let mainWindow = null;
let upstreamMsg = '';
let upstreamKey = null;

// 便携化：全部数据放程序目录下的 MuseVideoStudio-Data（不占 C 盘），
// 首次启动自动把 %APPDATA% 下的老数据整份迁移过来（账号登录、项目、引擎都在内）。
try {
  const defaultUserData = app.getPath('userData');
  const portableBase = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..');
  const portableUserData = path.join(portableBase, 'MuseVideoStudio-Data', 'userData');
  if (path.resolve(defaultUserData) !== path.resolve(portableUserData)) {
    if (!fs.existsSync(portableUserData) && fs.existsSync(defaultUserData)) {
      try {
        fs.mkdirSync(path.dirname(portableUserData), { recursive: true });
        fs.cpSync(defaultUserData, portableUserData, { recursive: true });
      } catch {}
    }
    app.setPath('userData', portableUserData);
    app.setPath('sessionData', portableUserData);
  }
} catch {}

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
function stampNow() { const d = new Date(); const q = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + q(d.getMonth() + 1) + '-' + q(d.getDate()) + ' ' + q(d.getHours()) + ':' + q(d.getMinutes()) + ':' + q(d.getSeconds()); }
function logChunk(file, chunk) { for (const ln of String(chunk).split(/\r?\n/)) { const t = ln.trim(); if (t) logLine(file, '[' + stampNow() + '] ' + t); } }
function logsDir() { const dir = path.join(dataDir(), 'logs'); try { fs.mkdirSync(dir, { recursive: true }); } catch {} return dir; }
function setupLogFile() { return path.join(logsDir(), 'upstream-setup.log'); }
function upstreamLogFile() { return path.join(logsDir(), 'upstream.log'); }
function platformLogFile() { return path.join(logsDir(), 'platform.log'); }
function migrateLogs() {
  try {
    for (const name of ['upstream-setup.log', 'upstream.log']) {
      const oldF = path.join(app.getPath('userData'), name);
      const newF = path.join(logsDir(), name);
      if (fs.existsSync(oldF)) {
        if (fs.existsSync(newF)) fs.appendFileSync(newF, fs.readFileSync(oldF));
        else fs.renameSync(oldF, newF);
        try { fs.unlinkSync(oldF); } catch {}
      }
    }
  } catch {}
}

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
      const q = (name) => spawnSync('reg', ['query', key, '/v', name], { encoding: 'utf8', timeout: 8000, windowsHide: true });
      const en = String((q('ProxyEnable') || {}).stdout || '');
      const sv = String((q('ProxyServer') || {}).stdout || '');
      const mSv = sv.match(/ProxyServer\s+REG_SZ\s+(\S+)/);
      if (/0x1\b/.test(en) && mSv) {
        let server = mSv[1];
        const semi = server.match(/https?=([^;]+)/i);
        if (semi) server = semi[1];
        if (!/^https?:\/\//i.test(server)) server = 'http://' + server;
        // NO_PROXY 至关重要：引擎内部要访问本机 127.0.0.1 的 Chromium 调试口，
        // 若本地请求也被塞给代理，调试口永远连不上（表现为「Chromium 启动失败…Read timed out」）。
        cachedProxyEnv = { HTTP_PROXY: server, HTTPS_PROXY: server, http_proxy: server, https_proxy: server, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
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
      const r = spawnSync(cmd, [...pre, '-c', 'import sys; print(sys.version_info[0]*100+sys.version_info[1])'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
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
    const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    p.stdout.on('data', (d) => logChunk(logFile, d));
    p.stderr.on('data', (d) => logChunk(logFile, d));
    p.on('error', () => resolve(-1));
    p.on('exit', (code) => resolve(code));
  });
}

let lastPython = null;
function browserPathFile() { return path.join(app.getPath('userData'), 'browser-path.json'); }
function savedBrowserPath() {
  try { const pth = JSON.parse(fs.readFileSync(browserPathFile(), 'utf8')).path; return pth && fs.existsSync(pth) ? pth : null; } catch { return null; }
}
function detectChromiumPath() {
  const saved = savedBrowserPath();
  if (saved) return saved;
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || '';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const candidates = [
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Chromium', 'Application', 'chrome.exe'),
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pfx, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf, 'Chromium', 'Application', 'chrome.exe'),
      path.join(pfx, 'Chromium', 'Application', 'chrome.exe'),
      path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pfx, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    for (const c of candidates) { try { if (c && fs.existsSync(c)) return c; } catch {} }
    for (const exe of ['chrome.exe', 'chromium.exe', 'msedge.exe']) {
      for (const hive of ['HKLM', 'HKCU']) {
        try {
          const r = spawnSync('reg', ['query', hive + '\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\' + exe, '/ve'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
          const m = String((r && r.stdout) || '').match(/REG_SZ\s+(.+)/);
          if (m) { const pth = m[1].trim(); if (fs.existsSync(pth)) return pth; }
        } catch {}
      }
    }
    return null;
  }
  if (process.platform === 'darwin') {
    for (const c of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']) {
      if (fs.existsSync(c)) return c;
    }
  }
  return null;
}
async function pickBrowserPath() {
  const r = await dialog.showOpenDialog({ title: '选择 Chrome / Chromium / Edge 的程序文件', properties: ['openFile'], filters: [{ name: '浏览器程序', extensions: ['exe', ''] }] });
  if (r.canceled || !r.filePaths.length) return;
  try { fs.writeFileSync(browserPathFile(), JSON.stringify({ path: r.filePaths[0] })); } catch {}
  dialog.showMessageBox({ type: 'info', title: '浏览器程序', message: '已记住这个浏览器，正在重启引擎让它生效。' });
  restartUpstream();
}
function restartUpstream() {
  if (upstreamProc) { killTree(upstreamProc); upstreamProc = null; }
  if (lastPython && upstreamKey) startUpstreamInBackground(lastPython, upstreamKey).catch(() => {});
}

async function startUpstreamInBackground(py, key) {
  const runtime = upstreamRuntimeDir();
  const logFile = setupLogFile();
  const childEnv = { ...process.env, ...detectProxyEnv(), PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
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
  // 配音依赖 edge-tts（尽力装，失败不挡引擎启动，导出时自动跳过配音）
  const ttsMarker = path.join(runtime, '.tts_done');
  if (!fs.existsSync(ttsMarker)) {
    const tc = await runAndLog(venvPy, ['-m', 'pip', 'install', '--timeout', '60', 'edge-tts'], { cwd: runtime, env: childEnv }, logFile);
    if (tc === 0) { try { fs.writeFileSync(ttsMarker, 'ok'); } catch {} }
    else logLine(logFile, 'edge-tts install failed (TTS 配音暂不可用): ' + tc);
  }
  setUpstreamStatus('starting', '依赖就绪，正在启动引擎…');
  const chromiumPath = detectChromiumPath();
  if (chromiumPath) logLine(logFile, 'chromium for engine: ' + chromiumPath);
  else if (process.platform === 'win32') logLine(logFile, 'chromium NOT found in standard locations');
  upstreamProc = spawn(venvPy, ['-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', String(UPSTREAM_PORT)], {
    cwd: runtime,
    env: { ...childEnv, MUSE2API_KEY: key, MUSE2API_HOST: '127.0.0.1', MUSE2API_PORT: String(UPSTREAM_PORT), MUSE2API_LOGIN_WAIT: '120', ...(chromiumPath ? { MUSE2API_CHROMIUM: chromiumPath } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  upstreamProc.stdout.on('data', (d) => logChunk(upstreamLogFile(), d));
  upstreamProc.stderr.on('data', (d) => logChunk(upstreamLogFile(), d));
  for (let i = 1; i <= 6; i++) setTimeout(() => backfillAccountProxies(), i * 5000);
  setTimeout(() => dedupePoolAccounts(), 20000);
  setTimeout(() => dedupePoolAccounts(), 90000);
  upstreamProc.on('exit', (code) => setUpstreamStatus('exited', '引擎进程已退出（code ' + code + '），点「刷新日志」看引擎日志定位。'));
  if (process.platform === 'win32' && !chromiumPath) {
    setUpstreamStatus('started', '引擎已启动，但没在常见位置找到 Chrome/Chromium/Edge，生成时会报「Chromium 启动失败」。用菜单「上游 → 选择浏览器程序」指定你平时用的浏览器 exe 即可。');
  } else {
    setUpstreamStatus('started', '引擎已启动，正在等它响应（右上角变绿就是好了）。');
  }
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
      MVS_SYSTEM_PROXY: systemProxyUrl() || '',
      MVS_EXE_PATH: process.execPath,
      MVS_APP_ROOT: app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..'),
      MVS_VENV_PY: process.platform === 'win32' ? path.join(upstreamRuntimeDir(), '.venv', 'Scripts', 'python.exe') : path.join(upstreamRuntimeDir(), '.venv', 'bin', 'python'),
      MVS_MCP_PATH: app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', 'mcp', 'server.js') : path.join(__dirname, '..', 'mcp', 'server.js'),
      MVS_UPSTREAM_LOG_FILES: [setupLogFile(), upstreamLogFile(), platformLogFile()].join(path.delimiter),
      MVS_LOGS_DIR: logsDir(),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => logChunk(platformLogFile(), d));
  serverProc.stderr.on('data', (d) => logChunk(platformLogFile(), d));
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
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else proc.kill();
  } catch {}
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320, height: 880, minWidth: 980, minHeight: 640,
    title: 'Muse Video Studio', backgroundColor: '#160a2a', icon: appIconPath(),
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  // 关闭/最小化 → 收进系统托盘（后台的生成、发布、引擎继续跑），托盘菜单里可关掉这个行为
  mainWindow.on('close', (e) => {
    if (!app.isQuitting && loadPrefs().closeToTray) {
      e.preventDefault();
      mainWindow.hide();
      if (!loadPrefs().trayHintShown) {
        loadPrefs().trayHintShown = true; savePrefs();
        try { if (tray) tray.displayBalloon({ title: 'Muse Video Studio', content: '已收进系统托盘，生成和发布会在后台继续。双击托盘的莲花图标回到主窗口，右键托盘图标可以退出。' }); } catch {}
      }
    }
  });
  mainWindow.on('minimize', () => { if (loadPrefs().closeToTray) mainWindow.hide(); });
  await mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    '<body style="background:#160a2a;color:#e6ebf2;font-family:sans-serif;padding:48px">' +
    '<h2 style="color:#f3d27a">🎬 Muse Video Studio</h2>' +
    '<p id="st">正在启动…</p>' +
    '<p style="color:#7186a5;font-size:13px">一体化版本：内置上游引擎与 FFmpeg，首次启动需要准备 Python 环境，请稍候。</p></body>'));
  // 1) 同步准备上游文件与 Key（快），先把平台打开，上游在后台拉起，不阻塞界面
  let key = null;
  let py = null;
  try {
    const files = ensureUpstreamFiles();
    if (files.ok) { key = files.key; upstreamKey = files.key; } else upstreamMsg = files.msg;
  } catch (e) { upstreamMsg = '上游文件准备失败：' + e.message; }
  if (key) {
    py = findPython();
    lastPython = py;
    if (!py) { upstreamMsg = '未检测到 Python 3.11+，内置上游引擎未启动。请安装 Python 后重启应用。'; setUpstreamStatus('failed', '未检测到 Python 3.11+，引擎无法启动。装好 Python 后重启应用即可，不用单独启动任何东西。'); }
    else upstreamMsg = '内置上游引擎正在后台启动（首次需建 Python 环境+装依赖，约 1-3 分钟），就绪后右上角「上游」会变绿。';
  }
  migrateLogs();
  seedPlatformSettings(key);
  setStatus('正在启动创作台…');
  startServer();
  try {
    await waitForServer();
    if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.loadURL(BASE);
  } catch (e) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
        '<body style="background:#160a2a;color:#e6ebf2;font-family:sans-serif;padding:40px"><h2>本地服务没能启动</h2><p>' +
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
    title: '账号管理 · muse2api（多账号池，引擎自动轮换）', backgroundColor: '#160a2a', icon: appIconPath(),
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  adminWindow.setMenu(null);
  adminWindow.on('closed', () => { adminWindow = null; });
  // 注入泰国皇家风换肤 CSS，让引擎控制台与主界面同款（控制台样式走 CSS 变量，重定义即可）
  adminWindow.webContents.on('did-finish-load', () => {
    try {
      const css = fs.readFileSync(path.join(__dirname, 'admin-theme.css'), 'utf8');
      adminWindow.webContents.insertCSS(css).catch(() => {});
    } catch {}
  });
  adminWindow.loadURL('http://127.0.0.1:' + UPSTREAM_PORT + '/admin');
}

// ===== 账号小窗：每账号一个独立会话分区，互不影响；窗内登录 muse.ai，一键同步到引擎账号池轮换 =====
function accountsFile() { return path.join(app.getPath('userData'), 'accounts.json'); }
function loadAccounts() { try { return JSON.parse(fs.readFileSync(accountsFile(), 'utf8')); } catch { return []; } }
function saveAccounts(list) { try { fs.writeFileSync(accountsFile(), JSON.stringify(list, null, 2)); } catch {} }
const accountWindows = new Map();
function accountPartition(id) { return 'persist:mvs-acc-' + id; }

function openAccountWindow(acc) {
  const existing = accountWindows.get(acc.id);
  if (existing && !existing.isDestroyed()) { existing.focus(); return; }
  const win = new BrowserWindow({
    width: 1060, height: 780, minWidth: 700, minHeight: 520,
    title: '账号小窗 · ' + acc.label + '（登录 muse.ai 成功后会自动同步到账号池）',
    backgroundColor: '#160a2a', icon: appIconPath(),
    webPreferences: { session: session.fromPartition(accountPartition(acc.id)), contextIsolation: true, nodeIntegration: false },
  });
  win.setMenu(Menu.buildFromTemplate([
    { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '视图', submenu: [{ label: '刷新', accelerator: 'CmdOrCtrl+R', click: () => win.reload() }] },
    { label: '账号池', submenu: [{ label: '✔ 同步到账号池（引擎自动轮换）', click: () => syncAccountToPool(acc) }] },
  ]));
  const ses = session.fromPartition(accountPartition(acc.id));
  let lastSessValue = '';
  const watcher = setInterval(async () => {
    if (win.isDestroyed()) { clearInterval(watcher); return; }
    try {
      const cs = await ses.cookies.get({ url: 'https://muse.ai', name: 'hatch_sess' });
      const v = cs.length ? cs[0].value : '';
      if (v && v !== lastSessValue) {
        lastSessValue = v;
        await syncAccountToPool(acc, { auto: true });
      }
    } catch {}
  }, 8000);
  win.on('closed', () => { clearInterval(watcher); accountWindows.delete(acc.id); });
  accountWindows.set(acc.id, win);
  // 加载失败别静默空白（断网/代理没开时最常见）：显示中文错误页 + 重新加载入口（v0.14.1）
  win.webContents.on('did-fail-load', (e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (!/^https:\/\/muse\.ai/.test(validatedURL || '')) return;
    const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
      + 'body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#160a2a;color:#e8dcc0;font-family:sans-serif}'
      + '.box{text-align:center;max-width:420px;padding:32px;border:1px solid rgba(212,175,55,.5);border-radius:14px}'
      + 'h2{color:#d4af37;margin:0 0 12px;font-size:20px}p{line-height:1.7;font-size:14px;color:#bfae8d}'
      + 'a{display:inline-block;margin-top:16px;padding:10px 28px;border-radius:999px;background:linear-gradient(180deg,#e9c860,#b98a1e);color:#241203;text-decoration:none;font-weight:700}'
      + '</style></head><body><div class="box"><h2>页面加载失败</h2>'
      + '<p>muse.ai 没打开（' + errorDescription + '）。<br>多半是网络或代理问题：确认你的代理软件（如 NekoRay）开着、节点可用，再点重新加载。</p>'
      + '<a href="https://muse.ai">重新加载</a></div></body></html>';
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
  win.loadURL('https://muse.ai');
}

function systemProxyUrl() {
  const u = (detectProxyEnv().HTTP_PROXY || '').trim();
  if (!u) return '';
  try {
    const h = new URL(u).hostname;
    if (h === '127.0.0.1' || h === 'localhost' || h === '::1') return u;
  } catch {}
  return '';
}

function engineRequest(method, pathname, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: UPSTREAM_PORT, path: pathname, method,
      headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), Authorization: 'Bearer ' + (upstreamKey || '') },
      timeout: 20000,
    }, (res) => {
      let buf = '';
      res.on('data', (d) => { buf += d; });
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(buf) }); } catch { resolve({ status: res.statusCode, json: null }); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    if (data) req.write(data);
    req.end();
  });
}

// 本机代理（如 NekoRay/Clash 在 127.0.0.1）是访问 muse.ai 的唯一通道时，
// 账号池里的账号必须带上这个代理，否则引擎浏览器直连 muse.ai 永远连不上。
// 账号池去重：同名账号只留会话最新的一条，其余删掉（历史版本同步会攒出同名重复）
async function dedupePoolAccounts() {
  try {
    const r = await engineRequest('GET', '/admin/accounts');
    const pool = r.json ? (Array.isArray(r.json) ? r.json : (r.json.accounts || [])) : [];
    const byLabel = new Map();
    for (const a of pool) { if (!byLabel.has(a.label)) byLabel.set(a.label, []); byLabel.get(a.label).push(a); }
    for (const arr of byLabel.values()) {
      if (arr.length < 2) continue;
      arr.sort((x, y) => (y.expires_at || 0) - (x.expires_at || 0));
      for (const dup of arr.slice(1)) { try { await engineRequest('DELETE', '/admin/accounts/' + dup.id); } catch {} }
    }
  } catch {}
}

async function backfillAccountProxies() {
  const proxyUrl = systemProxyUrl();
  if (!proxyUrl || !upstreamKey) return;
  try {
    const r = await engineRequest('GET', '/admin/accounts');
    if (!r.json) return;
    const accs = Array.isArray(r.json.accounts) ? r.json.accounts : (Array.isArray(r.json) ? r.json : []);
    const labels = new Set(loadAccounts().map((a) => a.label));
    for (const a of accs) {
      if (a && !a.proxy && labels.has(a.label)) {
        await engineRequest('PATCH', '/admin/accounts/' + a.id, { proxy: { server: proxyUrl } });
      }
    }
  } catch {}
}

function postToEngine(pathname, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: UPSTREAM_PORT, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Authorization: 'Bearer ' + (upstreamKey || '') },
      timeout: 20000,
    }, (res) => {
      let buf = '';
      res.on('data', (d) => { buf += d; });
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(buf) }); } catch { resolve({ status: res.statusCode, json: null }); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.write(data); req.end();
  });
}

const autoSyncNotified = new Set();
async function syncAccountToPool(acc, opts) {
  const auto = !!(opts && opts.auto);
  try {
    const ses = session.fromPartition(accountPartition(acc.id));
    const cookies = await ses.cookies.get({ url: 'https://muse.ai' });
    if (!cookies.length) {
      if (!auto) dialog.showMessageBox({ type: 'warning', title: '同步到账号池', message: acc.label + ' 还没有登录信息：先在小窗里登录 muse.ai，再同步。' });
      return false;
    }
    const header = cookies.map((c) => c.name + '=' + c.value).join('; ');
    const proxyUrl = systemProxyUrl();
    // upsert：同名账号已在池里就更新它的 cookie（引擎有专门的更新接口），不再新增——
    // 否则每次会话刷新都会多出一个同名账号，轮换时还会轮到旧会话。
    let r = null;
    try {
      const listR = await engineRequest('GET', '/admin/accounts');
      const pool = listR.json ? (Array.isArray(listR.json) ? listR.json : (listR.json.accounts || [])) : [];
      const same = pool.filter((a) => a.label === acc.label);
      if (same.length) {
        const keep = same[0];
        const up = await engineRequest('POST', '/admin/accounts/' + keep.id + '/cookies', { cookie_header: header });
        r = { status: up.status, json: up.json || { ok: true } };
        if (proxyUrl && !(keep.proxy && keep.proxy.server)) {
          try { await engineRequest('PATCH', '/admin/accounts/' + keep.id, { proxy: { server: proxyUrl } }); } catch {}
        }
        for (const dup of same.slice(1)) { try { await engineRequest('DELETE', '/admin/accounts/' + dup.id); } catch {} }
      }
    } catch {}
    if (!r) r = await postToEngine('/admin/accounts', { label: acc.label, cookie_header: header, ...(proxyUrl ? { proxy: { server: proxyUrl } } : {}) });
    backfillAccountProxies();
    if (r.status === 200 && r.json) {
      const list = loadAccounts();
      const found = list.find((a) => a.id === acc.id);
      if (found) { found.lastSyncAt = Date.now(); saveAccounts(list); buildMenu(); }
      const warn = r.json.warning ? '\n\n⚠ ' + r.json.warning + '（多半是还没登录成功，登录后再同步一次）' : '';
      if (!auto) {
        dialog.showMessageBox({ type: 'info', title: '同步到账号池', message: acc.label + ' 已同步到账号池，引擎会自动轮换使用。' + warn });
      } else if (!r.json.warning && !autoSyncNotified.has(acc.id)) {
        autoSyncNotified.add(acc.id);
        dialog.showMessageBox({ type: 'info', title: '账号小窗', message: '检测到 ' + acc.label + ' 登录成功，已自动同步到账号池，可以回主窗口生成了。' });
      }
      return !r.json.warning;
    }
    if (!auto) dialog.showMessageBox({ type: 'error', title: '同步到账号池', message: '引擎返回异常（HTTP ' + r.status + '）。确认右上角「上游」是已连通状态再试。' });
    return false;
  } catch (e) {
    if (!auto) dialog.showMessageBox({ type: 'error', title: '同步到账号池', message: '同步失败：' + e.message + '。确认引擎已启动（上游已连通）再试。' });
    return false;
  }
}

function addAccountWindow() {
  const list = loadAccounts();
  const acc = { id: Date.now().toString(36), label: '账号' + (list.length + 1), createdAt: Date.now(), lastSyncAt: 0 };
  list.push(acc); saveAccounts(list); buildMenu();
  openAccountWindow(acc);
}

async function removeAccountWindow(acc) {
  const w = accountWindows.get(acc.id);
  if (w && !w.isDestroyed()) w.close();
  try {
    const r = await engineRequest('GET', '/admin/accounts');
    const pool = r.json ? (Array.isArray(r.json) ? r.json : (r.json.accounts || [])) : [];
    for (const a of pool.filter((x) => x.label === acc.label)) { try { await engineRequest('DELETE', '/admin/accounts/' + a.id); } catch {} }
  } catch {}
  try { await session.fromPartition(accountPartition(acc.id)).clearStorageData(); } catch {}
  saveAccounts(loadAccounts().filter((a) => a.id !== acc.id));
  buildMenu();
}

// ================= 发布分发执行器 =================
// 每个平台一个独立会话窗口（partition 隔离、登录态持久）。执行器轮询平台服务的待发任务：
// 打开上传页 → CDP 挂载文件 → 等上传处理 → 填标题/简介/标签 → 点发布 → 侦测平台确认。
// 任一步不确定就停在那里、窗口留给用户手动完成，状态如实回报（需登录 / 待手动）。
const PUBLISH_RECIPES = {
  douyin: { name: '抖音', intl: false, uploadUrl: 'https://creator.douyin.com/creator-micro/content/upload',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['input[placeholder*="标题"]', 'input[placeholder*="作品"]'],
    descSel: ['[contenteditable="true"]', 'div[data-placeholder]'],
    publishTexts: ['发布'], successTexts: ['发布成功'], successUrl: ['/content/manage'] },
  kuaishou: { name: '快手', intl: false, titleInDesc: true, uploadUrl: 'https://cp.kuaishou.com/article/publish/video',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['textarea[placeholder*="描述"]'],
    descSel: ['textarea[placeholder*="描述"]', '[contenteditable="true"]'],
    publishTexts: ['发布'], successTexts: ['发布成功'], successUrl: [] },
  bilibili: { name: '哔哩哔哩', intl: false, uploadUrl: 'https://member.bilibili.com/platform/upload/video/frame',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['input[placeholder*="标题"]'],
    descSel: ['textarea[placeholder*="简介"]', '[contenteditable="true"]'],
    publishTexts: ['立即投稿', '投稿'], successTexts: ['投稿成功'], successUrl: ['/upload-manager'] },
  xiaohongshu: { name: '小红书', intl: false, uploadUrl: 'https://creator.xiaohongshu.com/publish/publish?from=homepage&target=video',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['input[placeholder*="标题"]'],
    descSel: ['[contenteditable="true"]', 'textarea[placeholder*="描述"]'],
    publishTexts: ['发布'], successTexts: ['发布成功'], successUrl: [] },
  shipinhao: { name: '视频号', intl: false, titleInDesc: true, uploadUrl: 'https://channels.weixin.qq.com/platform/post/create',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['[contenteditable="true"]'],
    descSel: ['[contenteditable="true"]', 'div[data-placeholder]'],
    publishTexts: ['发表', '发布'], successTexts: ['发表成功', '发布成功'], successUrl: [] },
  youtube: { name: 'YouTube', intl: true, uploadUrl: 'https://studio.youtube.com/',
    preClick: ['上传视频', '创建'],
    fileSel: ['input[type="file"]', 'input[name="Filedata"]'],
    titleSel: ['#textbox[aria-label*="title" i]', 'ytcp-social-suggestions-textbox #textbox', 'div#textbox[contenteditable="true"]'],
    descSel: ['#textbox[aria-label*="description" i]', 'div#textbox[contenteditable="true"]'],
    publishTexts: ['发布', 'PUBLISH'], successTexts: ['视频已发布', 'Video published'], successUrl: [] },
  tiktok: { name: 'TikTok', intl: true, titleInDesc: true, uploadUrl: 'https://www.tiktok.com/upload',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['[contenteditable="true"]'],
    descSel: ['[contenteditable="true"]', 'div[data-text="true"]'],
    publishTexts: ['发布', 'Post'], successTexts: ['已发布', 'Your video is being uploaded'], successUrl: [] },
  baijiahao: { name: '百家号', intl: false, uploadUrl: 'https://baijiahao.baidu.com/builder/rc/edit?type=video',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['input[placeholder*="标题"]'],
    descSel: ['textarea[placeholder*="简介"]', '[contenteditable="true"]'],
    publishTexts: ['发布'], successTexts: ['发布成功'], successUrl: [] },
  toutiao: { name: '头条号', intl: false, uploadUrl: 'https://mp.toutiao.com/profile_v4/xigua/upload-video',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['input[placeholder*="标题"]'],
    descSel: ['textarea[placeholder*="简介"]', '[contenteditable="true"]'],
    publishTexts: ['发布'], successTexts: ['发布成功'], successUrl: [] },
  fanqie: { name: '番茄视频', intl: false, uploadUrl: 'https://pugc.yueduwuxian.com/fqvideo/home/publish-video',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['input[placeholder*="标题"]'],
    descSel: ['textarea[placeholder*="简介"]', '[contenteditable="true"]'],
    publishTexts: ['发布'], successTexts: ['发布成功'], successUrl: [] },
  weibo: { name: '微博', intl: false, titleInDesc: true, uploadUrl: 'https://weibo.com/',
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['textarea[placeholder*="新鲜事"]', 'textarea'],
    descSel: ['textarea[placeholder*="新鲜事"]', 'textarea'],
    publishTexts: ['发送'], successTexts: ['发布成功'], successUrl: [] },
  instagram: { name: 'Instagram', intl: true, titleInDesc: true, uploadUrl: 'https://www.instagram.com/',
    preClick: ['创建', 'Create'],
    fileSel: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    titleSel: ['textarea[placeholder*="标题"]', 'div[contenteditable="true"]'],
    descSel: ['textarea[aria-label*="标题"]', 'textarea[placeholder*="写下"]', 'div[contenteditable="true"]'],
    publishTexts: ['分享', 'Share'], successTexts: ['已分享', '帖子已分享', 'Your post has been shared'], successUrl: [] },
};
const pubWins = {};
let publishRunning = false;
const pubSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function platformRequest(method, pathname, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method,
      headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
      timeout: 15000,
    }, (res) => {
      let buf = '';
      res.on('data', (d) => { buf += d; });
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(buf) }); } catch { resolve({ status: res.statusCode, json: null }); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    if (data) req.write(data);
    req.end();
  });
}
async function pubReport(taskId, key, status, note) {
  try { await platformRequest('POST', '/api/publish/' + taskId + '/platform/' + encodeURIComponent(key), { status, note }); } catch {}
}
function getPublishWindow(pf, accId) {
  const wkey = pf + ':' + (accId || 'default');
  if (pubWins[wkey] && !pubWins[wkey].isDestroyed()) return pubWins[wkey];
  const r = PUBLISH_RECIPES[pf];
  const partition = (!accId || accId === 'default') ? 'persist:mvs-pub-' + pf : 'persist:mvs-pub-' + pf + '-' + accId;
  const ses = session.fromPartition(partition);
  const proxy = (detectProxyEnv().HTTP_PROXY || '').trim();
  if (r.intl && proxy) ses.setProxy({ proxyRules: proxy }).catch(() => {});
  else if (!r.intl) ses.setProxy({ mode: 'direct' }).catch(() => {});
  const win = new BrowserWindow({
    width: 1180, height: 840, title: '发布 · ' + r.name, autoHideMenuBar: true, icon: appIconPath(),
    webPreferences: { partition, contextIsolation: true, nodeIntegration: false },
  });
  win.on('closed', () => { delete pubWins[wkey]; });
  pubWins[wkey] = win;
  return win;
}
function openPublishWindow(pf, accId, url) {
  const win = getPublishWindow(pf, accId);
  win.loadURL(typeof url === 'string' && url ? url : PUBLISH_RECIPES[pf].uploadUrl);
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  return win;
}
async function pubEval(wc, expr) { try { return await wc.executeJavaScript(expr, true); } catch { return null; } }
async function pubWaitLoad(win, timeoutMs) {
  return new Promise((resolve) => {
    if (!win.webContents.isLoadingMainFrame()) return resolve(true);
    const t = setTimeout(() => resolve(false), timeoutMs || 45000);
    win.webContents.once('did-finish-load', () => { clearTimeout(t); resolve(true); });
  });
}
async function pubSetFile(win, selectors, filePath) {
  const wc = win.webContents;
  for (const sel of selectors) {
    const found = await pubEval(wc, '!!document.querySelector(' + JSON.stringify(sel) + ')');
    if (!found) continue;
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      await wc.debugger.sendCommand('DOM.enable');
      const { result } = await wc.debugger.sendCommand('Runtime.evaluate', { expression: 'document.querySelector(' + JSON.stringify(sel) + ')', returnByValue: false });
      if (!result || !result.objectId) continue;
      const { nodeId } = await wc.debugger.sendCommand('DOM.requestNode', { objectId: result.objectId });
      await wc.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [filePath] });
      await pubEval(wc, '(function(){var el=document.querySelector(' + JSON.stringify(sel) + ');if(el){el.dispatchEvent(new Event("change",{bubbles:true}));}return true;})()');
      return true;
    } catch {}
  }
  return false;
}
async function pubFill(win, selectors, text) {
  const expr = '(function(){var sels=' + JSON.stringify(selectors) + ';var text=' + JSON.stringify(text) + ';' +
    'for(var i=0;i<sels.length;i++){var el=document.querySelector(sels[i]);if(!el)continue;el.focus();' +
    'if(el.isContentEditable){document.execCommand("selectAll",false,null);document.execCommand("insertText",false,text);}' +
    'else{var proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;' +
    'var setter=Object.getOwnPropertyDescriptor(proto,"value").set;setter.call(el,text);}' +
    'el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));return true;}return false;})()';
  return !!(await pubEval(win.webContents, expr));
}
async function pubClickText(win, texts) {
  const expr = '(function(){var texts=' + JSON.stringify(texts) + ';' +
    'var els=Array.prototype.slice.call(document.querySelectorAll("button, [role=\\"button\\"], a")).filter(function(e){return e.offsetParent!==null&&!e.disabled;});' +
    'for(var k=0;k<texts.length;k++){var t=texts[k];' +
    'var hit=els.find(function(e){return e.textContent.trim()===t;})||els.find(function(e){var x=e.textContent.trim();return x.indexOf(t)>=0&&x.length<t.length+8;});' +
    'if(hit){hit.click();return hit.textContent.trim();}}return null;})()';
  return pubEval(win.webContents, expr);
}
async function runPublishTask(task, key, target, exportsDir) {
  const pf = target.platform;
  const r = PUBLISH_RECIPES[pf];
  if (!r) return;
  const filePath = path.join(exportsDir, task.file);
  if (!fs.existsSync(filePath)) { await pubReport(task.id, key, 'failed', '成片文件不存在：' + task.file); return; }
  const win = openPublishWindow(pf, target.account, r.uploadUrl);
  const wc = win.webContents;
  await pubReport(task.id, key, 'uploading', '正在打开' + r.name + '上传页…');
  await pubWaitLoad(win, 60000);
  await pubSleep(3500);
  const url = wc.getURL();
  const headText = (await pubEval(wc, 'document.body ? document.body.innerText.slice(0, 1500) : ""')) || '';
  if (/login|passport|signin|sign-in/i.test(url) || (/扫码登录|请先登录|登录后/.test(headText) && !/发布视频|上传视频/.test(headText))) {
    await pubReport(task.id, key, '需登录', '请在弹出的' + r.name + '窗口里完成登录，然后在本页点「重试」');
    return;
  }
  if (r.preClick) { await pubClickText(win, r.preClick); await pubSleep(2500); }
  const okFile = await pubSetFile(win, r.fileSel, filePath);
  if (!okFile) {
    const t2 = (await pubEval(wc, 'document.body ? document.body.innerText.slice(0, 1500) : ""')) || '';
    if (/登录|扫码/.test(t2)) { await pubReport(task.id, key, '需登录', '请在弹出的' + r.name + '窗口里完成登录，然后在本页点「重试」'); return; }
    await pubReport(task.id, key, '待手动', '没找到上传入口，窗口已打开，请手动选成片上传（' + filePath + '）');
    return;
  }
  await pubReport(task.id, key, 'uploading', '文件已挂载，等待平台上传/处理…');
  const deadline = Date.now() + 12 * 60 * 1000;
  let formReady = false;
  while (Date.now() < deadline) {
    await pubSleep(6000);
    const stRaw = await pubEval(wc, '(function(){var t=document.body?document.body.innerText:"";var has=' + JSON.stringify(r.titleSel) + '.some(function(s){return !!document.querySelector(s);});var up=/上传中|正在上传|处理中/.test(t);return JSON.stringify({has:has,up:up});})()');
    let st = null;
    try { st = JSON.parse(stRaw || 'null'); } catch {}
    if (st && st.has && !st.up) { formReady = true; break; }
  }
  if (!formReady) { await pubReport(task.id, key, '待手动', '上传等待超时，窗口里会继续传，传完请手动填写并发布'); return; }
  const cpTagsArr = (target.tags && target.tags.length) ? target.tags : (task.tags ? String(task.tags).split(/[,，、\s]+/).filter(Boolean) : []);
  const tagLine = cpTagsArr.map((t) => '#' + String(t).replace(/^#/, '')).join(' ');
  const cpTitle = target.title || task.title || '';
  const cpDesc = target.desc || task.desc || '';
  let descFull = cpDesc + (tagLine ? '\n' + tagLine : '');
  if (r.titleInDesc) {
    descFull = cpTitle + (descFull ? '\n' + descFull : '');
  } else if (cpTitle) {
    await pubFill(win, r.titleSel, String(cpTitle).slice(0, 100));
  }
  if (descFull.trim()) await pubFill(win, r.descSel, descFull);
  await pubSleep(1200);
  const clicked = await pubClickText(win, r.publishTexts);
  if (!clicked) { await pubReport(task.id, key, '待手动', '标题简介已填好，但没找到发布按钮，请在窗口里手动点发布'); return; }
  await pubReport(task.id, key, 'uploading', '已点发布，等待平台确认…');
  const dl2 = Date.now() + 45000;
  let confirmed = false;
  while (Date.now() < dl2) {
    await pubSleep(4000);
    const u = wc.getURL();
    if ((r.successUrl || []).some((f) => u.includes(f))) { confirmed = true; break; }
    const t = (await pubEval(wc, 'document.body ? document.body.innerText.slice(0, 3000) : ""')) || '';
    if ((r.successTexts || []).some((x) => t.includes(x))) { confirmed = true; break; }
  }
  if (confirmed) await pubReport(task.id, key, 'done', '平台已确认发布');
  else await pubReport(task.id, key, '待手动', '已提交但未等到平台确认，请在窗口里确认发布状态');
}
async function publishPoll() {
  // 先处理界面发来的「打开某账号窗口」请求（登录用）
  try {
    const wr = await platformRequest('GET', '/api/publish/window-requests');
    for (const q of (wr.json && wr.json.requests) || []) {
      if (PUBLISH_RECIPES[q.platform]) openPublishWindow(q.platform, q.account || 'default');
    }
  } catch {}
  if (publishRunning) return;
  let data = null;
  try { const r = await platformRequest('GET', '/api/publish/pending'); data = r.json; } catch { return; }
  const tasks = (data && data.tasks) || [];
  if (!tasks.length) return;
  let exportsDir = path.join(dataDir(), 'exports');
  try { const st = await platformRequest('GET', '/api/state'); if (st.json && st.json.exportsDir) exportsDir = st.json.exportsDir; } catch {}
  for (const task of tasks) {
    const key = Object.keys(task.platforms || {}).find((k) => task.platforms[k].status === 'pending');
    if (!key) continue;
    const target = task.platforms[key].platform ? task.platforms[key] : { platform: key, account: 'default' };
    publishRunning = true;
    try { await runPublishTask(task, key, target, exportsDir); }
    catch (e) { await pubReport(task.id, key, 'failed', String((e && e.message) || e).slice(0, 200)); }
    finally { publishRunning = false; }
    return;
  }
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开数据目录', click: () => shell.openPath(dataDir()) },
        { label: '打开成片文件夹', click: () => { let dir = path.join(dataDir(), 'exports'); try { const st = JSON.parse(fs.readFileSync(path.join(dataDir(), 'db.json'), 'utf8')).settings; if (st && typeof st.exportsDir === 'string' && st.exportsDir.trim()) dir = st.exportsDir.trim(); } catch {} try { fs.mkdirSync(dir, { recursive: true }); } catch {} shell.openPath(dir); } },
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
        { label: '账号管理（账号池控制台）', click: () => openAdminWindow() },
        { label: '在浏览器打开管理面板', click: () => shell.openExternal('http://127.0.0.1:' + UPSTREAM_PORT + '/admin') },
        { label: '选择浏览器程序（引擎生成用）…', click: () => pickBrowserPath() },
        { type: 'separator' },
        { label: '＋ 账号小窗：登录新账号', click: () => addAccountWindow() },
        ...loadAccounts().map((acc) => ({
          label: '小窗 · ' + acc.label + (acc.lastSyncAt ? '（已同步）' : '（未同步）'),
          submenu: [
            { label: '打开小窗', click: () => openAccountWindow(acc) },
            { label: '✔ 同步到账号池', click: () => syncAccountToPool(acc) },
            { label: '删除小窗（清除该账号登录）', click: () => removeAccountWindow(acc) },
          ],
        })),
      ],
    },
    {
      label: '发布',
      submenu: Object.entries(PUBLISH_RECIPES).map(([id, r]) => ({
        label: '打开' + r.name + '窗口（默认账号·登录/查看）',
        click: () => openPublishWindow(id, 'default'),
      })),
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── 系统托盘 + 桌面悬浮球 ─────────────────────────────────────────────
let tray = null;
let ballWindow = null;
let ballDragStart = null;
let desktopPrefs = null;

function prefsFile() { return path.join(app.getPath('userData'), 'desktop-prefs.json'); }
function loadPrefs() {
  if (desktopPrefs) return desktopPrefs;
  try { desktopPrefs = JSON.parse(fs.readFileSync(prefsFile(), 'utf8')); } catch { desktopPrefs = {}; }
  desktopPrefs = Object.assign({ closeToTray: true, ball: true, ballPos: null, trayHintShown: false }, desktopPrefs || {});
  return desktopPrefs;
}
function savePrefs() { try { fs.writeFileSync(prefsFile(), JSON.stringify(desktopPrefs, null, 1)); } catch {} }

function showMainWindow() {
  if (!mainWindow) { createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function trayMenuTemplate() {
  const prefs = loadPrefs();
  return [
    { label: '显示主窗口', click: showMainWindow },
    { label: '打开 Web 界面', click: () => shell.openExternal(BASE) },
    { type: 'separator' },
    { label: '桌面悬浮球', type: 'checkbox', checked: !!prefs.ball, click: (mi) => { prefs.ball = mi.checked; savePrefs(); if (mi.checked) createBall(); else if (ballWindow) ballWindow.close(); } },
    { label: '关闭时最小化到托盘', type: 'checkbox', checked: !!prefs.closeToTray, click: (mi) => { prefs.closeToTray = mi.checked; savePrefs(); } },
    { type: 'separator' },
    { label: '退出', click: () => { app.isQuitting = true; app.quit(); } },
  ];
}

function createTray() {
  if (tray) return;
  try {
    const img = nativeImage.createFromPath(appIconPath());
    tray = new Tray(img.isEmpty() ? undefined : img.resize({ width: 20, height: 20 }));
    tray.setToolTip('Muse Video Studio');
    tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate()));
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
  } catch (e) { console.log('[tray] 创建失败：' + e.message); }
}
function refreshTrayMenu() { if (tray) tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate())); }

function createBall() {
  if (ballWindow) { ballWindow.show(); return; }
  const prefs = loadPrefs();
  let pos = prefs.ballPos;
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
    const wa = screen.getPrimaryDisplay().workArea;
    pos = { x: wa.x + wa.width - 96, y: wa.y + wa.height - 240 };
  }
  ballWindow = new BrowserWindow({
    width: 68, height: 68, x: Math.round(pos.x), y: Math.round(pos.y),
    frame: false, transparent: true, resizable: false, movable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, thickFrame: false,
    backgroundColor: '#00000000', show: false,
    title: 'Muse Video Studio 悬浮球',
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'ball-preload.js') },
  });
  ballWindow.setAlwaysOnTop(true, 'screen-saver');
  // Windows 上透明窗口若不显式给全透明底色、且首帧未就绪就显示，球体外会露出一圈方形窗口底色（v0.14.1 修）
  ballWindow.once('ready-to-show', () => { if (ballWindow && !ballWindow.isDestroyed()) ballWindow.show(); });
  ballWindow.loadFile(path.join(__dirname, 'ball.html'));
  ballWindow.on('closed', () => { ballWindow = null; });
}

ipcMain.on('ball:dragstart', () => {
  if (!ballWindow) return;
  const [x, y] = ballWindow.getPosition();
  ballDragStart = { x, y };
});
ipcMain.on('ball:drag', (e, d) => {
  if (!ballWindow || !ballDragStart || !d) return;
  ballWindow.setPosition(Math.round(ballDragStart.x + (d.dx || 0)), Math.round(ballDragStart.y + (d.dy || 0)));
});
ipcMain.on('ball:dragend', () => {
  if (!ballWindow) return;
  const [x, y] = ballWindow.getPosition();
  loadPrefs().ballPos = { x, y }; savePrefs();
  ballDragStart = null;
});
ipcMain.on('ball:click', () => showMainWindow());
ipcMain.on('ball:menu', () => {
  if (!ballWindow) return;
  Menu.buildFromTemplate(trayMenuTemplate()).popup({ window: ballWindow });
  refreshTrayMenu();
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => { showMainWindow(); });
  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    createTray();
    if (loadPrefs().ball) createBall();
    setInterval(() => { publishPoll(); }, 6000);
    app.on('activate', () => { if (!mainWindow) createWindow(); });
  });
  app.on('before-quit', () => {
    app.isQuitting = true;
    killTree(serverProc); serverProc = null;
    killTree(upstreamProc); upstreamProc = null;
  });
  // 托盘模式下所有窗口关完也不退出（主窗口只是隐藏），只认托盘/菜单的「退出」
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !loadPrefs().closeToTray) app.quit();
  });
}
