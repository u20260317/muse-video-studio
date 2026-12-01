'use strict';
// 动态决策引擎（导演大脑）：不是固定流水线，而是带反馈闭环的总控——
//   策划选包 → 编剧/美术/分镜 → 审片门禁（低于 75 分自动回炉：提示词工程师按意见定点改词，最多 2 轮）
//   → 全镜提示词优化 → 生成（失败按类型自适应：瞬时错误原词重试 / 内容问题改词重试 / 其余跳过）
//   → 剪辑方案 → 成片。每一步决策都记进 project.decisions（界面可见），批量任务同步到条目备注。
const fs = require('fs');
const path = require('path');
const store = require('./store');
const agents = require('./agents');
const queue = require('./queue');
const edit = require('./edit');
const memory = require('./memory');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (e) => String((e && e.message) || e || '').slice(0, 160);

function editCfg() {
  let cfg = { bgmVolume: 0.18, fps: 30, subtitleFontSize: 54, videoBitrate: '8M', loudnorm: true, encoder: 'auto' };
  try {
    const p = fs.existsSync(path.join(ROOT, 'config.json')) ? path.join(ROOT, 'config.json') : path.join(ROOT, 'config.example.json');
    cfg = { ...cfg, ...(JSON.parse(fs.readFileSync(p, 'utf8')).edit || {}) };
  } catch {}
  return cfg;
}

function getProject(id) { return (store.load().projects || []).find((x) => x.id === id); }

function decide(p, text) {
  p.decisions = p.decisions || [];
  p.decisions.unshift({ at: Date.now(), text });
  p.decisions = p.decisions.slice(0, 60);
}
function setStage(p, stage) {
  p.agentProgress = stage ? { stage, startedAt: Date.now(), at: Date.now() } : null;
}

function classifyFailure(msg) {
  const t = String(msg || '');
  if (/超时|timeout|abort|Chromium|网络|fetch failed|502|503|504|ECONN|代理|socket/i.test(t)) return 'transient';
  if (/提示词|内容|policy|审核|sensitive|敏感|拒绝|违规/i.test(t)) return 'content';
  return 'unknown';
}

async function waitShots(projectId, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const p = getProject(projectId);
    if (!p) throw new Error('项目不见了');
    const active = p.shots.filter((s) => s.status === 'queued' || s.status === 'generating');
    if (!active.length) return p;
    await sleep(5000);
  }
  throw new Error('镜头生成超时（45 分钟）');
}

async function runSmartProject(projectId, opts) {
  opts = opts || {};
  const p0 = getProject(projectId);
  if (!p0) throw new Error('项目不存在');
  const idea = opts.idea || p0.title;
  const note = (t) => {
    const p = getProject(projectId);
    if (p) { decide(p, t); store.save(); }
    if (opts.onNote) { try { opts.onNote(t); } catch {} }
  };
  const insights = require('./insights');
  let chosenSkillId = opts.skillId || null;
  let insStats = { runs: 0, skillStats: {} };
  let lessons = '';
  let memResult = null;      // 分镜结果（供结尾写案例/变体用）
  let usedVariantId = null;  // 本次注入的高分变体（结尾按成绩记账）
  try { const dbNow = store.load(); insStats = insights.compute(dbNow); lessons = insights.lessonsText(dbNow); } catch {}
  const recordOutcome = (qcOk) => {
    try {
      const p = getProject(projectId);
      if (!p) return;
      const score = p.lastReview && typeof p.lastReview.score === 'number' ? p.lastReview.score : null;
      const issues = ((p.lastReview && p.lastReview.issues) || []).map((i) => String((i && i.problem) || '').slice(0, 14)).filter(Boolean).slice(0, 3);
      insights.recordRun({
        skillId: chosenSkillId,
        reviewScore: score,
        shotsTotal: (p.shots || []).length,
        shotsOk: (p.shots || []).filter((x) => x.status === 'done').length,
        qcOk: qcOk === undefined ? null : qcOk,
        topIssues: issues,
      });
      // ── 记忆库记账（v0.13.0）：坑、反思、案例、变体 ──
      try {
        for (const iss of issues) memory.bumpLesson('review', 'review:' + iss, '审片问题：' + iss);
        for (const s of p.shots || []) {
          if (s.status === 'failed' && s.error) {
            const kind = classifyFailure(s.error);
            const advice = kind === 'content' ? '下次先简化画面元素与动作、避开敏感表述再生成'
              : kind === 'transient' ? '多为上游瞬时故障，原词重试即可，不必改词'
              : '先看报错原文定位原因，不要盲目重试';
            memory.bumpLesson('gen', 'gen:' + kind, '镜头生成失败（' + kind + ' 类）：' + advice);
          }
        }
        if (qcOk === false) memory.bumpLesson('qc', 'qc:fail', '成片质检未通过（黑屏/静音/字幕适配/音量）——导出后先看质检报告再发布');
        if (usedVariantId && typeof score === 'number') memory.useVariant(usedVariantId, score);
        if (typeof score === 'number' && score >= memory.CASE_MIN_SCORE && qcOk) {
          memory.addCase({
            projectId, title: p.title, skillId: chosenSkillId, score,
            outline: memResult ? String(memResult.outline || '').slice(0, 400) : '',
            shots: (p.shots || []).map((s) => ({ caption: s.caption || '', prompt: String(s.promptOptimized || s.prompt || '').slice(0, 600) })),
          });
        }
        if (typeof score === 'number' && score >= memory.VARIANT_MIN_SCORE && chosenSkillId) {
          const prompts = (p.shots || []).map((s) => String(s.promptOptimized || s.prompt || '')).filter(Boolean);
          if (prompts.length) memory.addVariant({ skillId: chosenSkillId, basedOnScore: score, prompts });
        }
      } catch {}
    } catch {}
  };
  try {
    if (insStats.runs > 0) note('🧠 经验库已载入：参考 ' + insStats.runs + ' 条历史生产反馈做本次决策');
    // 1) 策划：没指定技能包时由导演策划 Agent 按主题选
    let skillId = opts.skillId || null;
    if (!skillId) {
      const p = getProject(projectId); setStage(p, '导演策划 Agent 选技能包中…'); store.save();
      try {
        const plan = await agents.planForTopic(idea, p.aspect, lessons);
        chosenSkillId = plan.skillId || chosenSkillId;
        if (plan.skillId) { skillId = plan.skillId; note('🎬 导演策划：选用技能包「' + plan.skillName + '」——' + plan.reason); }
        else note('🎬 导演策划：没有贴合的技能包，自由发挥——' + (plan.reason || ''));
        if (plan.strategy) note('🎬 镜头策略：' + plan.strategy);
      } catch (e) { note('🎬 导演策划失败，自由发挥（' + short(e) + '）'); }
    } else {
      note('🎬 使用指定的技能包');
    }

    // 记忆库注入（v0.13.0）：同技能高分案例 + 已验证变体 + 预检
    let casesText = '';
    let variantText = '';
    try {
      casesText = memory.casesText(skillId);
      const vt = memory.variantText(skillId);
      variantText = vt.text; usedVariantId = vt.variantId;
      if (casesText) note('🧠 记忆库：已载入同技能高分案例供分镜参考');
      if (variantText) note('🧬 技能进化：已载入该技能包的历史高分变体供提示词优化参考');
      const ms = memory.stats();
      const sa = skillId && ms.skillStats[skillId] ? ms.skillStats[skillId].avgScore : null;
      if (sa !== null || ms.shotSuccessRate !== null) note('🧠 记忆库预检：' + (sa !== null ? '技能包历史平均 ' + sa + ' 分；' : '') + (ms.shotSuccessRate !== null ? '镜头生成成功率 ' + ms.shotSuccessRate + '%；' : '') + '现有案例 ' + ms.cases + ' 条、技能变体 ' + ms.variants + ' 个');
    } catch {}

    // 2) 编剧/美术/分镜
    {
      const p = getProject(projectId); setStage(p, '编剧 Agent 写大纲中…'); store.save();
    }
    const result = await agents.generateStoryboard(getProject(projectId), idea, skillId, (st) => {
      const p = getProject(projectId); if (p) { setStage(p, st); store.save(); }
    }, { casesText });
    {
      const p = getProject(projectId);
      p.shots = result.shots.map((s) => ({
        id: store.uid('shot'), prompt: s.prompt, promptOptimized: null, caption: s.caption, kind: s.kind,
        duration: s.duration, holdSec: s.holdSec, refShotId: null,
        status: 'idle', progress: 0, mediaFile: null, error: null, upstreamTaskId: null, updatedAt: Date.now(),
      }));
      p.agentLog = p.agentLog || [];
      p.agentLog.unshift({ at: Date.now(), idea: String(idea).slice(0, 200), skillName: result.skillName, outline: result.outline, visualBible: result.visualBible, shotsCreated: result.shots.length });
      store.save();
    }
    memResult = result;
    note('✍️ 分镜完成：' + result.shots.length + ' 个镜头' + (result.skillName ? '（技能包：' + result.skillName + '）' : ''));
    if (result.partial) note('⚠️ 分镜 JSON 局部损坏，已抢救出 ' + result.shots.length + ' 个完整镜头继续生产（坏镜头已舍弃）');

    // 3) 审片门禁 + 回炉（动态轮数：该技能包历史平均分偏低时放宽到 3 轮）
    const THRESHOLD = 75;
    const skillAvg = chosenSkillId && insStats.skillStats[chosenSkillId] ? insStats.skillStats[chosenSkillId].avgScore : null;
    const MAX_ROUNDS = (skillAvg !== null && skillAvg < 70) ? 3 : 2;
    if (MAX_ROUNDS === 3) note('🧠 经验库提示：技能包历史平均分 ' + skillAvg + ' 偏低，本次回炉上限放宽到 3 轮');
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const p = getProject(projectId); setStage(p, '审片 Agent 门禁检查中（第 ' + round + ' 轮）…'); store.save();
      let review = null;
      try { review = await agents.reviewStoryboard(result.outline, getProject(projectId).shots); }
      catch (e) { note('🔍 审片失败，跳过门禁（' + short(e) + '）'); break; }
      {
        const p2 = getProject(projectId);
        p2.lastReview = { score: review.score, verdict: review.verdict, issues: review.issues, at: Date.now() };
        store.save();
      }
      if (review.score === null || review.score === undefined) { note('🔍 审片未给出分数，直接放行'); break; }
      note('🔍 审片 ' + review.score + ' 分：' + (review.verdict || ''));
      if (review.score >= THRESHOLD) { note('✅ 达到 ' + THRESHOLD + ' 分门禁线，放行'); break; }
      const bad = [...new Set((review.issues || []).map((i) => i.shot).filter((n) => Number.isInteger(n) && n >= 1 && n <= getProject(projectId).shots.length))];
      if (!bad.length) { note('🔍 分数偏低但没定位到具体镜头，放行'); break; }
      if (round === MAX_ROUNDS) { note('⚠️ 回炉 ' + MAX_ROUNDS + ' 轮仍未达标，带伤放行（问题镜头：' + bad.join('、') + '）'); break; }
      const p3 = getProject(projectId); setStage(p3, '提示词工程师按审片意见回炉改词中…'); store.save();
      try {
        const fixed = await agents.repairShots(getProject(projectId), review.issues, result.visualBible);
        store.save();
        note('🔧 第 ' + round + ' 轮回炉：按 ' + (review.issues || []).length + ' 条意见重写了 ' + fixed + ' 个镜头，重新送审');
      } catch (e) { note('🔧 回炉改词失败，带伤放行（' + short(e) + '）'); break; }
    }

    // 4) 全镜提示词优化
    {
      const p = getProject(projectId); setStage(p, '提示词工程师优化全片提示词中…'); store.save();
    }
    try {
      const n = await agents.optimizePrompts(getProject(projectId), result.visualBible, lessons, casesText + variantText);
      store.save();
      note('⚡ 提示词优化完成：' + n + ' 个镜头生成了优化版提示词（生成时优先使用）');
    } catch (e) { note('⚡ 提示词优化失败，使用原提示词生成（' + short(e) + '）'); }

    // 5) 生成 + 失败自适应
    {
      const p = getProject(projectId); setStage(p, '镜头生成中…');
      for (const s of p.shots) { if (s.prompt) { s.status = 'queued'; queue.enqueue(s.id); } }
      store.save();
    }
    let proj = await waitShots(projectId, 45 * 60 * 1000);
    // 重试预算按记忆库的镜头成功率动态分配：历史越稳，给瞬时失败的重试轮数越多
    const RETRY_PASSES = (typeof insStats.shotSuccessRate === 'number' && insStats.shotSuccessRate >= 90) ? 2 : 1;
    for (let pass = 1; pass <= RETRY_PASSES; pass++) {
      const failed = proj.shots.filter((s) => s.status === 'failed');
      if (!failed.length) break;
      let retried = 0;
      for (const s of failed) {
        const kind = classifyFailure(s.error);
        const idx = proj.shots.indexOf(s);
        if (kind === 'transient') {
          note('🔁 镜头 ' + (idx + 1) + ' 瞬时失败（' + short(s.error) + '），原词重试一次');
          s.status = 'queued'; s.error = null; queue.enqueue(s.id); retried++;
        } else if (kind === 'content') {
          try {
            await agents.repairShots(getProject(projectId), [{ shot: idx + 1, problem: '生成失败：' + String(s.error || '').slice(0, 120), fix: '简化画面元素与动作，避开敏感内容，保留主体、字幕含义与连戏锁' }], result.visualBible);
            note('🔁 镜头 ' + (idx + 1) + ' 疑似内容问题，已改词重试一次');
            s.status = 'queued'; s.error = null; queue.enqueue(s.id); retried++;
          } catch { note('⏭ 镜头 ' + (idx + 1) + ' 改词失败，跳过'); }
        } else {
          note('⏭ 镜头 ' + (idx + 1) + ' 失败（' + short(s.error) + '），跳过该镜');
        }
      }
      store.save();
      if (!retried) break;
      proj = await waitShots(projectId, 45 * 60 * 1000);
    }
    const doneN = proj.shots.filter((s) => s.status === 'done').length;
    note('🎥 生成结束：' + doneN + '/' + proj.shots.length + ' 个镜头成功');
    if (!doneN) throw new Error('全部镜头生成失败（看项目里每个镜头的报错）');

    // 6) 剪辑方案
    {
      const p = getProject(projectId); setStage(p, '剪辑 Agent 出剪辑方案中…'); store.save();
    }
    try {
      const plan = await agents.editPlan(getProject(projectId));
      const p = getProject(projectId); p.editPlan = plan; store.save();
      note('✂️ 剪辑方案：' + (plan.summary || '已生成'));
    } catch (e) { note('✂️ 剪辑方案失败，用默认参数成片（' + short(e) + '）'); }

    if (opts.exportAfter === false) {
      const p = getProject(projectId); setStage(p, null); store.save();
      recordOutcome(null);
      return { exported: null };
    }
    // 7) 成片
    {
      const p = getProject(projectId); setStage(p, '成片导出中…'); store.save();
    }
    const out = await edit.exportProject(getProject(projectId), editCfg());
    const rec = { id: store.uid('exp'), projectId, projectTitle: getProject(projectId).title, createdAt: Date.now(), ...out };
    store.load().exports.unshift(rec);
    const p = getProject(projectId); setStage(p, null); store.save();
    note('🏁 成片完成：' + out.file);
    recordOutcome(rec.qc ? rec.qc.ok : null);
    return { exported: rec };
  } catch (e) {
    recordOutcome(null);
    const p = getProject(projectId);
    if (p) { setStage(p, null); decide(p, '❌ 智能流水线中断：' + short(e)); store.save(); }
    throw e;
  }
}

const runningProjects = new Set();
function startSmart(projectId, opts) {
  if (runningProjects.has(projectId)) return false;
  runningProjects.add(projectId);
  runSmartProject(projectId, opts || {}).catch(() => {}).finally(() => runningProjects.delete(projectId));
  return true;
}

module.exports = { runSmartProject, startSmart, classifyFailure };
