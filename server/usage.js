'use strict';
/* 用量统计：对话次数 / 估算 Token（按字符量估算，引擎不回传 usage 时的近似）/ 生成量 / 发布量。
   存 db.usageStats { total, byDay{YYYY-MM-DD}, byAgent{key:{calls,estTokensIn,estTokensOut}} }。 */
const store = require('./store');

function blank() {
  return { chatCalls: 0, estTokensIn: 0, estTokensOut: 0, videos: 0, images: 0, genFailed: 0, publishes: 0 };
}
function dayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function estTokens(text) {
  return Math.max(1, Math.round(String(text || '').length / 1.6));
}
function bump(fields, agentKey, io) {
  try {
    const db = store.load();
    if (!db.usageStats) db.usageStats = { total: blank(), byDay: {}, byAgent: {} };
    const u = db.usageStats;
    if (!u.total) u.total = blank();
    if (!u.byDay) u.byDay = {};
    if (!u.byAgent) u.byAgent = {};
    const dk = dayKey();
    if (!u.byDay[dk]) u.byDay[dk] = blank();
    for (const [k, v] of Object.entries(fields || {})) {
      u.total[k] = (u.total[k] || 0) + v;
      u.byDay[dk][k] = (u.byDay[dk][k] || 0) + v;
    }
    if (agentKey) {
      if (!u.byAgent[agentKey]) u.byAgent[agentKey] = { calls: 0, estTokensIn: 0, estTokensOut: 0 };
      const a = u.byAgent[agentKey];
      a.calls += 1;
      a.estTokensIn += io ? io.in : 0;
      a.estTokensOut += io ? io.out : 0;
    }
    const keys = Object.keys(u.byDay).sort();
    while (keys.length > 60) delete u.byDay[keys.shift()];
    store.save();
  } catch {}
}

module.exports = { bump, estTokens, blank, dayKey };
