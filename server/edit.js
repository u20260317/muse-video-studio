'use strict';
// FFmpeg 自动剪辑管线：
//   每个镜头 -> 归一化片段（统一画幅/帧率/编码，图片镜头做缓慢推近 zoompan，补静音音轨）
//   -> concat 拼接 -> 烧录字幕（libass）-> 可选 BGM 混音 -> 导出 MP4 + 同名 .srt
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const store = require('./store');

// 二进制解析顺序：环境变量 > 应用内置 bin（随包分发，免安装）> 系统 PATH
function bundledBin(name) {
  const exe = process.platform === 'win32' ? name + '.exe' : name;
  const key = process.platform + '-' + process.arch;
  const candidates = [];
  if (process.env.MVS_BIN_DIR) candidates.push(path.join(process.env.MVS_BIN_DIR, exe));
  candidates.push(path.join(__dirname, '..', 'bin', key, exe));
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', exe));
  for (const c of candidates) { if (c && fs.existsSync(c)) return c; }
  return null;
}
const FFMPEG = process.env.FFMPEG_PATH || bundledBin('ffmpeg') || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || bundledBin('ffprobe') || 'ffprobe';

function run(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs || 10 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(bin + ' 失败：' + String(stderr || err.message).slice(-800)));
      else resolve({ stdout, stderr });
    });
  });
}

async function probe(file) {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], 30000);
  const info = JSON.parse(stdout);
  const dur = parseFloat(info.format && info.format.duration) || 0;
  const v = (info.streams || []).find((s) => s.codec_type === 'video');
  return { duration: dur, width: v ? v.width : 0, height: v ? v.height : 0, hasAudio: (info.streams || []).some((s) => s.codec_type === 'audio') };
}

function canvas(aspect) {
  return aspect === '16:9' ? { w: 1920, h: 1080 } : aspect === '1:1' ? { w: 1080, h: 1080 } : { w: 1080, h: 1920 };
}

function srtTime(sec) {
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  const s = Math.floor(sec) % 60, m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600);
  const p = (n, l) => String(n).padStart(l, '0');
  return `${p(h, 2)}:${p(m, 2)}:${p(s, 2)},${p(ms, 3)}`;
}

const IMAGE_EXTS = ['.webp', '.png', '.jpg', '.jpeg'];

async function normalizeShot(shot, aspect, workDir, idx, editCfg) {
  const { w, h } = canvas(aspect);
  const fps = editCfg.fps || 30;
  const src = path.join(store.DATA_DIR, 'media', shot.mediaFile);
  const out = path.join(workDir, 'seg_' + String(idx).padStart(2, '0') + '.mp4');
  const isImage = IMAGE_EXTS.includes(path.extname(shot.mediaFile).toLowerCase());
  const dur = shot.holdSec || 4;

  if (isImage) {
    // 图片镜头：zoompan 缓慢推近，时长 holdSec
    const frames = Math.max(1, Math.round(dur * fps));
    const vf = `scale=${w * 2}:${h * 2}:force_original_aspect_ratio=increase,crop=${w * 2}:${h * 2},` +
      `zoompan=z='min(zoom+0.0008,1.12)':d=${frames}:s=${w}x${h}:fps=${fps},format=yuv420p`;
    await run(FFMPEG, ['-y', '-loop', '1', '-i', src, '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
      '-vf', vf, '-t', String(dur), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-c:a', 'aac', '-shortest', out]);
    return { file: out, duration: dur };
  }

  const info = await probe(src);
  const vf = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,` +
    `fps=${fps},format=yuv420p`;
  const args = ['-y', '-i', src];
  if (!info.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo');
  args.push('-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-ar', '44100', '-ac', '2');
  if (!info.hasAudio) args.push('-shortest');
  args.push(out);
  await run(FFMPEG, args);
  const outInfo = await probe(out);
  return { file: out, duration: outInfo.duration || info.duration };
}

async function exportProject(project, editCfg) {
  const shots = project.shots.filter((s) => s.status === 'done' && s.mediaFile);
  if (!shots.length) throw new Error('没有已生成的镜头，先生成或上传素材');
  const workDir = path.join(store.DATA_DIR, 'tmp', 'edit_' + project.id + '_' + Date.now());
  fs.mkdirSync(workDir, { recursive: true });
  try {
    const segs = [];
    for (let i = 0; i < shots.length; i++) {
      segs.push(await normalizeShot(shots[i], project.aspect, workDir, i, editCfg));
    }
    // SRT：按实际片段时长累计
    let t = 0; const srtLines = []; let n = 0;
    shots.forEach((s, i) => {
      const d = segs[i].duration;
      if (s.caption && s.caption.trim()) {
        n++;
        srtLines.push(String(n), srtTime(t) + ' --> ' + srtTime(t + d), s.caption.trim(), '');
      }
      t += d;
    });
    const srtContent = srtLines.join('\n');
    const srtPath = path.join(workDir, 'subs.srt');
    if (n) fs.writeFileSync(srtPath, srtContent, 'utf8');

    // concat
    const listFile = path.join(workDir, 'list.txt');
    fs.writeFileSync(listFile, segs.map((s) => "file '" + s.file.replace(/'/g, "'\\''") + "'").join('\n'));
    const joined = path.join(workDir, 'joined.mp4');
    await run(FFMPEG, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', joined]);

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const outName = project.id + '_' + stamp + '.mp4';
    const outPath = path.join(store.exportsDir(), outName);

    const args = ['-y', '-i', joined];
    const hasBgm = project.bgmFile && fs.existsSync(path.join(store.DATA_DIR, 'uploads', project.bgmFile));
    if (hasBgm) args.push('-stream_loop', '-1', '-i', path.join(store.DATA_DIR, 'uploads', project.bgmFile));

    const filters = [];
    let vLabel = '0:v';
    const plan = project.editPlan || null;
    if (n) {
      const esc = srtPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
      const size = (plan && plan.subtitle && plan.subtitle.fontSize) || editCfg.subtitleFontSize || 54;
      const marginV = (plan && plan.subtitle && plan.subtitle.marginV) || editCfg.subtitleMarginV || 60;
      filters.push(`[0:v]subtitles='${esc}':force_style='FontSize=${size},PrimaryColour=&HFFFFFF,OutlineColour=&H80000000,BorderStyle=1,Outline=2,Alignment=2,MarginV=${marginV}'[vsub]`);
      vLabel = '[vsub]';
    }
    let aLabel = '0:a';
    if (hasBgm) {
      const vol = (plan && typeof plan.bgmVolume === 'number') ? plan.bgmVolume
        : (typeof editCfg.bgmVolume === 'number' ? editCfg.bgmVolume : 0.18);
      filters.push(`[1:a]volume=${vol}[bgm]`, `[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]`);
      aLabel = '[aout]';
    }
    if (filters.length) args.push('-filter_complex', filters.join(';'));
    args.push('-map', vLabel, '-map', aLabel, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-b:v', editCfg.videoBitrate || '8M', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-shortest', outPath);
    await run(FFMPEG, args, 20 * 60 * 1000);

    let srtName = null;
    if (n) {
      srtName = outName.replace(/\.mp4$/, '.srt');
      fs.writeFileSync(path.join(store.exportsDir(), srtName), srtContent, 'utf8');
    }
    const info = await probe(outPath);
    // 剪辑方案指定了封面镜：从成片对应位置截一帧当封面
    let coverName = null;
    if (plan && plan.coverShot) {
      try {
        const idx = Math.min(plan.coverShot, segs.length) - 1;
        let offset = 0.4;
        for (let i = 0; i < idx; i++) offset += segs[i].duration;
        coverName = outName.replace(/\.mp4$/, '_cover.jpg');
        await run(FFMPEG, ['-y', '-ss', String(offset), '-i', outPath, '-frames:v', '1', '-q:v', '3', path.join(store.exportsDir(), coverName)], 60000);
      } catch { coverName = null; }
    }
    return { file: outName, srtFile: srtName, coverFile: coverName, duration: info.duration, shotsUsed: shots.length };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

// 成片后处理工具（FFmpeg 技能库的可执行子集）：封面截取 / 响度标准化 / 压缩分享版
async function exportTool(rec, tool) {
  const src = path.join(store.exportsDir(), rec.file);
  if (!fs.existsSync(src)) throw new Error('成片文件不存在');
  const base = rec.file.replace(/\.mp4$/i, '');
  if (tool === 'thumbnail') {
    const out = base + '_cover.jpg';
    await run(FFMPEG, ['-y', '-ss', '1', '-i', src, '-frames:v', '1', '-q:v', '3', path.join(store.exportsDir(), out)], 60000);
    return { file: out, isImage: true };
  }
  if (tool === 'loudnorm') {
    const out = base + '_loud.mp4';
    await run(FFMPEG, ['-y', '-i', src, '-af', 'loudnorm=I=-14:TP=-1:LRA=11', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool === 'compress') {
    const out = base + '_720p.mp4';
    await run(FFMPEG, ['-y', '-i', src, '-vf', 'scale=720:-2:force_original_aspect_ratio=decrease', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool.startsWith('grade-')) {
    const id = tool.slice('grade-'.length);
    let vf = null;
    try {
      const grades = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'library', 'color-skills.json'), 'utf8'));
      for (const cst of (store.load().libraryCustom || []).filter((x) => x.cat === 'colorSkills')) grades.push({ ...cst.item, id: cst.id });
      const g = grades.find((x) => x.id === id);
      if (g) vf = g.vf;
    } catch {}
    if (!vf) throw new Error('未知调色预设：' + id);
    const out = base + '_grade-' + id + '.mp4';
    await run(FFMPEG, ['-y', '-i', src, '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', '-movflags', '+faststart', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  throw new Error('未知工具：' + tool);
}

async function checkFfmpeg() {
  try {
    const { stdout } = await run(FFMPEG, ['-version'], 15000);
    return { ok: true, version: stdout.split('\n')[0] };
  } catch (e) {
    return { ok: false, error: String(e.message || e).slice(0, 200) };
  }
}

module.exports = { exportProject, exportTool, checkFfmpeg, probe };
