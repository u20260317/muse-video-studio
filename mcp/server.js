#!/usr/bin/env node
/*
 * Muse Video Studio — MCP Server（stdio）
 * 把本软件的能力（智能成片 / 批量生产 / 成片库 / 发布分发）暴露给支持 MCP 的 AI 工具
 * （Claude Desktop、Cursor、Cline 等）。它只是本机平台服务（127.0.0.1:8787）的桥：
 * 软件必须开着，工具调用才有效。
 *
 * 启动（打包版，用软件自带的 Electron 当 Node 跑）：
 *   ELECTRON_RUN_AS_NODE=1 "<软件exe>" "<resources>/app.asar.unpacked/mcp/server.js"
 * 开发版：node mcp/server.js
 */
'use strict';

const BASE = process.env.MVS_API_BASE || 'http://127.0.0.1:8787';

// 版本号唯一来源：package.json（打包后 server.js 在 app.asar.unpacked 里，
// require('../package.json') 读不到时回退到平台 /api/state 的 appInfo.version，
// 绝不再在代码里写死版本号。
let PKG_VERSION = null;
try { PKG_VERSION = require('../package.json').version; } catch {}

async function serverVersion() {
  if (PKG_VERSION) return PKG_VERSION;
  try {
    const st = await api('GET', '/api/state');
    if (st && st.appInfo && st.appInfo.version) return st.appInfo.version;
  } catch {}
  return 'unknown';
}

async function api(method, path, body) {
  let r;
  try {
    r = await fetch(BASE + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new Error('连不上 Muse Video Studio 本地服务（' + BASE + '）——请先打开软件本体再调用。原始错误：' + e.message);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}

const TOOLS = [
  {
    name: 'get_state',
    description: '查看 Muse Video Studio 概览：项目数、成片、发布任务、平台与账号数量、上游引擎状态。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const st = await api('GET', '/api/state');
      return {
        version: st.appInfo && st.appInfo.version,
        projects: (st.projects || []).length,
        exports: (st.exports || []).map((e) => ({ id: e.id, title: e.projectTitle, file: e.file })),
        publishPlatforms: (st.publishPlatforms || []).map((p) => p.id + '(' + p.name + ')'),
        publishAccounts: st.publishAccounts || [],
        publishTasks: (st.publishes || []).length,
        upstream: st.env || {},
      };
    },
  },
  {
    name: 'create_video',
    description: '智能成片：给一句话主题，决策引擎全托管跑完 策划→分镜→审片回炉→提示词优化→生成→剪辑→导出。异步执行，用 get_state / list_exports 查看进度与结果。',
    inputSchema: {
      type: 'object',
      properties: {
        idea: { type: 'string', description: '视频主题，如「给妈妈的生日祝福，金色蛋糕，温馨」' },
        skillId: { type: 'string', description: '可选：技能包 id；不填由导演策划自动选' },
        aspect: { type: 'string', enum: ['9:16', '16:9', '1:1'], description: '画幅，默认 9:16' },
      },
      required: ['idea'],
    },
    run: async (a) => {
      const proj = await api('POST', '/api/projects', { title: String(a.idea).slice(0, 40), aspect: a.aspect || '9:16' });
      const r = await api('POST', '/api/projects/' + proj.id + '/smart-run', { idea: a.idea, skillId: a.skillId || null, exportAfter: true });
      return { projectId: proj.id, started: true, note: '已开始智能成片，几分钟后用 list_exports 查看成片', raw: r };
    },
  },
  {
    name: 'start_batch',
    description: '批量生产：一组主题逐条自动成片（适合祝福视频日更）。异步执行。',
    inputSchema: {
      type: 'object',
      properties: {
        lines: { type: 'array', items: { type: 'string' }, description: '主题列表，一条一个' },
        skillId: { type: 'string', description: '可选：统一技能包 id；不填逐条自动选' },
        aspect: { type: 'string', enum: ['9:16', '16:9', '1:1'] },
      },
      required: ['lines'],
    },
    run: async (a) => api('POST', '/api/batch', { lines: a.lines, skillId: a.skillId || '', aspect: a.aspect || '9:16' }),
  },
  {
    name: 'list_exports',
    description: '列出成片库里的全部成片（id / 标题 / 文件名），发布时用 id 选成片。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const st = await api('GET', '/api/state');
      return (st.exports || []).map((e) => ({ id: e.id, title: e.projectTitle, file: e.file, createdAt: e.createdAt }));
    },
  },
  {
    name: 'ai_publish_copy',
    description: '用 Muse 按各平台调性一键生成发布文案（标题/描述/#话题），返回通用版 + 每平台定制版。',
    inputSchema: {
      type: 'object',
      properties: {
        exportId: { type: 'string', description: '成片 id（list_exports 查）' },
        platforms: { type: 'array', items: { type: 'string' }, description: '平台 id 列表，如 ["douyin","youtube"]' },
      },
      required: ['exportId', 'platforms'],
    },
    run: async (a) => api('POST', '/api/publish/ai-copy', { exportId: a.exportId, platforms: a.platforms }),
  },
  {
    name: 'create_publish_task',
    description: '创建发布任务：把一条成片发到指定平台账号（多账号矩阵）。账号先在软件「发布分发」页添加并登录；account 不填 = 默认账号。scheduledAt 为毫秒时间戳，0/不填 = 立即。',
    inputSchema: {
      type: 'object',
      properties: {
        exportId: { type: 'string' },
        targets: {
          type: 'array',
          items: { type: 'object', properties: { platform: { type: 'string' }, account: { type: 'string' } }, required: ['platform'] },
          description: '目标列表，如 [{"platform":"douyin"},{"platform":"douyin","account":"pacc_xxx"}]',
        },
        title: { type: 'string' },
        desc: { type: 'string' },
        tags: { type: 'string', description: '逗号分隔' },
        scheduledAt: { type: 'number' },
      },
      required: ['exportId', 'targets'],
    },
    run: async (a) => api('POST', '/api/publish', a),
  },
  {
    name: 'list_publish_tasks',
    description: '查看发布任务与每个平台账号的发布状态/备注。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const st = await api('GET', '/api/state');
      return st.publishes || [];
    },
  },
  {
    name: 'memory_stats',
    description: '查看记忆库统计：总生产次数、平均审片分、镜头成功率、各技能包战绩（生产次数/平均分）、平台发布统计、高频踩坑 TOP 与高分案例/变体数量。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const st = await api('GET', '/api/state');
      return st.memory || {};
    },
  },
  {
    name: 'memory_snapshot',
    description: '查看记忆库全量快照：统计 + 最近的高分案例（完整配方：标题/分数/镜头提示词）+ 技能变体（置信度/使用次数/状态）+ 踩坑教训清单，供复盘、调优与写新技能包时参考。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => api('GET', '/api/memory'),
  },
];

// ---------------- JSON-RPC over stdio ----------------
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
function result(id, res) { send({ jsonrpc: '2.0', id, result: res }); }
function error(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

async function handle(msg) {
  const { id, method, params } = msg || {};
  if (id === undefined || id === null) return; // notification
  try {
    if (method === 'initialize') {
      return result(id, {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'muse-video-studio', version: await serverVersion() },
      });
    }
    if (method === 'ping') return result(id, {});
    if (method === 'tools/list') {
      return result(id, { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
    }
    if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === (params && params.name));
      if (!tool) return error(id, -32602, '未知工具：' + (params && params.name));
      try {
        const out = await tool.run((params && params.arguments) || {});
        return result(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
      } catch (e) {
        return result(id, { content: [{ type: 'text', text: '调用失败：' + (e.message || e) }], isError: true });
      }
    }
    return error(id, -32601, '不支持的方法：' + method);
  } catch (e) {
    return error(id, -32603, String((e && e.message) || e));
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg = null;
    try { msg = JSON.parse(line); } catch { continue; }
    handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
