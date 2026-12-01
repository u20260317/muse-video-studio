'use strict';
// 平台后端：纯 Node 内置 http，零 npm 依赖。
// API:
//   GET    /api/state                      全部状态（设置/项目/导出/环境检测）
//   POST   /api/settings                   {upstreamBaseUrl, upstreamApiKey}
//   POST   /api/settings/test              测试上游连通性
//   POST   /api/projects                   {title, aspect}
//   PATCH  /api/projects/:id               {title, aspect, bgmFile}
//   DELETE /api/projects/:id
//   POST   /api/projects/:id/shots         {prompt, caption, kind, duration, holdSec, refShotId}
//   PATCH  /api/projects/:id/shots/:sid    同上字段
//   DELETE /api/projects/:id/shots/:sid
//   POST   /api/projects/:id/shots/:sid/move {dir:-1|1}
//   POST   /api/shots/:sid/generate        入队生成
//   POST   /api/projects/:id/generate-all  全部入队
//   POST   /api/shots/:sid/upload          原始文件体上传为镜头素材（mp4/webp/png/jpg）
//   POST   /api/projects/:id/bgm           原始文件体上传 BGM（mp3/wav/m4a）
//   POST   /api/projects/:id/export        FFmpeg 成片，返回导出记录
//   GET    /media/:file  /exports/:file    静态文件
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const store = require('./store');
const upstream = require('./upstream');
const queue = require('./queue');
const edit = require('./edit');
const publishMod = require('./publish');
const agents = require('./agents');
const batch = require('./batch');

const ROOT = path.join(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');

let config = { port: 8787, edit: { bgmVolume: 0.18, fps: 30, subtitleFontSize: 54, videoBitrate: '8M', loudnorm: true, encoder: 'auto' } };
try {
  const cfgPath = path.join(ROOT, 'config.json');
  const src = fs.existsSync(cfgPath) ? cfgPath : path.join(ROOT, 'config.example.json');
  const parsed = JSON.parse(fs.readFileSync(src, 'utf8'));
  config = { ...config, ...parsed, edit: { ...config.edit, ...(parsed.edit || {}) } };
} catch (e) {
  console.error('读取 config 失败，用默认值：', e.message);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.srt': 'text/plain; charset=utf-8', '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

function send(res, code, obj) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': typeof obj === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8' });
  res.end(body);
}
function sendFile(res, filePath) {
  if (!fs.existsSync(filePath)) return send(res, 404, { error: '文件不存在' });
  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': stat.size });
  fs.createReadStream(filePath).pipe(res);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > (limit || 10 * 1024 * 1024)) { reject(new Error('请求体过大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

let envCache = null;
async function envInfo() {
  if (envCache) return envCache;
  const ff = await edit.checkFfmpeg();
  envCache = { ffmpeg: ff, node: process.version, platform: process.platform };
  return envCache;
}

function readUpstreamStatus() {
  const f = process.env.MVS_UPSTREAM_STATUS_FILE;
  if (!f) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}
function tailLines(file, n) {
  try { return fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(-n).join('\n'); }
  catch { return '（暂无日志）'; }
}

const geoCache = new Map();
async function ipGeo(ip) {
  if (geoCache.has(ip)) return geoCache.get(ip);
  let geo = null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch('http://ip-api.com/json/' + encodeURIComponent(ip) + '?lang=zh-CN&fields=status,country,regionName,city', { signal: ctl.signal });
    clearTimeout(t);
    const j = await r.json();
    if (j && j.status === 'success') geo = { country: j.country || '', region: j.regionName || '', city: j.city || '' };
  } catch {}
  geoCache.set(ip, geo);
  return geo;
}

async function handleApi(req, res, parts) {
  const db = store.load();
  const [, , a, b, c, d, e] = parts; // /api/...

  if (a === 'state' && req.method === 'GET') {
    const env = await envInfo();
    const { upstreamApiKey, ...safeSettings } = db.settings;
    return send(res, 200, {
      settings: { ...safeSettings, upstreamApiKeySet: !!upstreamApiKey },
      projects: db.projects, exports: db.exports, batches: db.batches || [], publishes: db.publishes || [], publishAccounts: db.publishAccounts || [], publishPlatforms: publishMod.PLATFORMS, usageStats: db.usageStats || null, insights: require('./insights').compute(db), memory: require('./memory').stats(), tts: { available: require('./tts').available(), voices: require('./tts').VOICES }, appInfo: { exePath: process.env.MVS_EXE_PATH || '', mcpPath: process.env.MVS_MCP_PATH || '', version: require('../package.json').version }, env,
      upstreamHint: process.env.MVS_UPSTREAM_MSG || '',
      upstreamStatus: readUpstreamStatus(),
      exportsDir: store.exportsDir(),
      exportsDirRel: store.toRelativeDir(store.exportsDir()),
      systemProxy: process.env.MVS_SYSTEM_PROXY || '',
    });
  }

  // 记忆库（memory.db）：全量快照与条目管理
  if (a === 'memory' && req.method === 'GET') {
    return send(res, 200, require('./memory').snapshot());
  }
  if (a === 'memory' && req.method === 'DELETE' && b === 'cases' && c) {
    require('./memory').deleteCase(c);
    return send(res, 200, { ok: true });
  }
  if (a === 'memory' && req.method === 'DELETE' && b === 'variants' && c) {
    require('./memory').deleteVariant(c);
    return send(res, 200, { ok: true });
  }
  if (a === 'memory' && req.method === 'DELETE' && b === 'lessons' && c) {
    try { require('./memory').forgetLesson(decodeURIComponent(c)); } catch { require('./memory').forgetLesson(c); }
    return send(res, 200, { ok: true });
  }
  if (a === 'pool-accounts' && b && c === 'proxy-test' && req.method === 'POST') {
    try {
      const result = await upstream.testProxy(b);
      let geo = null;
      if (result && result.exit_ip) geo = await ipGeo(result.exit_ip);
      return send(res, 200, { result, geo });
    } catch (e) {
      return send(res, 502, { error: '代理检测失败：' + String(e.message || e) });
    }
  }
  if (a === 'pool-accounts' && req.method === 'GET') {
    try { return send(res, 200, { accounts: await upstream.poolAccounts() }); }
    catch (e) { return send(res, 502, { error: '读取账号池失败：' + String(e.message || e) }); }
  }
  if (a === 'upstream-log' && req.method === 'GET') {
    const files = (process.env.MVS_UPSTREAM_LOG_FILES || '').split(path.delimiter).filter(Boolean);
    const raw = files.map((f) => '===== ' + path.basename(f) + ' =====\n' + tailLines(f, 80)).join('\n');
    const text = raw ? raw.split('\n').map((ln, i) => String(i + 1).padStart(3, ' ') + ' │ ' + ln).join('\n') : '';
    return send(res, 200, { text: text || '（无日志文件）', dir: process.env.MVS_LOGS_DIR || '' });
  }
  if (a === 'logs' && b === 'open' && req.method === 'POST') {
    const dir = process.env.MVS_LOGS_DIR || '';
    if (!dir) return send(res, 400, { error: '日志目录未知（未在桌面应用中运行）' });
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    try { require('child_process').spawn(cmd, [dir], { detached: true, stdio: 'ignore' }).unref(); }
    catch (e) { return send(res, 500, { error: '打开失败：' + String(e.message || e) }); }
    return send(res, 200, { ok: true, dir });
  }
  if (a === 'mcp' && b === 'install' && req.method === 'POST') {
    const body = await readJson(req);
    const target = body && body.target;
    const exePath = process.env.MVS_EXE_PATH || '';
    const mcpPath = process.env.MVS_MCP_PATH || '';
    if (!exePath || !mcpPath) return send(res, 400, { error: '未在桌面应用中运行，无法定位程序路径' });
    const home = os.homedir();
    let file = null, label = '';
    if (target === 'claude') {
      label = 'Claude Desktop';
      file = process.platform === 'win32'
        ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
        : process.platform === 'darwin'
          ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
          : path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
    } else if (target === 'cursor') {
      label = 'Cursor';
      file = path.join(home, '.cursor', 'mcp.json');
    } else return send(res, 400, { error: '未知目标' });
    let cfg = {};
    try { const parsed = JSON.parse(fs.readFileSync(file, 'utf8')); if (parsed && typeof parsed === 'object') cfg = parsed; } catch {}
    if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object') cfg.mcpServers = {};
    cfg.mcpServers['muse-video-studio'] = { command: exePath, args: [mcpPath], env: { ELECTRON_RUN_AS_NODE: '1' } };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
    } catch (e) { return send(res, 500, { error: '写入失败：' + String(e.message || e) }); }
    return send(res, 200, { ok: true, file, label });
  }
  if (a === 'workflows' && b === 'export' && req.method === 'GET') {
    const wf = {
      kind: 'muse-video-studio-workflow', version: 1, exportedAt: new Date().toISOString(),
      name: '我的生产工作流',
      settings: { ttsVoice: db.settings.ttsVoice || null },
      agentPrompts: db.settings.agentPrompts || {},
      libraryCustom: db.libraryCustom || [],
      decisionPolicy: { reviewThreshold: 75, note: '审片门禁/回炉轮数/失败重试/经验库调用为决策引擎内置策略，随软件版本迭代；本文件承载可移植的配方层：Agent 提示词、自定义素材库、配音音色。' },
    };
    return send(res, 200, wf);
  }
  if (a === 'workflows' && b === 'import' && req.method === 'POST') {
    const body = await readJson(req);
    const wf = body && body.workflow ? body.workflow : body;
    if (!wf || wf.kind !== 'muse-video-studio-workflow') return send(res, 400, { error: '不是 Muse Video Studio 工作流文件（.json）' });
    const applied = [];
    if (wf.agentPrompts && typeof wf.agentPrompts === 'object') {
      const keys = agents.AGENT_DEFS.map((x) => x.key);
      const cur = { ...(db.settings.agentPrompts || {}) };
      for (const k of keys) {
        if (typeof wf.agentPrompts[k] === 'string' && wf.agentPrompts[k].trim()) { cur[k] = wf.agentPrompts[k].slice(0, 12000); applied.push('提示词:' + k); }
      }
      db.settings.agentPrompts = cur;
    }
    if (wf.settings && typeof wf.settings.ttsVoice === 'string' && require('./tts').VOICES.some((v) => v.id === wf.settings.ttsVoice)) { db.settings.ttsVoice = wf.settings.ttsVoice; applied.push('配音音色'); }
    if (Array.isArray(wf.libraryCustom)) {
      let n = 0;
      for (const item of wf.libraryCustom) {
        if (item && item.cat && item.item && !db.libraryCustom.some((x) => x.id === item.id)) { db.libraryCustom.push(item); n++; }
      }
      if (n) applied.push('自定义素材 ' + n + ' 条');
    }
    store.save();
    return send(res, 200, { ok: true, applied });
  }
  if (a === 'settings' && b === 'test' && req.method === 'POST') {
    return send(res, 200, await upstream.health());
  }
  if (a === 'settings' && req.method === 'POST') {
    const body = await readJson(req);
    if (typeof body.upstreamBaseUrl === 'string' && body.upstreamBaseUrl.trim()) db.settings.upstreamBaseUrl = body.upstreamBaseUrl.trim();
    if (typeof body.upstreamApiKey === 'string' && body.upstreamApiKey.trim()) db.settings.upstreamApiKey = body.upstreamApiKey.trim();
    if (typeof body.exportsDir === 'string') {
      let v = body.exportsDir.trim().slice(0, 300);
      if (v && path.isAbsolute(v)) { const rel = store.toRelativeDir(v); if (rel) v = rel; }
      db.settings.exportsDir = v;
    }
    if (typeof body.ttsVoice === 'string' && require('./tts').VOICES.some((v) => v.id === body.ttsVoice)) db.settings.ttsVoice = body.ttsVoice;
    if (body.agentPrompts && typeof body.agentPrompts === 'object') {
      const keys = agents.AGENT_DEFS.map((x) => x.key);
      const cur = { ...(db.settings.agentPrompts || {}) };
      for (const k of keys) {
        if (typeof body.agentPrompts[k] === 'string') {
          const v = body.agentPrompts[k].slice(0, 12000);
          if (v.trim()) cur[k] = v; else delete cur[k];
        }
      }
      db.settings.agentPrompts = cur;
    }
    store.save();
    return send(res, 200, { ok: true });
  }

  if (a === 'library' && req.method === 'GET') {
    return send(res, 200, agents.loadLibrary());
  }
  if (a === 'agent-defaults' && req.method === 'GET') {
    return send(res, 200, {
      agents: agents.AGENT_DEFS.map((x) => ({ key: x.key, name: x.name, desc: x.desc, def: x.def })),
      overrides: (db.settings.agentPrompts || {}),
    });
  }
  if (a === 'library' && b === 'custom' && req.method === 'POST') {
    const body = await readJson(req);
    const cats = ['skills', 'prompts', 'roles', 'moves', 'negatives', 'ffmpegSkills', 'modelSkills', 'colorSkills', 'transitions', 'titles', 'subtitleStyles'];
    if (!cats.includes(body.cat)) return send(res, 400, { error: '分类不对' });
    if (!body.item || !String(body.item.name || '').trim()) return send(res, 400, { error: '条目要有名称' });
    const id = store.uid('lib');
    db.libraryCustom = db.libraryCustom || [];
    db.libraryCustom.push({ id, cat: body.cat, item: body.item });
    store.save();
    return send(res, 200, { ok: true, id });
  }
  if (a === 'library' && b === 'custom' && c && req.method === 'PUT') {
    const body = await readJson(req);
    const rec = (db.libraryCustom || []).find((x) => x.id === c);
    if (!rec) return send(res, 404, { error: '条目不存在' });
    if (body.item && String(body.item.name || '').trim()) rec.item = body.item;
    store.save();
    return send(res, 200, { ok: true });
  }
  if (a === 'library' && b === 'custom' && c && req.method === 'DELETE') {
    db.libraryCustom = (db.libraryCustom || []).filter((x) => x.id !== c);
    store.save();
    return send(res, 200, { ok: true });
  }
  // ---------- 发布分发 ----------
  if (a === 'publish' && b === 'ai-copy' && req.method === 'POST') {
    const body = await readJson(req);
    const rec = (db.exports || []).find((x) => x.id === body.exportId);
    if (!rec) return send(res, 404, { error: '成片不存在' });
    const proj = db.projects.find((x) => x.id === rec.projectId) || { title: rec.projectTitle, aspect: '9:16', shots: [], editPlan: null };
    const pfIds = [...new Set((Array.isArray(body.platforms) ? body.platforms : []).filter((x) => publishMod.byId(x)))];
    if (!pfIds.length) return send(res, 400, { error: '先勾选要发布的平台' });
    try {
      const copies = await agents.generatePublishCopy(proj, pfIds);
      return send(res, 200, { copies });
    } catch (e) { return send(res, 502, { error: '文案生成失败：' + (e.message || e) }); }
  }
  if (a === 'publish' && b === 'accounts' && req.method === 'POST') {
    const body = await readJson(req);
    if (!publishMod.byId(body.platform)) return send(res, 400, { error: '未知平台' });
    const acc = { id: store.uid('pacc'), platform: body.platform, label: String(body.label || '账号').slice(0, 30), createdAt: Date.now() };
    db.publishAccounts.unshift(acc);
    store.save();
    return send(res, 200, acc);
  }
  if (a === 'publish' && b === 'accounts' && c && req.method === 'DELETE') {
    db.publishAccounts = (db.publishAccounts || []).filter((x) => x.id !== c);
    store.save();
    return send(res, 200, { ok: true });
  }
  if (a === 'publish' && b === 'open-window' && req.method === 'POST') {
    const body = await readJson(req);
    if (!publishMod.byId(body.platform)) return send(res, 400, { error: '未知平台' });
    db.pubWindowRequests = db.pubWindowRequests || [];
    db.pubWindowRequests.push({ platform: body.platform, account: String(body.account || 'default').slice(0, 60), at: Date.now() });
    if (db.pubWindowRequests.length > 20) db.pubWindowRequests = db.pubWindowRequests.slice(-20);
    store.save();
    return send(res, 200, { ok: true });
  }
  if (a === 'publish' && b === 'window-requests' && req.method === 'GET') {
    const list = db.pubWindowRequests || [];
    db.pubWindowRequests = [];
    store.save();
    return send(res, 200, { requests: list });
  }
  if (a === 'publish' && req.method === 'POST' && !b) {
    const body = await readJson(req);
    const rec = db.exports.find((e) => e.id === body.exportId);
    if (!rec) return send(res, 404, { error: '成片不存在' });
    // 目标：targets [{platform, account}]（多账号）；兼容旧的 platforms [平台id]（默认账号）
    let targets = [];
    if (Array.isArray(body.targets) && body.targets.length) {
      targets = body.targets.filter((t) => t && publishMod.byId(t.platform)).map((t) => ({ platform: t.platform, account: String(t.account || 'default').slice(0, 60) }));
    } else {
      targets = (Array.isArray(body.platforms) ? body.platforms : []).filter((x) => publishMod.byId(x)).map((x) => ({ platform: x, account: 'default' }));
    }
    if (!targets.length) return send(res, 400, { error: '至少选一个平台账号' });
    const proj = db.projects.find((x) => x.id === rec.projectId);
    const task = {
      id: store.uid('pub'), exportId: rec.id, file: rec.file,
      title: String(body.title || (proj && proj.editPlan && proj.editPlan.title) || rec.projectTitle || '').slice(0, 100),
      desc: String(body.desc || '').slice(0, 500),
      tags: String(body.tags || '').slice(0, 200),
      scheduledAt: Number(body.scheduledAt) || 0,
      platforms: {}, createdAt: Date.now(),
    };
    const copies = (body.copies && typeof body.copies === 'object') ? body.copies : {};
    for (const t of targets) {
      const accRec = (db.publishAccounts || []).find((x) => x.id === t.account);
      const key = t.platform + ':' + t.account;
      const cp = copies[t.platform] || {};
      task.platforms[key] = {
        platform: t.platform, account: t.account, label: accRec ? accRec.label : '默认账号', status: 'pending', note: '', at: Date.now(),
        title: String(cp.title || '').slice(0, 100), desc: String(cp.desc || '').slice(0, 800),
        tags: (Array.isArray(cp.tags) ? cp.tags : []).map((x) => String(x).replace(/^#/, '').slice(0, 30)).filter(Boolean).slice(0, 12),
      };
    }
    db.publishes.unshift(task);
    store.save();
    return send(res, 200, task);
  }
  if (a === 'publish' && b === 'pending' && req.method === 'GET') {
    const now = Date.now();
    const list = (db.publishes || []).filter((t) => (t.scheduledAt || 0) <= now && Object.values(t.platforms || {}).some((x) => x.status === 'pending'));
    return send(res, 200, { tasks: list });
  }
  if (a === 'publish' && b && req.method === 'DELETE') {
    db.publishes = (db.publishes || []).filter((t) => t.id !== b);
    store.save();
    return send(res, 200, { ok: true });
  }
  if (a === 'publish' && b && c === 'platform' && d && req.method === 'POST') {
    const task = (db.publishes || []).find((t) => t.id === b);
    if (!task) return send(res, 404, { error: '任务不存在' });
    const pf = d;
    if (!task.platforms[pf]) return send(res, 404, { error: '该任务没有这个平台' });
    const body = await readJson(req);
    if (body.action === 'retry') task.platforms[pf] = { ...task.platforms[pf], status: 'pending', note: '', at: Date.now() };
    else {
      const prevStatus = task.platforms[pf].status;
      const wasDone = prevStatus === 'done';
      if ((prevStatus === 'pending' || prevStatus === 'uploading') && ['done', '待手动', '需登录', 'failed'].includes(String(body.status || ''))) {
        require('./insights').recordPublish(task.platforms[pf].platform || pf.split(':')[0], String(body.status));
      }
      task.platforms[pf].status = String(body.status || task.platforms[pf].status).slice(0, 40);
      task.platforms[pf].note = String(body.note || '').slice(0, 300);
      task.platforms[pf].at = Date.now();
      if (task.platforms[pf].status === 'done' && !wasDone) require('./usage').bump({ publishes: 1 });
    }
    store.save();
    return send(res, 200, { ok: true });
  }

  if (a === 'batch' && req.method === 'POST' && !b) {
    const body = await readJson(req);
    const lines = (Array.isArray(body.lines) ? body.lines : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 50);
    if (!lines.length) return send(res, 400, { error: '先粘贴主题，一行一个' });
    const rec = {
      id: store.uid('batch'), createdAt: Date.now(), status: 'running',
      skillId: body.skillId || null, aspect: ['9:16', '16:9', '1:1'].includes(body.aspect) ? body.aspect : '9:16',
      tts: !!body.tts,
      items: lines.map((t) => ({ id: store.uid('bit'), title: t.slice(0, 200), status: 'pending', projectId: null, exportFile: null, error: null })),
    };
    db.batches = db.batches || [];
    db.batches.unshift(rec);
    db.batches = db.batches.slice(0, 20);
    store.save();
    batch.start(rec.id);
    return send(res, 200, { ok: true, batch: rec });
  }
  if (a === 'batch' && b && c === 'cancel' && req.method === 'POST') {
    const rec = (db.batches || []).find((x) => x.id === b);
    if (!rec) return send(res, 404, { error: '批次不存在' });
    rec.status = 'cancelled';
    store.save();
    return send(res, 200, { ok: true });
  }
  if (a === 'batch' && b && req.method === 'DELETE') {
    const rec = (db.batches || []).find((x) => x.id === b);
    if (!rec) return send(res, 404, { error: '批次不存在' });
    if (rec.status === 'running') return send(res, 400, { error: '批次进行中，先取消再删除' });
    db.batches = db.batches.filter((x) => x.id !== b);
    store.save();
    return send(res, 200, { ok: true });
  }
  if (a === 'agents' && b === 'polish' && req.method === 'POST') {
    const body = await readJson(req);
    if (!body.text || !String(body.text).trim()) return send(res, 400, { error: '先写点描述' });
    try {
      const prompt = await agents.polishPrompt(String(body.text), body.aspect, body.duration);
      return send(res, 200, { prompt });
    } catch (err) {
      return send(res, 500, { error: String(err.message || err) });
    }
  }

  if (a === 'exports' && b && c === 'tool' && req.method === 'POST') {
    const rec = db.exports.find((e) => e.id === b);
    if (!rec) return send(res, 404, { error: '成片不存在' });
    const body = await readJson(req);
    try {
      const out = await edit.exportTool(rec, String(body.tool || ''), body.params || {});
      const labels = { thumbnail: '封面', loudnorm: '响度标准化', compress: '压缩版', trim: '裁剪', speed: '变速', flip: '翻转', rotate: '旋转', aspect: '转画幅', gif: 'GIF', audio: '音频', watermark: '水印', custom: '自定义', covertitle: '大字封面' };
      const toolLabel = labels[body.tool] || (String(body.tool).startsWith('grade-') ? '调色-' + String(body.tool).slice(6) : body.tool);
      const derived = {
        id: store.uid('exp'), projectId: rec.projectId,
        projectTitle: rec.projectTitle + '（' + toolLabel + '）',
        createdAt: Date.now(), file: out.file, srtFile: null, coverFile: null, derivedFrom: rec.id,
      };
      db.exports.unshift(derived); store.save();
      return send(res, 200, derived);
    } catch (err) {
      return send(res, 500, { error: String(err.message || err) });
    }
  }

  if (a === 'projects' && req.method === 'POST' && !b) {
    const body = await readJson(req);
    const p = {
      id: store.uid('proj'), title: (body.title || '未命名短剧').slice(0, 80),
      aspect: ['9:16', '16:9', '1:1'].includes(body.aspect) ? body.aspect : '9:16',
      bgmFile: null, createdAt: Date.now(), shots: [], transition: 'fade',
    };
    db.projects.unshift(p); store.save();
    return send(res, 201, p);
  }

  if (a === 'projects' && b) {
    const project = db.projects.find((p) => p.id === b);
    if (!project) return send(res, 404, { error: '项目不存在' });

    if (req.method === 'DELETE' && !c) {
      db.projects = db.projects.filter((p) => p.id !== b); store.save();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'PATCH' && !c) {
      const body = await readJson(req);
      if (body.title) project.title = String(body.title).slice(0, 80);
      if (['9:16', '16:9', '1:1'].includes(body.aspect)) project.aspect = body.aspect;
      if ('bgmFile' in body) project.bgmFile = body.bgmFile || null;
      store.save();
      return send(res, 200, project);
    }
    if (c === 'refs' && req.method === 'POST') {
      const ext = (req.headers['x-file-ext'] || '').toLowerCase();
      const imgExts = ['.jpg', '.jpeg', '.png', '.webp'];
      const vidExts = ['.mp4', '.mov', '.webm'];
      if (!imgExts.includes(ext) && !vidExts.includes(ext)) return send(res, 400, { error: '参考素材只支持图片（jpg/png/webp）或视频（mp4/mov/webm）' });
      const buf = await readBody(req, 200 * 1024 * 1024);
      const isVideo = vidExts.includes(ext);
      const name = 'ref_' + project.id + '_' + store.uid('r') + ext;
      const filePath = path.join(store.DATA_DIR, 'media', name);
      fs.writeFileSync(filePath, buf);
      const entry = { id: store.uid('ref'), file: name, kind: isVideo ? 'video' : 'image', frameFile: null, createdAt: Date.now() };
      if (isVideo) {
        const frameName = name.replace(/\.[^.]+$/, '_frame.jpg');
        try { await edit.extractFrame(filePath, path.join(store.DATA_DIR, 'media', frameName), 0.5); entry.frameFile = frameName; }
        catch { entry.frameFile = null; }
      }
      project.refs = project.refs || [];
      project.refs.push(entry);
      store.save();
      return send(res, 200, { ok: true, ref: entry, refs: project.refs });
    }
    if (c === 'refs' && d && req.method === 'DELETE') {
      project.refs = project.refs || [];
      const entry = project.refs.find((x) => x.id === d);
      if (entry) {
        for (const f of [entry.file, entry.frameFile]) if (f) { try { fs.unlinkSync(path.join(store.DATA_DIR, 'media', f)); } catch {} }
        project.refs = project.refs.filter((x) => x.id !== d);
      }
      store.save();
      return send(res, 200, { ok: true, refs: project.refs });
    }
    if (c === 'bgm' && req.method === 'POST') {
      const ext = (req.headers['x-file-ext'] || '.mp3').toLowerCase();
      if (!['.mp3', '.wav', '.m4a', '.ogg'].includes(ext)) return send(res, 400, { error: 'BGM 只支持 mp3/wav/m4a/ogg' });
      const buf = await readBody(req, 60 * 1024 * 1024);
      const name = project.id + '_bgm' + ext;
      fs.writeFileSync(path.join(store.DATA_DIR, 'uploads', name), buf);
      project.bgmFile = name; store.save();
      return send(res, 200, { ok: true, bgmFile: name });
    }
    if (c === 'ai-optimize' && req.method === 'POST') {
      const project = db.projects.find((x) => x.id === b);
      if (!project) return send(res, 404, { error: '项目不存在' });
      try {
        const vb = (project.agentLog && project.agentLog[0] && project.agentLog[0].visualBible) || '';
        const n = await agents.optimizePrompts(project, vb);
        store.save();
        return send(res, 200, { ok: true, count: n });
      } catch (e) { return send(res, 502, { error: '提示词优化失败：' + String(e.message || e) }); }
    }
    if (c === 'smart-run' && req.method === 'POST') {
      const project = db.projects.find((x) => x.id === b);
      if (!project) return send(res, 404, { error: '项目不存在' });
      const body = await readJson(req);
      const director = require('./director');
      const started = director.startSmart(b, {
        idea: body.idea || project.title,
        skillId: body.skillId || null,
        exportAfter: body.exportAfter !== false,
      });
      return send(res, 200, { ok: true, started });
    }
    if (c === 'tts' && req.method === 'POST') {
      const body = await readJson(req);
      project.tts = !!body.enabled;
      store.save();
      return send(res, 200, { ok: true, tts: project.tts });
    }
    if (c === 'transition' && req.method === 'POST') {
      const body = await readJson(req);
      project.transition = ['fade', 'fadeblack'].includes(body.value) ? body.value : '';
      store.save();
      return send(res, 200, { ok: true, transition: project.transition });
    }
    if (c === 'generate-all' && req.method === 'POST') {
      let n = 0;
      for (const s of project.shots) {
        if (s.status !== 'done' && s.prompt) { s.status = 'queued'; queue.enqueue(s.id); n++; }
      }
      store.save();
      return send(res, 200, { ok: true, queued: n });
    }
    if (c === 'export' && req.method === 'POST') {
      try {
        const result = await edit.exportProject(project, config.edit);
        const rec = { id: store.uid('exp'), projectId: project.id, projectTitle: project.title, createdAt: Date.now(), ...result };
        db.exports.unshift(rec); store.save();
        return send(res, 200, rec);
      } catch (err) {
        return send(res, 500, { error: String(err.message || err) });
      }
    }
    if (c === 'ai-edit-plan' && req.method === 'POST') {
      try {
        const plan = await agents.editPlan(project);
        project.editPlan = plan;
        store.save();
        return send(res, 200, { ok: true, editPlan: plan });
      } catch (err) {
        return send(res, 500, { error: '剪辑 Agent 失败：' + String(err.message || err) });
      }
    }
    if (c === 'ai-review' && req.method === 'POST') {
      const shots = project.shots.filter((s) => s.prompt);
      if (!shots.length) return send(res, 400, { error: '项目里还没有带提示词的镜头' });
      try {
        const outline = (project.agentLog && project.agentLog[0] && project.agentLog[0].outline) || project.title;
        const review = await agents.reviewStoryboard(outline, shots);
        return send(res, 200, { ok: true, review });
      } catch (err) {
        return send(res, 500, { error: '审片失败：' + String(err.message || err) });
      }
    }
    if (c === 'ai-storyboard' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body.idea || !String(body.idea).trim()) return send(res, 400, { error: '先写一句话想法' });
      try {
        project.agentProgress = { stage: '编剧 Agent 扩写大纲中…', startedAt: Date.now(), at: Date.now() };
        store.save();
        const result = await agents.generateStoryboard(project, String(body.idea).slice(0, 500), body.skillId || null, (stage) => {
          project.agentProgress = { stage, startedAt: (project.agentProgress && project.agentProgress.startedAt) || Date.now(), at: Date.now() };
          store.save();
        });
        const created = result.shots.map((s) => {
          const shot = {
            id: store.uid('shot'), prompt: s.prompt, caption: s.caption, kind: s.kind,
            duration: s.duration, holdSec: s.holdSec, refShotId: null,
            status: 'idle', progress: 0, mediaFile: null, error: null, upstreamTaskId: null, updatedAt: Date.now(),
          };
          project.shots.push(shot);
          return shot;
        });
        project.agentLog = project.agentLog || [];
        project.agentLog.unshift({ at: Date.now(), idea: String(body.idea).slice(0, 200), skillName: result.skillName, outline: result.outline, visualBible: result.visualBible, shotsCreated: created.length });
        project.agentLog = project.agentLog.slice(0, 5);
        store.save();
        project.agentProgress = { stage: '审片 Agent 把关中…', startedAt: (project.agentProgress && project.agentProgress.startedAt) || Date.now(), at: Date.now() };
        store.save();
        let review = null;
        try { review = await agents.reviewStoryboard(result.outline, created); } catch {}
        if (review) {
          project.agentLog[0].review = review;
          store.save();
        }
        project.agentProgress = null;
        store.save();
        return send(res, 200, { ok: true, outline: result.outline, visualBible: result.visualBible, shots: created, review });
      } catch (err) {
        project.agentProgress = null;
        store.save();
        return send(res, 500, { error: 'AI 分镜失败：' + String(err.message || err) });
      }
    }
    if (c === 'shots' && req.method === 'POST' && !d) {
      const body = await readJson(req);
      const shot = {
        id: store.uid('shot'),
        prompt: String(body.prompt || '').slice(0, 2000),
        caption: String(body.caption || '').slice(0, 200),
        kind: body.kind === 'image' ? 'image' : 'video',
        duration: [5, 6, 8, 10].includes(body.duration) ? body.duration : 5,
        holdSec: Math.min(30, Math.max(1, body.holdSec || 4)),
        refShotId: body.refShotId || null,
        status: 'idle', progress: 0, mediaFile: null, error: null,
        upstreamTaskId: null, updatedAt: Date.now(),
      };
      project.shots.push(shot); store.save();
      return send(res, 201, shot);
    }
    if (c === 'shots' && d) {
      const idx = project.shots.findIndex((s) => s.id === d);
      if (idx < 0) return send(res, 404, { error: '镜头不存在' });
      const shot = project.shots[idx];
      if (req.method === 'DELETE' && !e) {
        project.shots.splice(idx, 1); store.save();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'PATCH' && !e) {
        const body = await readJson(req);
        if (typeof body.prompt === 'string') shot.prompt = body.prompt.slice(0, 2000);
        if (typeof body.caption === 'string') shot.caption = body.caption.slice(0, 200);
        if (body.kind === 'image' || body.kind === 'video') shot.kind = body.kind;
        if ([5, 6, 8, 10].includes(body.duration)) shot.duration = body.duration;
        if (body.holdSec) shot.holdSec = Math.min(30, Math.max(1, body.holdSec));
        if ('refShotId' in body) shot.refShotId = body.refShotId || null;
        store.save();
        return send(res, 200, shot);
      }
      if (e === 'move' && req.method === 'POST') {
        const body = await readJson(req);
        const j = idx + (body.dir === -1 ? -1 : 1);
        if (j < 0 || j >= project.shots.length) return send(res, 400, { error: '已经到头了' });
        [project.shots[idx], project.shots[j]] = [project.shots[j], project.shots[idx]];
        store.save();
        return send(res, 200, { ok: true });
      }
    }
    return send(res, 404, { error: '接口不存在' });
  }

  if (a === 'shots' && b) {
    if (c === 'generate' && req.method === 'POST') {
      let found = null;
      for (const p of db.projects) { const s = p.shots.find((x) => x.id === b); if (s) found = s; }
      if (!found) return send(res, 404, { error: '镜头不存在' });
      if (!found.prompt) return send(res, 400, { error: '镜头还没有提示词' });
      found.status = 'queued'; store.save();
      queue.enqueue(b);
      return send(res, 200, { ok: true });
    }
    if (c === 'upload' && req.method === 'POST') {
      const ext = (req.headers['x-file-ext'] || '').toLowerCase();
      if (!['.mp4', '.mov', '.webm', '.webp', '.png', '.jpg', '.jpeg'].includes(ext)) {
        return send(res, 400, { error: '只支持 mp4/mov/webm/webp/png/jpg' });
      }
      let found = null;
      for (const p of db.projects) { const s = p.shots.find((x) => x.id === b); if (s) found = s; }
      if (!found) return send(res, 404, { error: '镜头不存在' });
      const buf = await readBody(req, 200 * 1024 * 1024);
      const name = b + ext;
      fs.writeFileSync(path.join(store.DATA_DIR, 'media', name), buf);
      found.mediaFile = name; found.status = 'done'; found.error = null;
      store.save();
      return send(res, 200, { ok: true, mediaFile: name });
    }
  }
  return send(res, 404, { error: '接口不存在' });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'api') return await handleApi(req, res, ['', ...parts]);
    if (parts[0] === 'media' && parts[1]) return sendFile(res, path.join(store.DATA_DIR, 'media', path.basename(parts[1])));
    if (parts[0] === 'exports' && parts[1]) return sendFile(res, path.join(store.exportsDir(), path.basename(parts[1])));
    const rel = parts.length ? parts.join('/') : 'index.html';
    const filePath = path.join(WEB_DIR, rel);
    if (!filePath.startsWith(WEB_DIR)) return send(res, 403, 'forbidden');
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return sendFile(res, filePath);
    return sendFile(res, path.join(WEB_DIR, 'index.html'));
  } catch (err) {
    return send(res, 500, { error: String(err.message || err) });
  }
});

store.load();
queue.recoverStale();
server.listen(config.port, '127.0.0.1', () => {
  fs.writeFileSync(path.join(store.DATA_DIR, 'server.pid'), String(process.pid));
  console.log('');
  console.log('  Muse Video Studio 已启动');
  console.log('  平台地址（复制到 Chromium 里打开）：http://127.0.0.1:' + config.port);
  console.log('  上游 muse2api 面板：' + store.load().settings.upstreamBaseUrl + '/admin');
  console.log('  停止：运行 stop.bat / stop.sh，或直接关掉这个窗口');
  console.log('');
});
