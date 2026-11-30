'use strict';
// 批量生产：一次提交多个主题（一行一个），流水线逐条自动跑完——
// 建项目 → 编剧/美术/分镜 → 全部镜头生成 → 剪辑方案 → 一键成片。
// 引擎侧对话与生成共用一个浏览器、全局串行，所以批量也是逐条串行，适合挂机批量出片。
const fs = require('fs');
const path = require('path');
const store = require('./store');
const agents = require('./agents');
const queue = require('./queue');
const edit = require('./edit');

const ROOT = path.join(__dirname, '..');
function editCfg() {
  let cfg = { bgmVolume: 0.18, fps: 30, subtitleFontSize: 54, videoBitrate: '8M' };
  try {
    const p = fs.existsSync(path.join(ROOT, 'config.json')) ? path.join(ROOT, 'config.json') : path.join(ROOT, 'config.example.json');
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    cfg = { ...cfg, ...(parsed.edit || {}) };
  } catch {}
  return cfg;
}

let running = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getBatch(id) { return (store.load().batches || []).find((b) => b.id === id); }
function setBatch(id, patch) { const b = getBatch(id); if (b) { Object.assign(b, patch); store.save(); } }
function setItem(batchId, itemId, patch) {
  const b = getBatch(batchId); if (!b) return;
  const it = b.items.find((i) => i.id === itemId);
  if (it) { Object.assign(it, patch); store.save(); }
}

async function waitShots(projectId, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const p = (store.load().projects || []).find((x) => x.id === projectId);
    if (!p) throw new Error('项目不见了');
    const active = p.shots.filter((s) => s.status === 'queued' || s.status === 'generating');
    if (!active.length) return { done: p.shots.filter((s) => s.status === 'done').length, total: p.shots.length, project: p };
    await sleep(5000);
  }
  throw new Error('镜头生成超时（45 分钟）');
}

async function runBatch(batchId) {
  if (running) return;
  running = true;
  try {
    const batch = getBatch(batchId);
    if (!batch) return;
    for (const item of batch.items) {
      const b = getBatch(batchId);
      if (!b || b.status === 'cancelled') { setBatch(batchId, { status: 'cancelled', finishedAt: Date.now() }); return; }
      if (item.status === 'done') continue;
      try {
        setItem(batchId, item.id, { status: '分镜中', error: null, at: Date.now() });
        const db = store.load();
        const project = {
          id: store.uid('proj'), title: String(item.title || '批量视频').slice(0, 40),
          aspect: batch.aspect || '9:16', bgmFile: null, createdAt: Date.now(),
          shots: [], agentLog: [], agentProgress: null, editPlan: null, transition: 'fade',
        };
        db.projects.unshift(project);
        store.save();
        setItem(batchId, item.id, { projectId: project.id });

        const result = await agents.generateStoryboard(project, item.title, batch.skillId || null, null);
        for (const s of result.shots) {
          project.shots.push({
            id: store.uid('shot'), prompt: s.prompt, caption: s.caption, kind: s.kind,
            duration: s.duration, holdSec: s.holdSec, refShotId: null,
            status: 'idle', progress: 0, mediaFile: null, error: null, upstreamTaskId: null, updatedAt: Date.now(),
          });
        }
        project.agentLog.unshift({ at: Date.now(), idea: String(item.title).slice(0, 200), skillName: result.skillName, outline: result.outline, visualBible: result.visualBible, shotsCreated: result.shots.length });
        store.save();

        setItem(batchId, item.id, { status: '生成中', at: Date.now() });
        for (const s of project.shots) { if (s.prompt) { s.status = 'queued'; queue.enqueue(s.id); } }
        store.save();
        const res = await waitShots(project.id, 45 * 60 * 1000);
        if (!res.done) throw new Error('全部镜头生成失败（看项目里的镜头报错）');

        setItem(batchId, item.id, { status: '成片中', at: Date.now() });
        try { project.editPlan = await agents.editPlan(res.project); store.save(); } catch {}
        const out = await edit.exportProject(res.project, editCfg());
        const rec = { id: store.uid('exp'), projectId: project.id, projectTitle: project.title, createdAt: Date.now(), ...out };
        store.load().exports.unshift(rec);
        store.save();
        setItem(batchId, item.id, { status: 'done', exportFile: out.file, doneShots: res.done, totalShots: res.total, at: Date.now() });
      } catch (e) {
        setItem(batchId, item.id, { status: 'failed', error: String(e.message || e).slice(0, 300), at: Date.now() });
      }
    }
    setBatch(batchId, { status: 'finished', finishedAt: Date.now() });
  } finally {
    running = false;
  }
}

function start(batchId) { runBatch(batchId).catch(() => {}); }
function isRunning() { return running; }

module.exports = { start, isRunning };
