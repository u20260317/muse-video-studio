'use strict';
// 批量生产：一次提交多个主题（一行一个），流水线逐条自动跑完——
// 建项目 → 编剧/美术/分镜 → 全部镜头生成 → 剪辑方案 → 一键成片。
// 引擎侧对话与生成共用一个浏览器、全局串行，所以批量也是逐条串行，适合挂机批量出片。
const fs = require('fs');
const path = require('path');
const store = require('./store');
const director = require('./director');

const ROOT = path.join(__dirname, '..');
function editCfg() {
  let cfg = { bgmVolume: 0.18, fps: 30, subtitleFontSize: 54, videoBitrate: '8M', loudnorm: true, encoder: 'auto' };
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
        setItem(batchId, item.id, { status: '智能生产中', error: null, note: null, at: Date.now() });
        const db = store.load();
        const project = {
          id: store.uid('proj'), title: String(item.title || '批量视频').slice(0, 40),
          aspect: batch.aspect || '9:16', bgmFile: null, createdAt: Date.now(),
          shots: [], agentLog: [], agentProgress: null, editPlan: null, transition: 'fade', decisions: [], tts: !!batch.tts, refs: [],
        };
        db.projects.unshift(project);
        store.save();
        setItem(batchId, item.id, { projectId: project.id });
        // 决策引擎全程托管：策划选包（未指定时）→ 分镜 → 审片回炉 → 提示词优化 → 生成自适应 → 剪辑 → 成片
        const r = await director.runSmartProject(project.id, {
          idea: item.title, skillId: batch.skillId || null, exportAfter: true,
          onNote: (t) => setItem(batchId, item.id, { note: t }),
        });
        const proj = (store.load().projects || []).find((x) => x.id === project.id);
        const doneN = proj ? proj.shots.filter((x) => x.status === 'done').length : 0;
        setItem(batchId, item.id, { status: 'done', exportFile: r.exported ? r.exported.file : null, doneShots: doneN, totalShots: proj ? proj.shots.length : 0, at: Date.now() });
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
