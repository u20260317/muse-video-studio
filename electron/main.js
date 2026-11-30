'use strict';
// Electron 桌面壳（一体化）：双击图标后自动完成——
//   1. 准备内置上游 muse2api（首次复制到 userData、建 Python venv、装依赖）
//   2. 自动生成 MUSE2API_KEY 并回填平台设置（用户不用手填）
//   3. 启动上游（:18610）+ 平台服务（:8787，内置 FFmpeg）→ 窗口打开创作台
// 生成引擎仍是 muse2api 的无头 Chrome，不做 Muse4AI 式内嵌会话自动化。
const { app, BrowserWindow, Menu, shell, dialog, session } = require('electron');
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
    p.stdout.on('data', (d) => logLine(logFile, String(d).trim()));
    p.stderr.on('data', (d) => logLine(logFile, String(d).trim()));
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
  const chromiumPath = detectChromiumPath();
  if (chromiumPath) logLine(logFile, 'chromium for engine: ' + chromiumPath);
  else if (process.platform === 'win32') logLine(logFile, 'chromium NOT found in standard locations');
  const outLog = fs.openSync(path.join(app.getPath('userData'), 'upstream.log'), 'a');
  upstreamProc = spawn(venvPy, ['-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', String(UPSTREAM_PORT)], {
    cwd: runtime,
    env: { ...childEnv, MUSE2API_KEY: key, MUSE2API_HOST: '127.0.0.1', MUSE2API_PORT: String(UPSTREAM_PORT), ...(chromiumPath ? { MUSE2API_CHROMIUM: chromiumPath } : {}) },
    stdio: ['ignore', outLog, outLog],
    windowsHide: true,
  });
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
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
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
    if (files.ok) { key = files.key; upstreamKey = files.key; } else upstreamMsg = files.msg;
  } catch (e) { upstreamMsg = '上游文件准备失败：' + e.message; }
  if (key) {
    py = findPython();
    lastPython = py;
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
    backgroundColor: '#0a0d16',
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
