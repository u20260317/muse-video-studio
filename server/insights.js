'use strict';
/* 反馈回路 / 经验库：把每次生产的真实信号（审片分、常见问题、生成成败、质检、发布结果）
沉淀成统计与经验教训，供决策引擎（策划/提示词工程师/导演）在下一次生产时调用。
v0.13.0 起数据源以记忆库（server/memory.js，memory.db 永久保存）为准；
db.runHistory / publishHistory 只作旧数据兼容（启动时已迁入记忆库）。 */
const store = require('./store');
const memory = require('./memory');

function recordRun(summary) {
  try { memory.recordRun(summary); } catch {}
  try {
    const db = store.load();
    if (!db.runHistory) db.runHistory = [];
    db.runHistory.unshift({ at: Date.now(), ...summary });
    if (db.runHistory.length > 100) db.runHistory = db.runHistory.slice(0, 100);
    store.save();
  } catch {}
}

function recordPublish(platform, status) {
  try { memory.recordPublish(platform, status); } catch {}
  try {
    const db = store.load();
    if (!db.publishHistory) db.publishHistory = [];
    db.publishHistory.unshift({ at: Date.now(), platform, status });
    if (db.publishHistory.length > 200) db.publishHistory = db.publishHistory.slice(0, 200);
    store.save();
  } catch {}
}

function compute(db) {
  let ms = null;
  try { ms = memory.stats(); } catch {}
  const useMem = ms && ms.totalRuns > 0;
  const runs = useMem ? null : ((db && db.runHistory) || []);
  const pubs = useMem ? null : ((db && db.publishHistory) || []);
  const skillStats = {};
  const issueCount = {};
  let scoreSum = 0, scoreN = 0, shotsOk = 0, shotsTotal = 0, qcBad = 0;
  if (useMem) {
    Object.assign(skillStats, ms.skillStats);
    scoreN = 0; // avgScore 直接取记忆库聚合
    qcBad = ms.qcBad || 0;
    for (const t of ms.topIssues || []) issueCount[t.issue] = t.count;
  } else {
    for (const r of runs) {
      if (r.skillId) {
        const s = skillStats[r.skillId] || (skillStats[r.skillId] = { runs: 0, scoreSum: 0, scoreN: 0 });
        s.runs++;
        if (typeof r.reviewScore === 'number') { s.scoreSum += r.reviewScore; s.scoreN++; }
      }
      if (typeof r.reviewScore === 'number') { scoreSum += r.reviewScore; scoreN++; }
      shotsOk += r.shotsOk || 0;
      shotsTotal += r.shotsTotal || 0;
      if (r.qcOk === false) qcBad++;
      for (const iss of r.topIssues || []) issueCount[iss] = (issueCount[iss] || 0) + 1;
    }
    for (const k of Object.keys(skillStats)) {
      const s = skillStats[k];
      s.avgScore = s.scoreN ? Math.round(s.scoreSum / s.scoreN) : null;
      delete s.scoreSum; delete s.scoreN;
    }
  }
  const topIssues = Object.entries(issueCount).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => ({ issue: k, count: n }));
  const platformStats = useMem ? (ms.platformStats || {}) : {};
  if (!useMem) {
    for (const p of pubs) {
      const s = platformStats[p.platform] || (platformStats[p.platform] = { total: 0, done: 0, manual: 0, failed: 0 });
      s.total++;
      if (p.status === 'done') s.done++;
      else if (p.status === '待手动' || p.status === '需登录') s.manual++;
      else if (p.status === 'failed') s.failed++;
    }
  }
  const avgScore = useMem ? ms.avgScore : (scoreN ? Math.round(scoreSum / scoreN) : null);
  const shotSuccessRate = useMem ? ms.shotSuccessRate : (shotsTotal ? Math.round(shotsOk / shotsTotal * 100) : null);
  const totalRuns = useMem ? ms.totalRuns : runs.length;
  const lessons = [];
  if (avgScore !== null && totalRuns >= 3) lessons.push('近 ' + totalRuns + ' 次审片平均 ' + avgScore + ' 分（记忆库全量统计）');
  for (const [id, s] of Object.entries(skillStats)) {
    if (s.runs >= 2 && s.avgScore !== null) lessons.push('技能包「' + id + '」近 ' + s.runs + ' 次平均审片 ' + s.avgScore + ' 分' + (s.avgScore < 70 ? '（偏低：策划时优先换策略或加强分镜约束）' : s.avgScore >= 88 ? '（表现优秀：可走快速通道）' : ''));
  }
  for (const t of topIssues) lessons.push('高频审片问题：' + t.issue + '（' + t.count + ' 次）——分镜与提示词优化时主动避开');
  if (shotSuccessRate !== null && shotSuccessRate < 100) lessons.push('镜头生成成功率 ' + shotSuccessRate + '%，失败镜头多为内容类问题时先改词再重试');
  if (qcBad > 0) lessons.push('有 ' + qcBad + ' 条成片质检未过（黑屏/静音/无音轨），导出后先看质检徽标再发布');
  for (const [pf, s] of Object.entries(platformStats)) {
    if (s.total >= 3 && s.manual / s.total >= 0.5) lessons.push('平台「' + pf + '」近 ' + s.total + ' 次发布有 ' + s.manual + ' 次需人工接手，该平台配方可能要修或登录态不稳');
  }
  // 记忆库的踩坑档案（按真实出现次数）并入教训，置于前列
  if (ms && ms.topLessons && ms.topLessons.length) {
    const pit = ms.topLessons.slice(0, 4).map((l) => '踩过的坑：' + l.text + '（已出现 ' + l.count + ' 次，必须规避）');
    return { runs: totalRuns, avgScore, shotSuccessRate, skillStats, topIssues, platformStats, lessons: [...pit, ...lessons].slice(0, 10) };
  }
  return { runs: totalRuns, avgScore, shotSuccessRate, skillStats, topIssues, platformStats, lessons };
}

function lessonsText(db) {
  const ins = compute(db);
  let extra = '';
  try { extra = memory.lessonsText(); } catch {}
  if (!ins.lessons.length && !extra) return '';
  return '\n\n\n' + ins.lessons.map((x) => '- ' + x).join('\n') + extra + '\n请把这些经验用于本次决策（选包/策略/避坑），不要无视高频问题。';
}

module.exports = { recordRun, recordPublish, compute, lessonsText };
