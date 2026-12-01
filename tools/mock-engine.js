'use strict';
/* 模拟上游引擎（开发调试台）：实现 muse2api 的接口形状，不需要任何真实账号，
   就能把「多 Agent 流水线 → 视频生成 → 剪辑导出 → 质检」整条链路跑通。
   用法：node tools/mock-engine.js [port=18699]
   然后在软件设置里把上游地址填 http://127.0.0.1:18699、密钥任意。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const PORT = parseInt(process.argv[2] || '18699', 10);
const MEDIA_DIR = path.join(__dirname, '..', '.mock-media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });
const FFMPEG = path.join(__dirname, '..', 'bin', process.platform + '-' + process.arch, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const ffmpegBin = fs.existsSync(FFMPEG) ? FFMPEG : 'ffmpeg';

const jobs = new Map();
let jobSeq = 0;

function ensureMedia(name, kind) {
  const file = path.join(MEDIA_DIR, name);
  if (fs.existsSync(file)) return Promise.resolve(file);
  return new Promise((resolve) => {
    const hue = (parseInt((name.match(/\d+/) || ['1'])[0], 10) * 47) % 360;
    const args = kind === 'img'
      ? ['-y', '-f', 'lavfi', '-i', 'gradients=s=1080x1920:c0=0x8a5a2b:c1=0x3b1d5e:speed=0', '-frames:v', '1', file]
      : ['-y', '-f', 'lavfi', '-i', 'gradients=s=1080x1920:c0=0x8a5a2b:c1=0x3b1d5e:speed=0.02', '-f', 'lavfi', '-i', 'sine=frequency=' + (380 + hue) + ':duration=10',
         '-t', '10', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file];
    execFile(ffmpegBin, args, { timeout: 120000 }, () => resolve(file));
  });
}

const SHOTS = [
  { prompt: '[6s + 9:16]. A young man in a cream sweater, short black hair, holding a bouquet of pink peonies (visual motif: bouquet of pink peonies) enters a warm home doorway, same warm interior as previous shot (opening shot). Camera: slow push-in. Beats: he pushes the door open, smiles, lifts the bouquet slightly. Audio: [DIALOGUE in Mandarin Chinese only: 福气临门，好运常伴 + FOLEY: door creak + AMBIENCE: quiet home room tone]. Preserve: same young man, cream sweater, pink peony bouquet. Avoid: no text, no captions, no subtitles, no watermark, extra fingers, distorted face.', caption: '福气临门，好运常伴。', duration: 6, kind: 'video' },
  { prompt: '[6s + 9:16]. The same young man in a cream sweater, short black hair, holding the bouquet of pink peonies (visual motif), now stands in the same warm living room (continuation of previous scene, same warm light), placing the bouquet into a vase on the table. Camera: gentle pan right. Beats: he sets the vase down, adjusts the flowers, nods with a smile. Audio: [DIALOGUE in Mandarin Chinese only: 平安喜乐，岁岁安康 + FOLEY: ceramic vase tap + AMBIENCE: quiet home room tone]. Preserve: same young man, cream sweater, pink peony bouquet, warm interior. Avoid: no text, no captions, no subtitles, no watermark, morphing outfit, floating objects.', caption: '平安喜乐，岁岁安康。', duration: 6, kind: 'video' },
  { prompt: '[6s + 9:16]. The same young man in a cream sweater, holding a small posy from the same pink peony bouquet (visual motif), offers it to his smiling grandmother in the same warm living room (same scene continuation, warm golden light). Camera: over-the-shoulder slow dolly. Beats: grandmother accepts the flowers, both laugh softly, he bows slightly. Audio: [DIALOGUE in Mandarin Chinese only: 心想事成，万事顺意 + FOLEY: soft laughter + AMBIENCE: quiet home room tone]. Preserve: same young man, cream sweater, pink peonies, warm interior. Avoid: no text, no captions, no subtitles, no watermark, extra people, distorted face.', caption: '心想事成，万事顺意。', duration: 6, kind: 'video' },
];

function chatReply(system, user) {
  const s = String(system || '');
  const u = String(user || '');
  if (s.includes('导演策划')) return JSON.stringify({ skillId: null, reason: '模拟策划：自由发挥最贴合', strategy: '3 镜：同主角同母题贯穿 → 递进 → 祝福落版' });
  if (s.includes('审片') || s.includes('门禁')) return JSON.stringify({ score: 88, verdict: '模拟审片：衔接与语言均合格', issues: [] });
  if (s.includes('分镜')) return JSON.stringify(SHOTS);
  if (s.includes('提示词工程师')) {
    const idx = [...u.matchAll(/镜头\s*(\d+)/g)].map((m) => +m[1]);
    const n = idx.length ? Math.max(...idx) : SHOTS.length;
    const arr = [];
    for (let i = 1; i <= n; i++) arr.push({ i, prompt: (SHOTS[i - 1] || SHOTS[0]).prompt });
    return JSON.stringify(arr);
  }
  if (s.includes('剪辑')) return JSON.stringify({ summary: '模拟剪辑：统一暖调 + 旁白主导', pace: '节奏均匀', subtitle: { fontSize: 60, marginV: 120 }, bgmVolume: 0.15, coverShot: 1, title: '把祝福送到家', endCard: '你最想把祝福送给谁？快在评论区告诉我吧', audioMode: 'narrate', grade: 'warm', notes: [] });
  if (s.includes('发布文案')) return JSON.stringify({ title: '福气临门，好运常伴', desc: '把这份祝福送给你最牵挂的人。', tags: ['祝福', '好运', '平安喜乐'] });
  if (s.includes('美术')) return '人物连戏锁（每人一行）：青年 = young man, short black hair, cream sweater, slim build\n场景风格（每场景一行）：家 = warm home interior, golden window light, cozy wooden furniture\n全片质感（一行）：cinematic realism, warm golden palette\n视觉母题（一行）：花束 = bouquet of pink peonies';
  if (s.includes('编剧')) return '一句话卖点：年轻人带着一束花回家，把祝福亲手送到奶奶手里。\n节拍链：推门而入（钩子）→ 插花入瓶（递进）→ 献花给奶奶（落点）。';
  if (s.includes('润色')) return SHOTS[0].prompt;
  return '模拟上游回复：收到。';
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': b.length }); res.end(b); };
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    let json = {};
    try { json = JSON.parse(body || '{}'); } catch {}
    try {
      if (u.pathname === '/admin/status') return send(200, { ok: true, accounts: 1, mock: true });
      if (u.pathname === '/admin/accounts' && req.method === 'GET') return send(200, [{ id: 'acc_mock', label: '模拟账号', enabled: true, proxy: { server: 'http://127.0.0.1:2080', username: '', password: null }, expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(), cookie_count: 3, proxy_status: { ip: '203.0.113.10', country: 'JP', city: 'Tokyo', checked_at: Date.now() } }]);
      if (/^\/admin\/accounts\/[^/]+\/proxy\/test$/.test(u.pathname)) return send(200, { ok: true, ip: '203.0.113.10', country: 'JP', region: '', city: 'Tokyo', muse_ok: true, checked_at: Date.now() });
      if (u.pathname === '/admin/accounts' && req.method === 'POST') return send(200, { id: 'acc_' + Date.now() });
      if (/^\/admin\/accounts\/[^/]+/.test(u.pathname)) return send(200, { ok: true });
      if (u.pathname === '/v1/chat/completions') {
        const msgs = json.messages || [];
        const sys = (msgs.find((m) => m.role === 'system') || {}).content || '';
        const usr = (msgs.filter((m) => m.role === 'user').pop() || {}).content || '';
        if (process.env.MOCK_DUMP) { try { require('fs').appendFileSync(process.env.MOCK_DUMP, JSON.stringify({ sys: sys.slice(0, 40), user: String(usr).slice(0, 6000) }) + '\n'); } catch {} }
        const content = chatReply(sys, usr);
        return send(200, { choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 } });
      }
      if (u.pathname === '/v1/videos' && req.method === 'POST') {
        const id = 'mockvid_' + (++jobSeq);
        jobs.set(id, { at: Date.now(), name: 'shot_' + jobSeq + '.mp4' });
        return send(200, { id, status: 'queued' });
      }
      if (/^\/v1\/videos\//.test(u.pathname)) {
        const job = jobs.get(decodeURIComponent(u.pathname.split('/').pop()));
        if (!job) return send(404, { error: 'job not found' });
        if (Date.now() - job.at < 1500) return send(200, { status: 'processing', progress: 50 });
        await ensureMedia(job.name, 'vid');
        return send(200, { status: 'succeeded', progress: 100, result: { url: 'http://127.0.0.1:' + PORT + '/v1/media/' + job.name } });
      }
      if (u.pathname === '/v1/images/tasks' && req.method === 'POST') {
        const id = 'mockimg_' + (++jobSeq);
        jobs.set(id, { at: Date.now(), name: 'img_' + jobSeq + '.png' });
        return send(200, { id, status: 'queued' });
      }
      if (/^\/v1\/images\/tasks\//.test(u.pathname)) {
        const job = jobs.get(decodeURIComponent(u.pathname.split('/').pop()));
        if (!job) return send(404, { error: 'job not found' });
        await ensureMedia(job.name, 'img');
        return send(200, { status: 'succeeded', result: { url: 'http://127.0.0.1:' + PORT + '/v1/media/' + job.name } });
      }
      if (/^\/v1\/media\//.test(u.pathname)) {
        const file = path.join(MEDIA_DIR, path.basename(decodeURIComponent(u.pathname)));
        if (!fs.existsSync(file)) return send(404, { error: 'media not found' });
        const buf = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': file.endsWith('.png') ? 'image/png' : 'video/mp4', 'Content-Length': buf.length });
        return res.end(buf);
      }
      return send(404, { error: 'mock: unknown route ' + u.pathname });
    } catch (e) {
      return send(500, { error: 'mock error: ' + e.message });
    }
  });
});
server.listen(PORT, '127.0.0.1', () => console.log('mock-engine listening on http://127.0.0.1:' + PORT));
