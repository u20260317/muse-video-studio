'use strict';
/* 片段级指纹缓存（v0.14.0）。
 *
 * 归一化片段（normalizeShot / makeEndCard 的产物）按内容指纹缓存：
 *   key = sha256(源文件内容 hash + 画幅/帧率 + 编码器与质量档 + 镜头类型/时长…)
 * 重导时指纹未变的片段直接复用缓存文件，不再跑 ffmpeg。
 * 典型收益：改字幕、改调色、换 BGM 这类只影响拼接后阶段的重导，片段全部命中；
 * 只换了某个镜头的素材，也只有那个片段重做。
 *
 * 存储：<DATA_DIR>/cache/segments/<key>.mp4 + <key>.json（记 duration）。
 * 上限：默认 2048MB（环境变量 MVS_SEG_CACHE_MAX_MB 可调），超限按 mtime 最旧先删（LRU 近似）。
 * 命中时刷新 mtime，让常用片段不被误删。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

function cacheDir() {
  const d = path.join(store.DATA_DIR, 'cache', 'segments');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function maxBytes() {
  const mb = parseInt(process.env.MVS_SEG_CACHE_MAX_MB || '2048', 10);
  return (isNaN(mb) || mb <= 0 ? 2048 : mb) * 1024 * 1024;
}

function fileHash(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

/* 指纹：parts 是普通对象，JSON 序列化后 sha256 取前 32 位。调用方负责把
 * 一切影响产物的参数都塞进来（源 hash、画幅、帧率、编码器、质量、文本…）。 */
function keyFor(parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

function entryPaths(key) {
  const d = cacheDir();
  return { bin: path.join(d, key + '.mp4'), meta: path.join(d, key + '.json') };
}

function get(key) {
  const { bin, meta } = entryPaths(key);
  if (!fs.existsSync(bin) || !fs.existsSync(meta)) return null;
  try {
    const m = JSON.parse(fs.readFileSync(meta, 'utf8'));
    const now = new Date();
    fs.utimesSync(bin, now, now); // 刷新 mtime，LRU 淘汰时优先留常用片段
    return { file: bin, duration: m.duration };
  } catch { return null; }
}

function put(key, srcFile, duration) {
  const { bin, meta } = entryPaths(key);
  const tmp = bin + '.tmp' + process.pid;
  fs.copyFileSync(srcFile, tmp);
  fs.renameSync(tmp, bin);
  fs.writeFileSync(meta, JSON.stringify({ duration, at: Date.now() }), 'utf8');
  prune();
}

function prune() {
  try {
    const d = cacheDir();
    const files = fs.readdirSync(d).filter((f) => f.endsWith('.mp4')).map((f) => {
      const p = path.join(d, f);
      const st = fs.statSync(p);
      return { p, key: f.slice(0, -4), size: st.size, mtime: st.mtimeMs };
    });
    let total = files.reduce((a, f) => a + f.size, 0);
    const max = maxBytes();
    files.sort((a, b) => a.mtime - b.mtime);
    for (const f of files) {
      if (total <= max) break;
      try { fs.unlinkSync(f.p); fs.unlinkSync(path.join(d, f.key + '.json')); } catch {}
      total -= f.size;
    }
  } catch {}
}

function stats() {
  try {
    const d = cacheDir();
    const files = fs.readdirSync(d).filter((f) => f.endsWith('.mp4'));
    let total = 0;
    for (const f of files) total += fs.statSync(path.join(d, f)).size;
    return { entries: files.length, bytes: total, maxBytes: maxBytes() };
  } catch { return { entries: 0, bytes: 0, maxBytes: maxBytes() }; }
}

module.exports = { cacheDir, keyFor, fileHash, get, put, prune, stats, maxBytes };
