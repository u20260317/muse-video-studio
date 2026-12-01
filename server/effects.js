'use strict';
/* 成片工具箱 · 效果目录（v0.14.0）。
 *
 * 以前每个工具在 exportTool 里手写一整条 ffmpeg 参数，改一个参数要翻代码、
 * 也没法单测。现抽成目录条目，每条包含：
 *   id     工具名（与 UI / API 的 tool 字段一致，不可改）
 *   label  界面标签（与 index.js 的 labels 对应，不可改）
 *   params 参数规格 { min, max, default, values? } —— 渲染前按规格校验/钳制/回默认，
 *          校验口径与旧手写代码一致（如 speed 的 rate 不在白名单就回默认 1.5）
 *   args   FFmpeg 参数模板，{token} 占位由 values 规格值 + values() 派生值 + src/out 填充
 *   values (可选) 派生 token（如 vf / fc / span / half），复杂工具在这里组装滤镜串
 *   suffix 输出文件名后缀（字符串模板或函数），isImage 与旧行为一致
 *
 * 覆盖范围：纯模板类工具（thumbnail/loudnorm/compress/trim/speed/flip/rotate/
 * aspect/gif/audio）。grade-*（预设来自 color-skills.json + 用户自定义库）、
 * covertitle / watermark（依赖运行时字体探测）、custom（用户自定义命令）
 * 仍在 edit.js 里手写执行，对外行为不变。
 *
 * speed 在旧恒速之上扩展了两段斜坡变速（v0.14.0）：传 rateFrom / rateTo 任一
 * 即进入斜坡模式——前半段 rateFrom、后半段 rateTo，缺省的一边按 1 倍速；
 * 不传则与旧恒速行为完全一致（参数、输出名都不变）。
 */

const fmtRate = (r) => String(r).replace('.', 'p');

/* 按规格校验单个参数：values 白名单优先，其次 min/max 钳制，最后回 default。
 * raw 为 null/undefined 时直接用 default（default 本身可为 null，表示可选参数未传）。 */
function validateParam(spec, raw) {
  if (raw == null) return spec.default;
  if (spec.values) {
    const v = spec.numeric ? Number(raw) : raw;
    return spec.values.includes(v) ? v : spec.default;
  }
  if (spec.numeric) {
    const v = Number(raw);
    if (isNaN(v)) return spec.default;
    let out = v;
    if (spec.min != null) out = Math.max(spec.min, out);
    if (spec.max != null) out = Math.min(spec.max, out);
    return out;
  }
  return raw;
}

function validateParams(specs, params) {
  const out = {};
  for (const [name, spec] of Object.entries(specs || {})) out[name] = validateParam(spec, params ? params[name] : undefined);
  return out;
}

function fill(tpl, tokens) {
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (tokens[k] == null ? m : String(tokens[k])));
}

const CATALOG = [
  {
    id: 'thumbnail', label: '封面', isImage: true, params: {},
    args: ['-y', '-ss', '1', '-i', '{src}', '-frames:v', '1', '-q:v', '3', '{out}'],
    suffix: '_cover.jpg',
  },
  {
    id: 'loudnorm', label: '响度标准化', isImage: false, params: {},
    args: ['-y', '-i', '{src}', '-af', 'loudnorm=I=-14:TP=-1:LRA=11', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '{out}'],
    suffix: '_loud.mp4',
  },
  {
    id: 'compress', label: '压缩版', isImage: false, params: {},
    args: ['-y', '-i', '{src}', '-vf', 'scale=720:-2:force_original_aspect_ratio=decrease', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '{out}'],
    suffix: '_720p.mp4',
  },
  {
    id: 'trim', label: '裁剪', isImage: false,
    params: {
      start: { numeric: true, min: 0, default: 0 },
      end: { numeric: true, min: 0, default: 0 },
    },
    values: (v) => {
      if (!(v.end > v.start)) throw new Error('裁剪区间不对：结束秒要大于开始秒');
      return { span: v.end - v.start };
    },
    args: ['-y', '-ss', '{start}', '-i', '{src}', '-t', '{span}', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart', '{out}'],
    suffix: '_trim.mp4',
  },
  {
    id: 'speed', label: '变速', isImage: false, needsDuration: true,
    params: {
      rate: { numeric: true, min: 0.5, max: 2, default: 1.5, values: [0.5, 0.75, 1.25, 1.5, 2] },
      rateFrom: { numeric: true, min: 0.5, max: 2, default: null },
      rateTo: { numeric: true, min: 0.5, max: 2, default: null },
    },
    values: (v, ctx) => {
      const ramp = v.rateFrom != null || v.rateTo != null;
      if (!ramp) return { ramp: false, fc: '[0:v]setpts=PTS/' + v.rate + '[v];[0:a]atempo=' + v.rate + '[a]' };
      const rf = v.rateFrom != null ? v.rateFrom : 1;
      const rt = v.rateTo != null ? v.rateTo : 1;
      const half = Math.round((ctx.dur || 0) / 2 * 1000) / 1000;
      const fc = '[0:v]split[v1][v2];'
        + '[v1]trim=end=' + half + ',setpts=PTS/' + rf + '[va];'
        + '[v2]trim=start=' + half + ',setpts=(PTS-STARTPTS)/' + rt + '[vb];'
        + '[va][vb]concat=n=2:v=1:a=0[v];'
        + '[0:a]asplit[a1][a2];'
        + '[a1]atrim=end=' + half + ',asetpts=PTS-STARTPTS,atempo=' + rf + '[aa];'
        + '[a2]atrim=start=' + half + ',asetpts=PTS-STARTPTS,atempo=' + rt + '[ab];'
        + '[aa][ab]concat=n=2:v=0:a=1[a]';
      return { ramp: true, rf, rt, fc };
    },
    args: ['-y', '-i', '{src}', '-filter_complex', '{fc}', '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart', '{out}'],
    suffix: (v, d) => (d.ramp ? '_ramp' + fmtRate(d.rf) + '-' + fmtRate(d.rt) + 'x.mp4' : '_speed' + fmtRate(v.rate) + 'x.mp4'),
  },
  {
    id: 'flip', label: '翻转', isImage: false,
    params: { mode: { default: 'h', values: ['h', 'v'] } },
    values: (v) => ({ vf: v.mode === 'v' ? 'vflip' : 'hflip' }),
    args: ['-y', '-i', '{src}', '-vf', '{vf}', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', '{out}'],
    suffix: (v) => '_flip' + (v.mode === 'v' ? 'V' : 'H') + '.mp4',
  },
  {
    id: 'rotate', label: '旋转', isImage: false,
    params: { deg: { numeric: true, default: 90, values: [90, 180, 270] } },
    values: (v) => ({ vf: v.deg === 90 ? 'transpose=1' : v.deg === 270 ? 'transpose=2' : 'hflip,vflip' }),
    args: ['-y', '-i', '{src}', '-vf', '{vf}', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', '{out}'],
    suffix: (v) => '_rot' + v.deg + '.mp4',
  },
  {
    id: 'aspect', label: '转画幅', isImage: false,
    params: { to: { default: '16:9', values: ['9:16', '16:9', '1:1'] } },
    values: (v, ctx) => {
      const cv = ctx.canvasOf(v.to);
      return {
        vf: 'split[a][b];[a]scale=' + cv.w + ':' + cv.h + ':force_original_aspect_ratio=increase,crop=' + cv.w + ':' + cv.h + ',boxblur=20:5[bg];[b]scale=' + cv.w + ':' + cv.h + ':force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p',
      };
    },
    args: ['-y', '-i', '{src}', '-vf', '{vf}', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', '-movflags', '+faststart', '{out}'],
    suffix: (v) => '_' + v.to.replace(':', 'x') + '.mp4',
  },
  {
    id: 'gif', label: 'GIF', isImage: true, params: {},
    args: ['-y', '-i', '{src}', '-vf', 'fps=12,scale=540:-1:flags=lanczos', '-loop', '0', '{out}'],
    suffix: '.gif',
  },
  {
    id: 'audio', label: '音频', isImage: false, params: {},
    args: ['-y', '-i', '{src}', '-vn', '-c:a', 'libmp3lame', '-q:a', '2', '{out}'],
    suffix: '.mp3',
  },
];

const BY_ID = new Map(CATALOG.map((e) => [e.id, e]));
function getEntry(id) { return BY_ID.get(id) || null; }

/* 渲染：ctx = { src, outDir, base, params, dur, canvasOf }
 * 返回 { args, outName, isImage, values }，args 里 {out} 已替换为完整输出路径。 */
function render(entry, ctx) {
  const values = validateParams(entry.params, ctx.params);
  const derived = entry.values ? entry.values(values, ctx) : {};
  const suffix = typeof entry.suffix === 'function' ? entry.suffix(values, derived) : fill(entry.suffix, { ...values, ...derived });
  const outName = ctx.base + suffix;
  const out = require('path').join(ctx.outDir, outName);
  const tokens = { ...values, ...derived, src: ctx.src, out };
  const args = entry.args.map((a) => fill(a, tokens));
  return { args, outName, isImage: !!entry.isImage, values };
}

module.exports = { CATALOG, getEntry, render, validateParams };
