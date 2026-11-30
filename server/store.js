'use strict';
// 极简 JSON 持久化：单文件 data/db.json，内存缓存 + 防抖落盘。单机单用户场景足够。
const fs = require('fs');
const path = require('path');

// 桌面版（Electron）会通过 MVS_DATA_DIR 把数据目录指到 userData（可写），脚本版默认用项目内 data/
const DATA_DIR = process.env.MVS_DATA_DIR || path.join(__dirname, '..', 'data');
// 程序根目录（exe 所在目录）：所有路径运行时相对它现算，不写死绝对路径，整个文件夹搬到任何盘/系统都能用
const APP_ROOT = process.env.MVS_APP_ROOT || path.dirname(process.env.MVS_EXE_PATH || process.execPath);
function resolveDirSetting(d) { return path.isAbsolute(d) ? d : path.join(APP_ROOT, d); }
function toRelativeDir(abs) {
  try {
    const rel = path.relative(APP_ROOT, abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : '';
  } catch { return ''; }
}
const DB_FILE = path.join(DATA_DIR, 'db.json');

function defaultDb() {
  return {
    settings: {
      upstreamBaseUrl: 'http://127.0.0.1:18610',
      upstreamApiKey: '',
    },
    projects: [], // {id,title,aspect,bgmFile,createdAt,shots:[shot]}
    exports: [],  // {id,projectId,file,srtFile,createdAt,shotsUsed}
    batches: [],        // 批量生产任务 {id,skillId,aspect,status,items:[{id,title,status,projectId,exportFile,error}]}
    libraryCustom: [],  // 用户自定义素材库条目 {id, cat, item}
    libraryHidden: [],  // 预留：被隐藏的内置条目 key（cat#id或name）
    publishes: [],      // 发布任务 {id,exportId,file,title,desc,tags,platforms:{pf:{status,note,at}},createdAt}
    publishAccounts: [], // 发布账号 {id,platform,label,createdAt}（每平台可多账号，各自独立登录窗）
    pubWindowRequests: [], // 待主进程处理的打开窗口请求 {platform,account,at}
  };
}

let db = null;
let saveTimer = null;

function load() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const sub of ['media', 'exports', 'uploads', 'tmp']) {
    fs.mkdirSync(path.join(DATA_DIR, sub), { recursive: true });
  }
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!db.projects) db = defaultDb();
    if (!db.batches) db.batches = [];
    if (!db.exports) db.exports = [];
    if (!db.libraryCustom) db.libraryCustom = [];
    if (!db.libraryHidden) db.libraryHidden = [];
    if (!db.publishes) db.publishes = [];
    if (!db.publishAccounts) db.publishAccounts = [];
    if (!db.pubWindowRequests) db.pubWindowRequests = [];
    if (!db.runHistory) db.runHistory = [];
    if (!db.publishHistory) db.publishHistory = [];
    for (const pr of db.projects || []) if (!pr.refs) pr.refs = [];
  } catch {
    db = defaultDb();
    persist();
  }
  return db;
}

function persist() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; try { persist(); } catch {} }, 150);
}

function uid(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function exportsDir() {
  load();
  const d = db && db.settings && typeof db.settings.exportsDir === 'string' ? db.settings.exportsDir.trim() : '';
  const dir = d ? resolveDirSetting(d) : path.join(DATA_DIR, 'exports');
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}

module.exports = { load, save, uid, DATA_DIR, exportsDir, APP_ROOT, toRelativeDir };
