'use strict';
// 生成队列：串行处理（单账号现实），提交上游 -> 轮询 -> 下载结果到 data/media
const fs = require('fs');
const path = require('path');
const store = require('./store');
const upstream = require('./upstream');

const POLL_MS = 5000;
const VIDEO_TIMEOUT_MS = 15 * 60 * 1000;
const IMAGE_TIMEOUT_MS = 8 * 60 * 1000;

let running = false;
const pending = []; // shotId 队列

function findShot(shotId) {
  const db = store.load();
  for (const p of db.projects) {
    const s = p.shots.find((x) => x.id === shotId);
    if (s) return { project: p, shot: s };
  }
  return null;
}

function setShot(shotId, patch) {
  const found = findShot(shotId);
  if (!found) return;
  Object.assign(found.shot, patch);
  store.save();
}

function enqueue(shotId) {
  if (!pending.includes(shotId)) pending.push(shotId);
  pump();
}

async function pump() {
  if (running) return;
  const shotId = pending.shift();
  if (!shotId) return;
  running = true;
  try {
    await processShot(shotId);
  } catch (e) {
    setShot(shotId, { status: 'failed', error: String(e.message || e), updatedAt: Date.now() });
    require('./usage').bump({ genFailed: 1 });
  } finally {
    running = false;
    pump();
  }
}

async function processShot(shotId) {
  const found = findShot(shotId);
  if (!found) return;
  const { project, shot } = found;
  setShot(shotId, { status: 'generating', error: null, progress: 0, updatedAt: Date.now() });

  const refs = [];
  // 项目参考素材（人脸/建模图/产品/参考视频首帧）：每镜生成都带上，锚定主体
  for (const r of (project.refs || [])) {
    const f = r.frameFile || r.file;
    if (!f) continue;
    const p = path.join(store.DATA_DIR, 'media', f);
    if (fs.existsSync(p)) {
      const ext = path.extname(p).slice(1).toLowerCase();
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
      refs.push('data:' + mime + ';base64,' + fs.readFileSync(p).toString('base64'));
    }
    if (refs.length >= 4) break;
  }
  if (shot.refShotId) {
    const ref = findShot(shot.refShotId);
    if (ref && ref.shot.mediaFile) {
      const p = path.join(store.DATA_DIR, 'media', ref.shot.mediaFile);
      if (fs.existsSync(p)) {
        const ext = path.extname(p).slice(1).toLowerCase();
        const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
        refs.push('data:' + mime + ';base64,' + fs.readFileSync(p).toString('base64'));
      }
    }
  }

  const started = Date.now();
  if (shot.kind === 'image') {
    const taskId = await upstream.createImageTask({ prompt: shot.promptOptimized || shot.prompt, size: project.aspect, refDataUrls: refs });
    setShot(shotId, { upstreamTaskId: taskId });
    while (Date.now() - started < IMAGE_TIMEOUT_MS) {
      await sleep(POLL_MS);
      const st = await upstream.pollImageTask(taskId);
      if (st.status === 'completed' || st.status === 'succeeded') {
        const url = (st.data && st.data[0] && st.data[0].url) || st.url || (st.result && st.result.url);
        if (!url) throw new Error('图片任务完成但没有结果 URL');
        const file = shotId + '.webp';
        await upstream.downloadMedia(url, path.join(store.DATA_DIR, 'media', file));
        setShot(shotId, { status: 'done', mediaFile: file, progress: 100, updatedAt: Date.now() });
        require('./usage').bump({ images: 1 });
        return;
      }
      if (st.status === 'failed') throw new Error('上游图片生成失败：' + JSON.stringify(st.error || st).slice(0, 300));
    }
    throw new Error('图片生成超时（8 分钟）');
  }

  // 视频
  const taskId = await upstream.createVideo({
    prompt: shot.promptOptimized || shot.prompt,
    duration: shot.duration || 5,
    size: project.aspect,
    refDataUrls: refs,
  });
  setShot(shotId, { upstreamTaskId: taskId });
  while (Date.now() - started < VIDEO_TIMEOUT_MS) {
    await sleep(POLL_MS);
    const st = await upstream.pollVideo(taskId);
    if (typeof st.progress === 'number') setShot(shotId, { progress: st.progress });
    if (st.status === 'succeeded' || st.status === 'completed') {
      const url = st.result && st.result.url;
      if (!url) throw new Error('视频任务完成但没有 result.url');
      const file = shotId + '.mp4';
      await upstream.downloadMedia(url, path.join(store.DATA_DIR, 'media', file));
      setShot(shotId, { status: 'done', mediaFile: file, progress: 100, updatedAt: Date.now() });
      require('./usage').bump({ videos: 1 });
      return;
    }
    if (st.status === 'failed') throw new Error('上游视频生成失败：' + JSON.stringify(st.error || st).slice(0, 300));
  }
  throw new Error('视频生成超时（15 分钟），可到上游面板确认任务状态后重试下载');
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// 进程重启后，把遗留的 generating 状态复位为 failed，避免界面假死
function recoverStale() {
  const db = store.load();
  let changed = false;
  for (const p of db.projects) {
    for (const s of p.shots) {
      if (s.status === 'generating' || s.status === 'queued') {
        s.status = 'failed';
        s.error = '服务重启，任务中断，请重新生成';
        changed = true;
      }
    }
  }
  if (changed) store.save();
}

module.exports = { enqueue, recoverStale };
