'use strict';
/* 反馈回路 / 经验库：把每次生产的真实信号（审片分、常见问题、生成成败、质检、发布结果）
沉淀成统计与经验教训，供决策引擎（策划/提示词工程师/导演）在下一次生产时调用。
数据源：db.runHistory（智能成片/批量每条记一笔，留最近 100 条）、db.publishHistory（发布结果，留最近 200 条）。 */
const store = require('./store');

function recordRun(summary) {
try {
const db = store.load();
if (!db.runHistory) db.runHistory = [];
db.runHistory.unshift({ at: Date.now(),...summary});
if (db.runHistory.length > 100) db.runHistory = db.runHistory.slice(0, 100);
store.save();
} catch {}
}

function recordPublish(platform, status) {
try {
const db = store.load();
if (!db.publishHistory) db.publishHistory = [];
db.publishHistory.unshift({ at: Date.now(), platform, status});
if (db.publishHistory.length > 200) db.publishHistory = db.publishHistory.slice(0, 200);
store.save();
} catch {}
}

function compute(db) {
const runs = (db && db.runHistory) || [];
const pubs = (db && db.publishHistory) || [];
const skillStats = {};
const issueCount = {};
let scoreSum = 0, scoreN = 0, shotsOk = 0, shotsTotal = 0, qcBad = 0;
for (const r of runs) {
if (r.skillId) {
const s = skillStats[r.skillId] || (skillStats[r.skillId] = { runs: 0, scoreSum: 0, scoreN: 0});
s.runs++;
if (typeof r.reviewScore === 'number') { s.scoreSum += r.reviewScore; s.scoreN++;}
}
if (typeof r.reviewScore === 'number') { scoreSum += r.reviewScore; scoreN++;}
shotsOk += r.shotsOk || 0;
shotsTotal += r.shotsTotal || 0;
if (r.qcOk === false) qcBad++;
for (const iss of r.topIssues || []) issueCount[iss] = (issueCount[iss] || 0) + 1;
}
for (const k of Object.keys(skillStats)) {
const s = skillStats[k];
s.avgScore = s.scoreN? Math.round(s.scoreSum / s.scoreN): null;
delete s.scoreSum; delete s.scoreN;
}
const topIssues = Object.entries(issueCount).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => ({ issue: k, count: n}));
const platformStats = {};
for (const p of pubs) {
const s = platformStats[p.platform] || (platformStats[p.platform] = { total: 0, done: 0, manual: 0, failed: 0});
s.total++;
if (p.status === 'done') s.done++;
else if (p.status === '待手动' || p.status === '需登录') s.manual++;
else if (p.status === 'failed') s.failed++;
}
const lessons = [];
if (scoreN >= 3) lessons.push('近 ' + scoreN + ' 次审片平均 ' + Math.round(scoreSum / scoreN) + ' 分');
for (const [id, s] of Object.entries(skillStats)) {
if (s.runs >= 2 && s.avgScore!== null) lessons.push('技能包「' + id + '」近 ' + s.runs + ' 次平均审片 ' + s.avgScore + ' 分' + (s.avgScore < 70? '（偏低：策划时优先换策略或加强分镜约束）': s.avgScore >= 88? '（表现优秀：可走快速通道）': ''));
}
for (const t of topIssues) lessons.push('高频审片问题：' + t.issue + '（' + t.count + ' 次）——分镜与提示词优化时主动避开');
if (shotsTotal >= 5 && shotsOk < shotsTotal) lessons.push('镜头生成成功率 ' + Math.round(shotsOk / shotsTotal * 100) + '%（' + shotsOk + '/' + shotsTotal + '），失败镜头多为内容类问题时先改词再重试');
if (qcBad > 0) lessons.push('有 ' + qcBad + ' 条成片质检未过（黑屏/静音/无音轨），导出后先看质检徽标再发布');
for (const [pf, s] of Object.entries(platformStats)) {
if (s.total >= 3 && s.manual / s.total >= 0.5) lessons.push('平台「' + pf + '」近 ' + s.total + ' 次发布有 ' + s.manual + ' 次需人工接手，该平台配方可能要修或登录态不稳');
}
return {
runs: runs.length,
avgScore: scoreN? Math.round(scoreSum / scoreN): null,
shotSuccessRate: shotsTotal? Math.round(shotsOk / shotsTotal * 100): null,
skillStats, topIssues, platformStats, lessons,
};
}

function lessonsText(db) {
const ins = compute(db);
if (!ins.lessons.length) return '';
return '\n\n\n' + ins.lessons.map((x) => '- ' + x).join('\n') + '\n请把这些经验用于本次决策（选包/策略/避坑），不要无视高频问题。';
}

module.exports = { recordRun, recordPublish, compute, lessonsText};
