'use strict';
/* 硬件编码探测 + 声明式导出预设（v0.14.0）。
 *
 * 背景：导出主链以前写死 libx264 CPU 编码。用户机器上有独显/核显硬件编码时
 * （NVENC / QuickSync / AMF / VideoToolbox）白白不用，导出慢几倍。
 *
 * 探测分两步，缺一不可：
 *   1) `ffmpeg -encoders` 列表里有这个编码器（只说明编译进去了）；
 *   2) 真的试编码 1 帧成功（说明驱动/硬件在位）。
 * 本开发 VM 就是反例：列表里有 h264_nvenc / h264_qsv，但没有硬件，试编码必失败，
 * 于是优雅回退 libx264——这正是期望行为，不是 bug。
 *
 * 探测结果按二进制路径缓存，整个进程只探一次；选择逻辑（resolveEncoder）是纯函数，
 * 可注入 available 列表做单测，不必真跑 ffmpeg。
 */
const { execFile } = require('child_process');

// 优先级顺序：独显 NVENC > Intel QSV > AMD AMF > Apple VideoToolbox
const HW_CANDIDATES = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox'];

/* 声明式预设：quality 是「CRF 等效质量档」（默认 18，越小越清晰），
 * 每个编码器把质量档翻译成自己的参数。新增编码器只需往这里加一条。 */
const PRESETS = {
  libx264: {
    hw: false,
    args: (q) => ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(q)],
  },
  h264_nvenc: {
    hw: true,
    args: (q) => ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(q + 1), '-b:v', '0'],
  },
  h264_qsv: {
    hw: true,
    args: (q) => ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', String(q + 2)],
  },
  h264_amf: {
    hw: true,
    args: (q) => ['-c:v', 'h264_amf', '-quality', 'quality', '-qp_i', String(q + 2), '-qp_p', String(q + 2)],
  },
  h264_videotoolbox: {
    hw: true,
    // VideoToolbox 的 -q:v 是 0–100（越大越清晰），与 CRF 方向相反，粗略线性映射
    args: (q) => ['-c:v', 'h264_videotoolbox', '-q:v', String(Math.max(1, Math.min(100, 102 - q * 2)))],
  },
};

function defaultRun(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs || 20000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).slice(-400)));
      else resolve({ stdout, stderr });
    });
  });
}

/* 纯函数：给定可用硬件编码器列表（已通过试编码验证）与强制指定，选出编码器规格。
 * force: 'auto'/空 = 自动；'libx264' 或某个硬件名 = 强制（硬件名不在可用列表时仍尊重
 * 强制指定——用户明确点名就按他的来，失败会在导出时如实报错）。 */
function resolveEncoder(available, force) {
  const avail = Array.isArray(available) ? available : [];
  if (force && force !== 'auto' && PRESETS[force]) {
    return { name: force, hw: PRESETS[force].hw, args: PRESETS[force].args, available: avail, source: 'force' };
  }
  for (const name of HW_CANDIDATES) {
    if (avail.includes(name)) {
      return { name, hw: true, args: PRESETS[name].args, available: avail, source: 'detect' };
    }
  }
  return { name: 'libx264', hw: false, args: PRESETS.libx264.args, available: avail, source: 'fallback' };
}

/* 真探测：-encoders 列表 ∩ 试编码成功。run 可注入（edit.js 传自己的 run，测试传 mock）。 */
async function detectAvailable(bin, run) {
  const runFn = run || defaultRun;
  let listed = [];
  try {
    const { stdout, stderr } = await runFn(bin, ['-hide_banner', '-encoders'], 15000);
    const text = String(stdout || '') + String(stderr || '');
    listed = HW_CANDIDATES.filter((n) => new RegExp('\\b' + n + '\\b').test(text));
  } catch { listed = []; }
  const usable = [];
  for (const name of HW_CANDIDATES) {
    if (!listed.includes(name)) continue;
    try {
      await runFn(bin, ['-hide_banner', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=0.1',
        '-frames:v', '1', '-c:v', name, '-f', 'null', '-'], 20000);
      usable.push(name);
    } catch { /* 列表里有但硬件/驱动不在位，跳过 */ }
  }
  return usable;
}

const _detectCache = new Map(); // bin -> Promise<string[]>
function detectAvailableCached(bin, run) {
  if (!_detectCache.has(bin)) _detectCache.set(bin, detectAvailable(bin, run).catch(() => []));
  return _detectCache.get(bin);
}

/* opts: { bin, run, force, available }
 * available 给了就跳过真探测（单测注入点）。 */
async function getEncoder(opts) {
  opts = opts || {};
  const bin = opts.bin || 'ffmpeg';
  const available = opts.available != null ? opts.available : await detectAvailableCached(bin, opts.run);
  return resolveEncoder(available, opts.force || process.env.MVS_ENCODER || null);
}

function resetCache() { _detectCache.clear(); }

module.exports = { HW_CANDIDATES, PRESETS, resolveEncoder, detectAvailable, getEncoder, resetCache };
