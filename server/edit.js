'use strict';
// FFmpeg 自动剪辑管线：
//   每个镜头 -> 归一化片段（统一画幅/帧率/编码，图片镜头做缓慢推近 zoompan，补静音音轨）
//   -> concat 拼接 -> 烧录字幕（libass）-> 可选 BGM 混音 -> 导出 MP4 + 同名 .srt
const fs = require('fs');
const path = require('path');
const { execFile, exec } = require('child_process');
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
// ffprobe 已移除：probe() 改为解析 ffmpeg -i（见下方），包体积省约 80MB。

function run(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs || 10 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(bin + ' 失败：' + String(stderr || err.message).slice(-800)));
      else resolve({ stdout, stderr });
    });
  });
}

/* ---------- 字幕适配：SRT → 带真实画布尺寸的 ASS，字号即真实像素，长行自动换行，杜绝溢出 ----------
   教训（v0.12.0 实拍翻车）：直接用 subtitles 滤镜 + force_style 烧 SRT 时，libass 用默认
   PlayRes 384x288 解释 FontSize，竖屏上被放大数倍，字幕撑爆画面且质检看不出来。 */
function charWidthEm(ch) {
  const cp = ch.codePointAt(0);
  if (cp === 0x20) return 0.32;
  if ((cp >= 0x1100 && cp <= 0x115F) || (cp >= 0x2E80 && cp <= 0xA4CF) || (cp >= 0xAC00 && cp <= 0xD7A3) ||
      (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0xFE30 && cp <= 0xFE4F) || (cp >= 0xFF00 && cp <= 0xFF60) ||
      (cp >= 0xFFE0 && cp <= 0xFFE6) || (cp >= 0x3000 && cp <= 0x303F) || (cp >= 0x2000 && cp <= 0x206F)) return 1;
  return 0.55;
}
function textWidthPx(text, fs) { let w = 0; for (const ch of String(text)) w += charWidthEm(ch) * fs; return w; }
function wrapText(text, fs, maxW) {
  const out = [];
  for (const rawLine of String(text).split('\n')) {
    let line = '';
    for (const ch of rawLine) {
      if (line && textWidthPx(line + ch, fs) > maxW && !'，。！？；：、）】」』'.includes(ch)) { out.push(line); line = ch; }
      else line += ch;
    }
    if (line) out.push(line);
  }
  return out.length ? out : [''];
}
function assTime(sec) {
  sec = Math.max(0, sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, ss = Math.floor(sec % 60), cs = Math.round((sec - Math.floor(sec)) * 100);
  return h + ':' + String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0') + '.' + String(cs).padStart(2, '0');
}
function parseSrt(content) {
  const events = [];
  const toSec = (t) => { const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(t || ''); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / 1000 : 0; };
  for (const b of String(content).replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    const lines = b.split('\n').filter((x) => x.trim() !== '');
    const ti = lines.findIndex((x) => x.includes('-->'));
    if (ti < 0) continue;
    const seg = lines[ti].split('-->');
    const text = lines.slice(ti + 1).join('\n').trim();
    if (text) events.push({ start: toSec(seg[0]), end: toSec(seg[1]), text });
  }
  return events;
}
// 返回 { ass, fontSize, maxLineRatio }：maxLineRatio = 换行后最长行宽 / 画宽，>1 即仍会溢出（质检据此报警）
function buildAss(events, w, h, opts) {
  opts = opts || {};
  const align = opts.align || 2;
  let fs = Math.round(opts.fontSize || 54);
  fs = Math.max(28, Math.min(fs, Math.round(w * 0.072)));
  const maxW = w * 0.92;
  const outline = Math.max(2, Math.round(fs / 16));
  const marginV = opts.marginV != null ? Math.round(opts.marginV) : Math.round(h * 0.055);
  const marginLR = Math.round(w * 0.04);
  let maxRatio = 0;
  const dialogues = (events || []).map((ev) => {
    const lines = wrapText(ev.text, fs, maxW);
    for (const ln of lines) maxRatio = Math.max(maxRatio, textWidthPx(ln, fs) / w);
    const txt = lines.map((ln) => ln.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}')).join('\\N');
    return 'Dialogue: 0,' + assTime(ev.start) + ',' + assTime(ev.end) + ',Default,,0,0,0,,' + txt;
  });
  const ass = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: ' + w, 'PlayResY: ' + h, 'WrapStyle: 0', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Microsoft YaHei,' + fs + ',&H00FFFFFF,&H0000FFFF,&H80000000,&H64000000,1,0,0,0,100,100,0,0,1,' + outline + ',0,' + align + ',' + marginLR + ',' + marginLR + ',' + marginV + ',1',
    '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].concat(dialogues, ['']).join('\n');
  return { ass, fontSize: fs, maxLineRatio: Math.round(maxRatio * 100) / 100 };
}

// 探测媒体信息：只用 ffmpeg -i 解析 stderr（包里不再带 ffprobe，省 80MB）。
// 输出格式跨版本稳定：Duration 行 + Stream 行的 Video/Audio 与分辨率。
// 注意不能用 run()：它失败时只留 stderr 尾部 800 字，会截断开头的 Duration 行；
// 这里单独 execFile，无论退出码都拿完整 stderr。
async function probe(file) {
  const text = await new Promise((resolve) => {
    execFile(FFMPEG, ['-hide_banner', '-i', file], { timeout: 30000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => resolve(String(stderr || '') + String(stdout || '')));
  });
  const durM = text.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  const duration = durM ? (+durM[1]) * 3600 + (+durM[2]) * 60 + parseFloat(durM[3]) : 0;
  let width = 0, height = 0;
  const vLine = text.split('\n').find((ln) => /Stream #\d+:\d+.*:\s*Video:/.test(ln));
  if (vLine) {
    const dim = vLine.match(/(\d{2,5})x(\d{2,5})/);
    if (dim) { width = +dim[1]; height = +dim[2]; }
  }
  return { duration, width, height, hasAudio: /Stream #\d+:\d+.*:\s*Audio:/.test(text) };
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


async function makeEndCard(text, aspect, workDir, editCfg) {
  const { w, h } = canvas(aspect);
  const fps = (editCfg && editCfg.fps) || 30;
  const dur = 2.5;
  const built = buildAss([{ start: 0.1, end: dur - 0.1, text: String(text).replace(/\n/g, ' ') }], w, h, { align: 5, fontSize: Math.round(w * 0.07), marginV: 0 });
  const assPath = path.join(workDir, 'endcard.ass');
  fs.writeFileSync(assPath, built.ass, 'utf8');
  const esc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  const out = path.join(workDir, 'seg_end.mp4');
  await run(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'color=c=0x201409:s=' + w + 'x' + h + ':r=' + fps + ':d=' + dur,
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
    '-vf', "subtitles='" + esc + "',format=yuv420p",
    '-t', String(dur), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-shortest', out]);
  return { file: out, duration: dur };
}

/* 成片质检：黑屏/静音/无音轨快速扫描（ffmpeg blackdetect + silencedetect），坏片提前标出来 */
async function qcCheck(filePath, duration, hasAudio, extra) {
  const qc = { ok: true, warnings: [], blackSec: 0, silenceSec: 0 };
  if (hasAudio === false) { qc.ok = false; qc.warnings.push('无音轨'); }
  try {
    const { stderr } = await run(FFMPEG, ['-i', filePath, '-vf', 'blackdetect=d=1.0:pix_th=0.10', '-af', 'silencedetect=noise=-45dB:d=1.5', '-f', 'null', '-'], 10 * 60 * 1000);
    let black = 0;
    for (const m of String(stderr).matchAll(/black_duration:([\d.]+)/g)) black += parseFloat(m[1]);
    let sil = 0;
    for (const m of String(stderr).matchAll(/silence_duration: ([\d.]+)/g)) sil += parseFloat(m[1]);
    // 片尾落版段本身是深色底 + 静音，质检时要扣除，否则短片会被误报黑屏/静音
    if (extra && extra.endCardSec) {
      black = Math.max(0, black - extra.endCardSec);
      sil = Math.max(0, sil - extra.endCardSec);
    }
    qc.blackSec = Math.round(black * 10) / 10;
    qc.silenceSec = Math.round(sil * 10) / 10;
    const dur = duration || 0;
    if (dur > 0 && black > Math.max(2, dur * 0.25)) { qc.ok = false; qc.warnings.push('黑屏约 ' + qc.blackSec + 's'); }
    if (dur > 0 && hasAudio !== false && sil > dur * 0.6) { qc.ok = false; qc.warnings.push('静音约 ' + qc.silenceSec + 's（疑似无有效声音）'); }
  } catch { qc.warnings.push('质检未跑完'); }
  // 时长偏差：拼接/转场后时长与镜头总时长对不上，说明有片段丢失或重复
  if (extra && extra.expectedDur && duration) {
    qc.expectedDur = Math.round(extra.expectedDur * 10) / 10;
    if (Math.abs(duration - extra.expectedDur) > Math.max(2, extra.expectedDur * 0.12)) {
      qc.ok = false;
      qc.warnings.push('时长偏差过大：预期约 ' + qc.expectedDur + 's，实际 ' + (Math.round(duration * 10) / 10) + 's');
    }
  }
  // 字幕适配：烧录前已按真实像素适配，换行后仍超画宽才报警
  if (extra && extra.subFit) {
    qc.subtitle = extra.subFit;
    if (extra.subFit.maxLineRatio > 1) { qc.ok = false; qc.warnings.push('字幕行宽超出画面（' + Math.round(extra.subFit.maxLineRatio * 100) + '%），可能被裁切'); }
  }
  // 平均音量：有音轨但整体近乎无声（silencedetect 只看连续静音段，补一个全局量）
  if (hasAudio) {
    try {
      const { stderr } = await run(FFMPEG, ['-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'], 10 * 60 * 1000);
      const mm = /mean_volume:\s*(-?[\d.]+) dB/.exec(String(stderr || ''));
      if (mm) {
        qc.meanVolume = parseFloat(mm[1]);
        if (qc.meanVolume < -50) { qc.ok = false; qc.warnings.push('音轨平均音量过低（' + qc.meanVolume + ' dB），近乎无声'); }
      }
    } catch {}
  }
  return qc;
}

async function extractFrame(srcPath, outPath, atSec) {
  await run(FFMPEG, ['-y', '-ss', String(atSec == null ? 0.5 : atSec), '-i', srcPath, '-frames:v', '1', '-q:v', '3', outPath], 60000);
  return outPath;
}

async function exportProject(project, editCfg) {
  const shots = project.shots.filter((s) => s.status === 'done' && s.mediaFile);
  if (!shots.length) throw new Error('没有已生成的镜头，先生成或上传素材');
  const workDir = path.join(store.DATA_DIR, 'tmp', 'edit_' + project.id + '_' + Date.now());
  fs.mkdirSync(workDir, { recursive: true });
  try {
    const plan = project.editPlan || null;
    const segs = [];
    for (let i = 0; i < shots.length; i++) {
      segs.push(await normalizeShot(shots[i], project.aspect, workDir, i, editCfg));
    }
    // 片尾落版：剪辑方案给了收尾语就追加 2.5 秒落版段（祝福语/标题定格）
    if (plan && plan.endCard) {
      try { segs.push(await makeEndCard(plan.endCard, project.aspect, workDir, editCfg)); } catch {}
    }
    const transition = ['fade', 'fadeblack'].includes(project.transition) ? project.transition : '';
    const TD = 0.5;
    const useXfade = !!transition && segs.length >= 2;
    // SRT：按实际片段时长累计（xfade 时每个交界压缩 TD，字幕跟着画面走）
    let t = 0; const srtLines = []; let n = 0;
    const narrOffsets = [];
    shots.forEach((s, i) => {
      const d = segs[i].duration;
      if (s.caption && s.caption.trim()) narrOffsets.push({ i, start: t, text: s.caption.trim() });
      if (s.caption && s.caption.trim()) {
        n++;
        const end = t + d - (useXfade && i < shots.length - 1 ? TD : 0);
        srtLines.push(String(n), srtTime(t) + ' --> ' + srtTime(Math.max(t + 0.3, end)), s.caption.trim(), '');
      }
      t += d - (useXfade && i < shots.length - 1 ? TD : 0);
    });
    const srtContent = srtLines.join('\n');
    const srtPath = path.join(workDir, 'subs.srt');
    if (n) fs.writeFileSync(srtPath, srtContent, 'utf8');

    const joined = path.join(workDir, 'joined.mp4');
    if (useXfade) {
      // xfade 链：画面交叉淡化 + 音频 acrossfade，逐段累计 offset
      const args = ['-y'];
      for (const sg of segs) args.push('-i', sg.file);
      const parts = [];
      let vLbl = '0:v'; let aLbl = '0:a'; let acc = segs[0].duration;
      for (let k = 1; k < segs.length; k++) {
        const off = Math.max(0, acc - TD).toFixed(3);
        parts.push('[' + vLbl + '][' + k + ':v]xfade=transition=' + transition + ':duration=' + TD + ':offset=' + off + '[vx' + k + ']');
        parts.push('[' + aLbl + '][' + k + ':a]acrossfade=d=' + TD + '[ax' + k + ']');
        vLbl = 'vx' + k; aLbl = 'ax' + k;
        acc = acc + segs[k].duration - TD;
      }
      args.push('-filter_complex', parts.join(';'), '-map', '[' + vLbl + ']', '-map', '[' + aLbl + ']',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-ar', '44100', '-ac', '2', joined);
      await run(FFMPEG, args, 20 * 60 * 1000);
    } else {
      const listFile = path.join(workDir, 'list.txt');
      fs.writeFileSync(listFile, segs.map((s) => "file '" + s.file.replace(/'/g, "'\\''") + "'").join('\n'));
      await run(FFMPEG, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', joined]);
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const outName = project.id + '_' + stamp + '.mp4';
    const outPath = path.join(store.exportsDir(), outName);

    const args = ['-y', '-i', joined];
    const hasBgm = project.bgmFile && fs.existsSync(path.join(store.DATA_DIR, 'uploads', project.bgmFile));
    if (hasBgm) args.push('-stream_loop', '-1', '-i', path.join(store.DATA_DIR, 'uploads', project.bgmFile));

    const filters = [];
    let vLabel = '0:v';
    // 统一调色：多次生成的镜头色调天然不齐，导出时按剪辑方案统一一遍，全片像一部片
    const gradeName = (plan && plan.grade) || 'none';
    const GRADE_FILTERS = {
      warm: 'eq=saturation=1.09:gamma=1.03:brightness=0.01,colorbalance=rs=0.05:gs=0.01:bs=-0.05',
      clean: 'eq=saturation=1.05:contrast=1.04:brightness=0.01',
    };
    if (GRADE_FILTERS[gradeName]) { filters.push('[0:v]' + GRADE_FILTERS[gradeName] + '[vgrade]'); vLabel = '[vgrade]'; }
    let subFit = null;
    if (n) {
      const jinfo = await probe(joined).catch(() => null);
      const jw = (jinfo && jinfo.width) || canvas(project.aspect).w;
      const jh = (jinfo && jinfo.height) || canvas(project.aspect).h;
      const size = (plan && plan.subtitle && plan.subtitle.fontSize) || editCfg.subtitleFontSize || 54;
      const marginV = (plan && plan.subtitle && plan.subtitle.marginV) || editCfg.subtitleMarginV || Math.round(jh * 0.055);
      const built = buildAss(parseSrt(srtContent), jw, jh, { fontSize: size, marginV });
      const assPath = path.join(workDir, 'subs.ass');
      fs.writeFileSync(assPath, built.ass, 'utf8');
      subFit = { fontSize: built.fontSize, maxLineRatio: built.maxLineRatio };
      const esc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
      filters.push(`${vLabel === '0:v' ? '[0:v]' : vLabel}subtitles='${esc}'[vsub]`);
      vLabel = '[vsub]';
    }
    let aLabel = '0:a';
    if (hasBgm) {
      const vol = (plan && typeof plan.bgmVolume === 'number') ? plan.bgmVolume
        : (typeof editCfg.bgmVolume === 'number' ? editCfg.bgmVolume : 0.18);
      filters.push(`[1:a]volume=${vol}[bgm]`, `[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]`);
      aLabel = '[aout]';
    }
    // TTS 配音：项目开了配音就逐镜合成旁白，按镜头起点对齐混入（原声/BGM 自动压低）
    const audioMode = (plan && plan.audioMode) || 'narrate';
    if (project.tts && audioMode !== 'native') {
      try {
        const tts = require('./tts');
        if (tts.available() && narrOffsets.length) {
          const voice = (store.load().settings || {}).ttsVoice || tts.DEFAULT_VOICE;
          const narr = [];
          for (const no of narrOffsets) {
            const dest = path.join(workDir, 'narr_' + no.i + '.mp3');
            try { await tts.synthesizeTo(no.text, voice, dest); narr.push({ file: dest, start: no.start }); } catch {}
          }
          if (narr.length) {
            let nextIdx = hasBgm ? 2 : 1;
            const labels = [];
            for (const nr of narr) {
              args.push('-i', nr.file);
              const ms = Math.max(0, Math.round(nr.start * 1000));
              filters.push(`[${nextIdx}:a]adelay=${ms}|${ms}[narr${nextIdx}]`);
              labels.push('[narr' + nextIdx + ']');
              nextIdx++;
            }
            const duckSrc = aLabel.startsWith('[') ? aLabel : '[' + aLabel + ']';
            const duckVol = audioMode === 'ambience' ? 0.35 : 0.22;
            filters.push(`${duckSrc}volume=${duckVol}[ducked]`);
            filters.push(`[ducked]${labels.join('')}amix=inputs=${labels.length + 1}:duration=first:normalize=0[aout2]`);
            aLabel = '[aout2]';
          }
        }
      } catch {}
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
    const expectedDur = segs.reduce((a, sg) => a + (sg.duration || 0), 0) - (useXfade ? TD * (segs.length - 1) : 0);
    const qc = await qcCheck(outPath, info.duration, info.hasAudio, { expectedDur, subFit, endCardSec: (plan && plan.endCard) ? 2.5 : 0 });
    qc.audioMode = audioMode; qc.grade = gradeName;
    return { file: outName, srtFile: srtName, coverFile: coverName, duration: info.duration, shotsUsed: shots.length, qc };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

// 成片后处理工具（FFmpeg 技能库的可执行子集）：封面截取 / 响度标准化 / 压缩分享版
async function exportTool(rec, tool, params) {
  params = params || {};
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
  if (tool === 'trim') {
    const start = Math.max(0, Number(params.start) || 0);
    const end = Number(params.end) || 0;
    if (!(end > start)) throw new Error('裁剪区间不对：结束秒要大于开始秒');
    const out = base + '_trim.mp4';
    await run(FFMPEG, ['-y', '-ss', String(start), '-i', src, '-t', String(end - start), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool === 'speed') {
    const rate = [0.5, 0.75, 1.25, 1.5, 2].includes(Number(params.rate)) ? Number(params.rate) : 1.5;
    const out = base + '_speed' + String(rate).replace('.', 'p') + 'x.mp4';
    await run(FFMPEG, ['-y', '-i', src, '-filter_complex', '[0:v]setpts=PTS/' + rate + '[v];[0:a]atempo=' + rate + '[a]', '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool === 'flip') {
    const vf = params.mode === 'v' ? 'vflip' : 'hflip';
    const out = base + '_flip' + (params.mode === 'v' ? 'V' : 'H') + '.mp4';
    await run(FFMPEG, ['-y', '-i', src, '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool === 'rotate') {
    const deg = [90, 180, 270].includes(Number(params.deg)) ? Number(params.deg) : 90;
    const vf = deg === 90 ? 'transpose=1' : deg === 270 ? 'transpose=2' : 'hflip,vflip';
    const out = base + '_rot' + deg + '.mp4';
    await run(FFMPEG, ['-y', '-i', src, '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool === 'aspect') {
    const to = ['9:16', '16:9', '1:1'].includes(params.to) ? params.to : '16:9';
    const cv = canvas(to);
    const vf = 'split[a][b];[a]scale=' + cv.w + ':' + cv.h + ':force_original_aspect_ratio=increase,crop=' + cv.w + ':' + cv.h + ',boxblur=20:5[bg];[b]scale=' + cv.w + ':' + cv.h + ':force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p';
    const out = base + '_' + to.replace(':', 'x') + '.mp4';
    await run(FFMPEG, ['-y', '-i', src, '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', '-movflags', '+faststart', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool === 'gif') {
    const out = base + '.gif';
    await run(FFMPEG, ['-y', '-i', src, '-vf', 'fps=12,scale=540:-1:flags=lanczos', '-loop', '0', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: true };
  }
  if (tool === 'audio') {
    const out = base + '.mp3';
    await run(FFMPEG, ['-y', '-i', src, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool === 'covertitle') {
    const text = String(params.text || '').trim().slice(0, 16);
    if (!text) throw new Error('先输入封面大字');
    const coverSrc = rec.coverFile && fs.existsSync(path.join(store.exportsDir(), rec.coverFile)) ? path.join(store.exportsDir(), rec.coverFile) : null;
    const tmpFrame = path.join(store.exportsDir(), base + '_ct-src.jpg');
    if (!coverSrc) await run(FFMPEG, ['-y', '-ss', '1', '-i', src, '-frames:v', '1', '-q:v', '3', tmpFrame], 60000);
    const fonts = process.platform === 'win32'
      ? ['C:/Windows/Fonts/msyhbd.ttc', 'C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf']
      : process.platform === 'darwin'
        ? ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Medium.ttc']
        : ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'];
    const font = fonts.find((f) => fs.existsSync(f));
    if (!font) throw new Error('这台机器上没找到可用字体文件');
    const escText = text.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%');
    const escFont = font.replace(/:/g, '\\:');
    const cinfo = await probe(coverSrc || tmpFrame).catch(() => null);
    let coverFs = 76;
    const coverW = (cinfo && cinfo.width) || 1080;
    while (coverFs > 28 && textWidthPx(text, coverFs) > coverW * 0.92) coverFs -= 4;
    const vf = "drawtext=fontfile='" + escFont + "':text='" + escText + "':fontcolor=#ffd968:fontsize=" + coverFs + ":borderw=3:bordercolor=black@0.7:box=1:boxcolor=black@0.42:boxborderw=26:x=(w-tw)/2:y=h-th-120";
    const out = base + '_bigtitle.jpg';
    await run(FFMPEG, ['-y', '-i', coverSrc || tmpFrame, '-vf', vf, '-frames:v', '1', '-q:v', '3', path.join(store.exportsDir(), out)], 60000);
    if (!coverSrc) { try { fs.unlinkSync(tmpFrame); } catch {} }
    return { file: out, isImage: true };
  }
  if (tool === 'watermark') {
    const text = String(params.text || '').trim();
    if (!text) throw new Error('先输入水印文字');
    const fonts = process.platform === 'win32'
      ? ['C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/msyh.ttf']
      : process.platform === 'darwin'
        ? ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Medium.ttc']
        : ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'];
    const font = fonts.find((f) => fs.existsSync(f));
    if (!font) throw new Error('这台机器上没找到可用字体文件，文字水印用不了');
    const escText = text.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%');
    const escFont = font.replace(/:/g, '\\:');
    const vf = "drawtext=fontfile='" + escFont + "':text='" + escText + "':fontcolor=white:fontsize=44:borderw=2:bordercolor=black@0.55:x=w-tw-24:y=24";
    const out = base + '_wm.mp4';
    await run(FFMPEG, ['-y', '-i', src, '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', path.join(store.exportsDir(), out)], 20 * 60 * 1000);
    return { file: out, isImage: false };
  }
  if (tool === 'custom') {
    const tpl = String(params.cmd || '');
    if (!tpl.includes('{in}') || !tpl.includes('{out}')) throw new Error('自定义命令要用 {in} 和 {out} 占位');
    const out = base + '_custom.mp4';
    const outPath = path.join(store.exportsDir(), out);
    const q = (x) => '"' + String(x).replace(/"/g, '') + '"';
    const cmdline = tpl.replace(/\{in\}/g, q(src)).replace(/\{out\}/g, q(outPath)).replace(/^\s*ffmpeg\b/i, q(FFMPEG));
    await new Promise((resolve, reject) => {
      exec(cmdline, { timeout: 20 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) reject(new Error('自定义命令失败：' + String(stderr || err.message).slice(-600)));
        else resolve();
      });
    });
    if (!fs.existsSync(outPath)) throw new Error('命令跑完了但没生成输出文件，检查 {out} 写对没有');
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

module.exports = { _subs: { parseSrt, buildAss, textWidthPx, wrapText }, exportProject, exportTool, checkFfmpeg, probe , extractFrame };
