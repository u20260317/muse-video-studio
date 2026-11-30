'use strict';
// muse2api 客户端：OpenAI 兼容接口，鉴权 Authorization: Bearer <MUSE2API_KEY>
// 已核对的接口（czg86389-hub/muse2api v1.6.x）：
//   POST /v1/videos            {prompt, duration:5|6|8|10, size:"9:16"|"16:9", images?:[{url}]}
//                              -> {id, status:"queued"}
//   GET  /v1/videos/{id}       -> {status:"succeeded", progress, result:{url}} / failed 带 error
//   POST /v1/images/tasks      同 /v1/images/generations 的 JSON -> 202 {id}
//   GET  /v1/images/tasks/{id} -> {status:"completed", data:[{url}]} / failed
//   GET  /v1/media/{filename}  生成的媒体文件（免 key 也可取，带上无妨）
//   POST /v1/chat/completions  {model:"muse-spark", messages, stream:false}
const store = require('./store');

function cfg() {
  const s = store.load().settings;
  return {
    base: (s.upstreamBaseUrl || 'http://127.0.0.1:18610').replace(/\/+$/, ''),
    key: s.upstreamApiKey || '',
  };
}

async function req(method, pathName, body, timeoutMs) {
  const { base, key } = cfg();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs || 30000);
  try {
    const res = await fetch(base + pathName, {
      method,
      signal: ctl.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: 'Bearer ' + key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok) {
      const msg = (json && (json.error?.message || json.detail || json.error)) || text.slice(0, 300) || ('HTTP ' + res.status);
      throw new Error('上游 ' + res.status + '：' + msg);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

// 连通性检测：打开上游根路径/管理页，只判断服务活着，不消耗额度
async function health() {
  const { base } = cfg();
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const res = await fetch(base + '/admin', { signal: ctl.signal });
    clearTimeout(t);
    return { ok: res.status < 500, status: res.status, base };
  } catch (e) {
    return { ok: false, error: String(e.message || e), base };
  }
}

async function createVideo({ prompt, duration, size, refDataUrls }) {
  const body = { prompt, duration: duration || 5, size: size || '9:16' };
  if (refDataUrls && refDataUrls.length) {
    // 本地参考图只能以 data URL 传（上游拒绝私网/本机 URL）
    body.images = refDataUrls.map((u) => ({ url: u }));
  }
  const json = await req('POST', '/v1/videos', body, 60000);
  if (!json || !json.id) throw new Error('上游未返回视频任务 ID：' + JSON.stringify(json).slice(0, 200));
  return json.id;
}

async function pollVideo(taskId) {
  return req('GET', '/v1/videos/' + encodeURIComponent(taskId), null, 30000);
}

async function createImageTask({ prompt, size, refDataUrls }) {
  const body = { model: 'muse-image', prompt, size: size || '9:16', response_format: 'url' };
  if (refDataUrls && refDataUrls.length) body.images = refDataUrls.map((u) => ({ url: u }));
  const json = await req('POST', '/v1/images/tasks', body, 60000);
  if (!json || !json.id) throw new Error('上游未返回图片任务 ID：' + JSON.stringify(json).slice(0, 200));
  return json.id;
}

async function pollImageTask(taskId) {
  return req('GET', '/v1/images/tasks/' + encodeURIComponent(taskId), null, 30000);
}

// 把上游返回的媒体 URL 下载到本地文件（result.url 可能是上游绝对地址）
async function downloadMedia(url, destPath) {
  const { base, key } = cfg();
  let full = url;
  if (url.startsWith('/')) full = base + url;
  const res = await fetch(full, { headers: key ? { Authorization: 'Bearer ' + key } : {} });
  if (!res.ok) throw new Error('下载生成结果失败 HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  require('fs').writeFileSync(destPath, buf);
  return buf.length;
}

// 对话补全：POST /v1/chat/completions {model:"muse-spark"}，多智能体流水线用
const usage = require('./usage');
async function chat(messages, timeoutMs, tag) {
  // 引擎侧对话与生成共用浏览器且串行，首轮还要开页+验会话，经代理时更慢：
  // 给足时间（请求体 timeout 告诉引擎别先掐），平台侧超时后自动重试一次（页面已热，通常秒过）。
  const body = { model: 'muse-spark', messages, stream: false, timeout: 900 };
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const json = await req('POST', '/v1/chat/completions', body, timeoutMs || 300000);
      const content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
      if (!content) throw new Error('上游对话没有返回内容：' + JSON.stringify(json).slice(0, 200));
      const inChars = (messages || []).reduce((n, m) => n + String((m && m.content) || '').length, 0);
      const io = { in: usage.estTokens('x'.repeat(inChars)), out: usage.estTokens(content) };
      // 引擎若回传了真实 usage 就用真实值
      if (json.usage && json.usage.total_tokens) { io.in = json.usage.prompt_tokens || io.in; io.out = json.usage.completion_tokens || io.out; }
      usage.bump({ chatCalls: 1, estTokensIn: io.in, estTokensOut: io.out }, tag || null, io);
      return content;
    } catch (e) {
      lastErr = e;
      const emsg = String((e && e.message) || e);
      // 瞬时类错误自动重试：平台超时、引擎浏览器冷启动、muse.ai 页面加载超时/网关超时、上游 502/503/504、连接重置
      // 经代理时页面冷加载偶发慢一拍，重试时页面已热通常秒过；会话失效等确定性错误不在此列、立即抛出
      const isTransient = e && (e.name === 'AbortError' || /abort/i.test(emsg) || /Chromium 启动失败/.test(emsg) || /页面加载超时/.test(emsg) || /页面网关连接超时/.test(emsg) || /上游 50[234]/.test(emsg) || /ECONNRESET|socket hang up|fetch failed/i.test(emsg));
      if (attempt < 2 && isTransient) { await new Promise((r) => setTimeout(r, 3000 + attempt * 4000)); continue; }
      throw e;
    }
  }
  throw lastErr;
}

async function poolAccounts() {
  const data = await req('GET', '/admin/accounts', null, 15000);
  const arr = Array.isArray(data) ? data : ((data && data.accounts) || []);
  return arr.map((a) => ({
    id: a.id,
    label: a.label || '',
    enabled: a.enabled !== false,
    proxy: a.proxy ? (a.proxy.server || null) : null,
    expires_at: a.expires_at || null,
    cookie_count: a.cookie_count ?? (a.cookies_exp ? Object.keys(a.cookies_exp).length : null),
    proxyStatus: a.proxy_status || null,
    proxyRaw: a.proxy || null,
  }));
}

async function testProxy(id) {
  // 引擎自带检测：经账号代理取出口 IP + 顺带验 Muse 会话，结果会存回账号 proxy_status
  // 引擎要求请求体带 {proxy: 账号代理对象}（与官方管理页一致）；空 {} 会被 FastAPI 以 422 拒绝。
  // 账号没存代理时不带 body，引擎会回退用已保存的代理。
  const accounts = await poolAccounts();
  const acc = accounts.find((x) => x.id === id);
  const body = acc && acc.proxyRaw ? { proxy: acc.proxyRaw } : undefined;
  return req('POST', '/admin/accounts/' + encodeURIComponent(id) + '/proxy/test', body, 90000);
}

module.exports = { health, createVideo, pollVideo, createImageTask, pollImageTask, downloadMedia, cfg, chat, poolAccounts, testProxy , chatTagged: (tag, messages, timeoutMs) => chat(messages, timeoutMs, tag) };
