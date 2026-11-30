'use strict';
/* TTS 配音：用引擎 venv 里的 edge-tts（微软免费语音）把每镜字幕读出来。
   venv python 路径由 Electron 主进程通过 MVS_VENV_PY 传入；不可用时 available() 为 false，导出自动跳过配音。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const store = require('./store');

const VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 温柔女声（推荐）' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 活泼女声' },
  { id: 'zh-CN-XiaohanNeural', name: '晓涵 · 抒情女声' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 沉稳男声' },
  { id: 'zh-CN-YunjianNeural', name: '云健 · 浑厚男声' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏 · 少年男声' },
  { id: 'zh-TW-HsiaoChenNeural', name: '晓臻 · 台湾女声' },
  { id: 'zh-HK-HiuMaanNeural', name: '晓曼 · 粤语女声' },
];
const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';

function venvPy() {
  const p = process.env.MVS_VENV_PY || '';
  return p && fs.existsSync(p) ? p : null;
}
function available() { return !!venvPy(); }

function synthesizeTo(text, voice, destPath) {
  return new Promise((resolve, reject) => {
    const py = venvPy();
    if (!py) return reject(new Error('TTS 引擎（edge-tts）未就绪'));
    const v = VOICES.some((x) => x.id === voice) ? voice : DEFAULT_VOICE;
    const hash = crypto.createHash('md5').update(v + '|' + text).digest('hex').slice(0, 16);
    const cache = path.join(store.DATA_DIR, 'media', 'tts_' + hash + '.mp3');
    const done = () => { try { fs.copyFileSync(cache, destPath); resolve(destPath); } catch (e) { reject(e); } };
    if (fs.existsSync(cache) && fs.statSync(cache).size > 1000) return done();
    const env = { ...process.env };
    const proxy = process.env.MVS_SYSTEM_PROXY || '';
    if (proxy) { env.HTTPS_PROXY = proxy; env.HTTP_PROXY = proxy; env.https_proxy = proxy; env.http_proxy = proxy; }
    execFile(py, ['-m', 'edge_tts', '--voice', v, '--text', text, '--write-media', cache],
      { timeout: 120000, env, windowsHide: true }, (err) => {
        if (err) return reject(new Error('配音合成失败：' + String(err.message || err).slice(0, 160)));
        if (!fs.existsSync(cache)) return reject(new Error('配音合成没有产出文件'));
        done();
      });
  });
}

module.exports = { VOICES, DEFAULT_VOICE, available, synthesizeTo };
