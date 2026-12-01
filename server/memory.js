'use strict';
/* 记忆库（memory.db）—— 永久记忆层，越用越牛逼的地基。
*
* 参考系（只借机制，不搬代码）：Mem0/Letta 的记忆分层、Voyager 的技能库增长、
* Reflexion 的失败反思、ExpeL 的经验提炼、ECC instincts 的置信度晋升。
*
* 四层记忆，全部落在数据目录的 memory.db 里，永久保存、永不截断：
* 事实层 runs/pubs —— 每次生产/发布的完整记录（统计从这里算）
* 经验层 lessons —— 踩过的坑提炼成条目：同坑重复出现只计数，不重复记账
* 案例层 cases —— 高分（≥85）成片的完整配方，下次同技能生产时当参考注入
* 程序层 variants —— 高分（≥88）时实际用的提示词组存为技能变体，带置信度，
* 用得好晋升、变差淘汰（技能库动态进化的载体）
*
* 存储格式：JSONL 事件流（一行一条 JSON，append-only），文件就叫 memory.db。
* 为什么不用 SQLite：桌面壳内置的 Node 没有 node:sqlite，原生库会破坏零依赖打包；
* 本模块把存储细节封在 append()/loadAll() 后面，将来换 SQLite 只改这两处。
*/
const fs = require('fs');
const path = require('path');
const store = require('./store');

const CASE_MIN_SCORE = 85;
const VARIANT_MIN_SCORE = 88;

let S = null; // 内存态：{ runs, pubs, lessons: Map, cases, variants, migrated}

function file() { return path.join(store.DATA_DIR, 'memory.db');}

function append(rec) {
try {
fs.mkdirSync(store.DATA_DIR, { recursive: true});
fs.appendFileSync(file(), JSON.stringify(rec) + '\n');
} catch {}
}

function blank() {
return { runs: [], pubs: [], lessons: new Map(), cases: [], variants: [], migrated: false};
}

function apply(S, rec) {
if (!rec ||!rec.t) return;
if (rec.t === 'run') S.runs.push(rec);
else if (rec.t === 'pub') S.pubs.push(rec);
else if (rec.t === 'lesson') {
const old = S.lessons.get(rec.key);
if (old) { old.count += rec.n || 1; old.lastAt = rec.at; if (rec.text) old.text = rec.text;}
else S.lessons.set(rec.key, { key: rec.key, kind: rec.kind || 'review', text: rec.text || rec.key, count: rec.n || 1, firstAt: rec.at, lastAt: rec.at});
} else if (rec.t === 'lesson-del') S.lessons.delete(rec.key);
else if (rec.t === 'case') { if (!S.cases.some((c) => c.id === rec.id)) S.cases.push(rec);}
else if (rec.t === 'case-del') S.cases = S.cases.filter((c) => c.id!== rec.id);
else if (rec.t === 'variant') { if (!S.variants.some((v) => v.id === rec.id)) S.variants.push(rec);}
else if (rec.t === 'variant-use') {
const v = S.variants.find((x) => x.id === rec.id);
if (v) { v.uses = (v.uses || 0) + 1; v.scoreSum = (v.scoreSum || 0) + (rec.score || 0); v.status = variantStatus(v);}
} else if (rec.t === 'variant-del') S.variants = S.variants.filter((v) => v.id!== rec.id);
else if (rec.t === 'meta' && rec.migrated) S.migrated = true;
}

function variantStatus(v) {
const uses = v.uses || 0;
const avg = uses? v.scoreSum / uses: null;
if (uses >= 3 && avg!== null && avg < 70) return 'retired';
if (uses >= 2 && avg!== null && avg >= 85) return 'promoted';
return v.status === 'retired'? 'retired': (v.status || 'candidate');
}
function variantConfidence(v) {
// 平滑置信度：以 75 分为先验、2 个样本的权重，避免一次高分就封神
const uses = v.uses || 0;
return Math.round(((v.scoreSum || 0) + 150) / (uses + 2));
}

function loadAll() {
if (S) return S;
S = blank();
try {
const text = fs.readFileSync(file(), 'utf8');
for (const line of text.split('\n')) {
if (!line.trim()) continue;
try { apply(S, JSON.parse(line));} catch {}
}
} catch {}
migrateFromDb();
return S;
}

/* 一次性把 db.json 里的旧历史（runHistory/publishHistory）迁进记忆库 */
function migrateFromDb() {
if (S.migrated) return;
try {
const db = store.load();
for (const r of (db.runHistory || []).slice().reverse()) {
const rec = { t: 'run', at: r.at || Date.now(), skillId: r.skillId || null, reviewScore: r.reviewScore?? null, shotsTotal: r.shotsTotal || 0, shotsOk: r.shotsOk || 0, qcOk: r.qcOk?? null, topIssues: r.topIssues || [], migrated: true};
S.runs.push(rec); append(rec);
}
for (const p of (db.publishHistory || []).slice().reverse()) {
const rec = { t: 'pub', at: p.at || Date.now(), platform: p.platform, status: p.status, migrated: true};
S.pubs.push(rec); append(rec);
}
} catch {}
S.migrated = true;
append({ t: 'meta', migrated: true, at: Date.now()});
}

/* ---------- 写入 ---------- */

function recordRun(rec) {
loadAll();
const r = { t: 'run', at: Date.now(),...rec};
S.runs.push(r); append(r);
return r;
}
function recordPublish(platform, status) {
loadAll();
const r = { t: 'pub', at: Date.now(), platform, status};
S.pubs.push(r); append(r);
}

/* 踩坑记账：同一个坑（key 相同）反复出现只计数——下次注入时按次数排序，防重复踩 */
function bumpLesson(kind, key, text) {
loadAll();
const rec = { t: 'lesson', at: Date.now(), kind, key: String(key).slice(0, 80), text: String(text || key).slice(0, 200), n: 1};
apply(S, rec); append(rec);
}
function forgetLesson(key) { loadAll(); apply(S, { t: 'lesson-del', key}); append({ t: 'lesson-del', key, at: Date.now()});}

function addCase(c) {
loadAll();
if (S.cases.some((x) => x.projectId === c.projectId)) return null; // 同一项目只存一次
const rec = { t: 'case', id: store.uid('case'), at: Date.now(),...c};
apply(S, rec); append(rec);
return rec;
}
function deleteCase(id) { loadAll(); apply(S, { t: 'case-del', id}); append({ t: 'case-del', id, at: Date.now()});}

function addVariant(v) {
loadAll();
const rec = { t: 'variant', id: store.uid('var'), at: Date.now(), uses: 0, scoreSum: 0, status: 'candidate',...v};
apply(S, rec); append(rec);
return rec;
}
function useVariant(id, score) {
loadAll();
const rec = { t: 'variant-use', id, score: typeof score === 'number'? score: 0, at: Date.now()};
apply(S, rec); append(rec);
}
function deleteVariant(id) { loadAll(); apply(S, { t: 'variant-del', id}); append({ t: 'variant-del', id, at: Date.now()});}

/* ---------- 读取/聚合 ---------- */

function stats() {
loadAll();
const skillStats = {};
let scoreSum = 0, scoreN = 0, shotsOk = 0, shotsTotal = 0;
for (const r of S.runs) {
if (r.skillId) {
const s = skillStats[r.skillId] || (skillStats[r.skillId] = { runs: 0, scoreSum: 0, scoreN: 0});
s.runs++;
if (typeof r.reviewScore === 'number') { s.scoreSum += r.reviewScore; s.scoreN++;}
}
if (typeof r.reviewScore === 'number') { scoreSum += r.reviewScore; scoreN++;}
shotsOk += r.shotsOk || 0; shotsTotal += r.shotsTotal || 0;
}
for (const k of Object.keys(skillStats)) {
const s = skillStats[k];
s.avgScore = s.scoreN? Math.round(s.scoreSum / s.scoreN): null;
delete s.scoreSum; delete s.scoreN;
}
const platformStats = {};
for (const p of S.pubs) {
const s = platformStats[p.platform] || (platformStats[p.platform] = { total: 0, done: 0, manual: 0, failed: 0});
s.total++;
if (p.status === 'done') s.done++;
else if (p.status === '待手动' || p.status === '需登录') s.manual++;
else if (p.status === 'failed') s.failed++;
}
const issueCount = {};
let qcBad = 0;
for (const r of S.runs) {
if (r.qcOk === false) qcBad++;
for (const iss of r.topIssues || []) issueCount[iss] = (issueCount[iss] || 0) + 1;
}
const topIssues = Object.entries(issueCount).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => ({ issue: k, count: n }));
const topLessons = [...S.lessons.values()].sort((a, b) => b.count - a.count).slice(0, 8);
return {
totalRuns: S.runs.length,
totalPubs: S.pubs.length,
avgScore: scoreN? Math.round(scoreSum / scoreN): null,
shotSuccessRate: shotsTotal? Math.round(shotsOk / shotsTotal * 100): null,
skillStats, platformStats, topLessons, topIssues, qcBad,
cases: S.cases.length,
variants: S.variants.length,
};
}

/* 注入生产的经验文本：高频坑优先（Reflexion 式：开工先读反思） */
function lessonsText() {
loadAll();
const top = [...S.lessons.values()].sort((a, b) => b.count - a.count).slice(0, 6);
if (!top.length) return '';
return '\n\n以下是过去生产中真实踩过的坑（括号内为出现次数），本次必须主动规避，不要重复踩：\n'
+ top.map((l) => '- ' + l.text + '（' + l.count + ' 次）').join('\n');
}

/* 同技能的最佳案例（Voyager 式：站在过去的成功上） */
function topCases(skillId, n) {
loadAll();
const sorted = S.cases.slice().sort((a, b) => (b.score || 0) - (a.score || 0));
const same = skillId? sorted.filter((c) => c.skillId === skillId): [];
const picked = (same.length? same: sorted).slice(0, n || 2);
return picked;
}
function casesText(skillId) {
const cs = topCases(skillId, 2);
if (!cs.length) return '';
return '\n\n过去同类生产中拿过高分的真实案例，参考它的结构、节奏与提示词写法（不要照抄内容）：\n'
+ cs.map((c) => '— 案例《' + c.title + '》（审片 ' + c.score + ' 分，' + (c.shots || []).length + ' 镜）：'
+ (c.shots || []).map((s) => '[' + (s.caption || '') + ']').join(' ')
+ '\n 首镜提示词示例：' + String((c.shots && c.shots[0] && c.shots[0].prompt) || '').slice(0, 220)).join('\n');
}

/* 技能当前最可信的变体（置信度最高且未淘汰） */
function bestVariant(skillId) {
loadAll();
const vs = S.variants.filter((v) => v.skillId === skillId && v.status!== 'retired')
.sort((a, b) => variantConfidence(b) - variantConfidence(a));
return vs[0] || null;
}
function variantText(skillId) {
const v = bestVariant(skillId);
if (!v ||!(v.prompts || []).length) return { text: '', variantId: null};
return {
variantId: v.id,
text: '\n\n该技能包有一个历史高分变体（置信度 ' + variantConfidence(v) + '，基于审片 ' + v.basedOnScore + ' 分的生产）。参考它的提示词结构与措辞风格优化本次镜头（内容按本次主题重写）：\n'
+ v.prompts.slice(0, 3).map((p, i) => (i + 1) + '. ' + String(p).slice(0, 200)).join('\n'),
};
}

function snapshot() {
loadAll();
const st = stats();
return {
stats: st,
cases: S.cases.slice().reverse().slice(0, 20).map((c) => ({ id: c.id, at: c.at, title: c.title, skillId: c.skillId, score: c.score, shots: (c.shots || []).length})),
variants: S.variants.slice().reverse().slice(0, 20).map((v) => ({ id: v.id, at: v.at, skillId: v.skillId, basedOnScore: v.basedOnScore, uses: v.uses || 0, confidence: variantConfidence(v), status: variantStatus(v), shots: (v.prompts || []).length})),
lessons: [...S.lessons.values()].sort((a, b) => b.count - a.count).slice(0, 20),
};
}

module.exports = {
recordRun, recordPublish, bumpLesson, forgetLesson,
addCase, deleteCase, addVariant, useVariant, deleteVariant,
stats, lessonsText, topCases, casesText, bestVariant, variantText, snapshot,
CASE_MIN_SCORE, VARIANT_MIN_SCORE,
};
