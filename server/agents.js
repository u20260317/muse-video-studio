'use strict';
// 虚拟剧组多智能体流水线（全部走上游 muse2api 的对话接口，模型 muse-spark）
// 导演 Director ：总控与门禁（= 审片 Agent 的角色）
// 编剧 Writer ：一句话想法 → 故事大纲（因果节拍链 + 钩子 + 悬念收尾）
// 美术 Art Dept ：大纲 → 视觉圣经（人物连戏锁 + 场景风格 + 全片质感）
// 分镜 DP/Storyboard：视觉圣经 + 大纲 → 镜头 JSON（六段式公式提示词 + 字幕 + 时长）
// 声音 Sound ：声音设计规范并入分镜 Audio 段，由审片复核
// 特效 VFX ：物理与失败模式规范并入分镜 Beats/Avoid 段，由审片复核
// 剪辑 Editor ：成片前给出剪辑方案（节奏/字幕样式/BGM 音量/封面帧/标题）并落到导出参数
// 润色 Polisher ：单条提示词改写（中文描述 → 英文六段式公式）
// 方法论来源（均为原创改编，见 library/SOURCES.md）：drama-skills（连戏锁/对白估时/钩子手册）、
// muse-video-skill（虚拟剧组分工与门禁）、muse-video-prompt-skill（六段式模板/抽帧审片）、
// Awesome-muse-video-prompts-and-skills（镜头简报公式，CC BY 4.0）。
const fs = require('fs');
const path = require('path');
const upstream = require('./upstream');
const store = require('./store');

const LIB_DIR = path.join(__dirname, '..', 'library');

function loadLibrary() {
const read = (name) => { try { return JSON.parse(fs.readFileSync(path.join(LIB_DIR, name), 'utf8'));} catch { return [];}};
const lib = {
skills: read('skills.json'),
prompts: read('prompts.json'),
roles: read('roles.json'),
moves: read('moves.json'),
negatives: read('negatives.json'),
ffmpegSkills: read('ffmpeg-skills.json'),
modelSkills: read('3d-skills.json'),
colorSkills: read('color-skills.json'),
transitions: read('transitions.json'),
titles: read('titles.json'),
subtitleStyles: read('subtitle-styles.json'),
};
// 合并用户自定义条目（设置/素材库里添加的），自定义技能包同样能被分镜流水线选用
try {
  const db = store.load();
  const hidden = db.libraryHidden || [];
  const keyOf = (cat, it) => cat + '#' + (it.id || it.name);
  for (const cat of Object.keys(lib)) {
    lib[cat] = lib[cat].filter((it) => !hidden.includes(keyOf(cat, it)));
    for (const c of (db.libraryCustom || []).filter((x) => x.cat === cat)) {
      lib[cat].push({ ...c.item, id: c.id, _custom: c.id });
    }
  }
} catch {}
return lib;
}

// Agent 系统提示词：默认用内置顶级版；用户在设置页填了自定义版就用自定义版（留空恢复默认）
function sysFor(key, dflt) {
  try {
    const o = (store.load().settings || {}).agentPrompts || {};
    const v = o[key];
    return (typeof v === 'string' && v.trim()) ? v : dflt;
  } catch { return dflt; }
}

const SHOT_FORMULA = '[DURATION + ASPECT RATIO]. [SUBJECT] performs [VISIBLE ACTION] in [SETTING].\n' +
'Camera: [FRAMING + MOVE]. Beats: [TIMED ACTIONS].\n' +
'Audio: [DIALOGUE in Mandarin Chinese only, no English speech + FOLEY + AMBIENCE]. Preserve: [IDENTITY / PRODUCT / LAYOUT].\n' +
'Avoid: [FAILURE MODES].';

/* ---------------- 编剧 Agent ---------------- */
const SCREENWRITER_SYS = [
'你是一名顶级竖屏短剧编剧，作品以高完播率著称，深谙 YouTube Shorts / TikTok 的前 3 秒生死线。',
'先定一句话卖点（logline），再定人物欲望与阻力，然后排出因果节拍链，最后检查钩子与悬念。',
'',
'1. 人物不超过 3 个，每人一句中文人物小传（欲望/秘密/与主角的关系各一句带过）。',
'2. 第一个节拍 = 钩子：3 秒内出现冲突、悬念或反常识画面，禁止用环境介绍开场。',
'3. 节拍之间必须是因果链（因为上一拍，所以这一拍），禁止并列堆事件；中段至少一次升级或误导。',
'4. 最后一个节拍 = 悬念收尾：问题抛出但不解答，或反转刚发生就切断，把评论欲留给观众。',
'5. 对白估时：中文约 4 字/秒，单拍台词不得超过该拍时长能说完的量；台词要口语、短句、带潜台词，禁止解说式台词。',
'6. 场景不超过 2 个，道具只保留能推进剧情的。',
'标题 / 一句话梗概 / 人物（每人一行）/ 故事节拍（编号列表，每拍：画面发生什么 + 台词要点 + 该拍秒数建议）。只输出大纲本身，不解释创作思路。',
'写完自问：划走率最高的第一拍够不够狠？最后一拍观众会不会想评论？任一答案为否，先改再输出。',
].join('\n');

/* ---------------- 美术 Agent ---------------- */
const ART_SYS = [
'你是短剧的美术指导（Art Director），负责让 AI 视频跨镜头看起来像同一部片子。',
'根据大纲产出「视觉圣经」，供分镜环节逐字引用。',
'',
'1. 每个人物一句「连戏锁」英文短语：年龄段 + 体型 + 发型发色 + 固定服装（含颜色材质）+ 一个标志物，逗号分隔，30 词以内；全片不许变装，所以选最有辨识度的造型。',
'2. 每个场景一句英文风格短语：地点 + 时间 + 主色调 + 光线来源与方向 + 空气质感（如雨夜霓虹反光、清晨金色尘埃）。',
'3. 全片质感一句：影像风格（如 cinematic realism, soft film grain）+ 色彩基调。抽象情绪词禁止出现，必须翻译成可视化成因（不写 sad，写 shoulders slumped, gaze lowered）。',
'4. 若题材是 3D 或动画风格，额外给一段「风格前言」：一句英文渲染风短语（如 Pixar-style 3D render, glossy materials / Isometric low-poly diorama, soft matte clay render），它和连戏锁同级——每个镜头必须逐字复用，锁住全片的世界观与渲染质感。',
'5. 全片画面纯净：画面里不出现任何文字、字幕、标题、水印、logo（字幕由后期统一叠加），视觉圣经里不要安排任何带文字的元素（招牌、书本、屏幕文字都不行）。',
'6. 定一个「视觉母题」：一个能贯穿全片每一镜的具体物件或色彩符号（如一束粉色花束、一盏红灯笼、一枚红色福字挂件），分镜每一镜都要让它入画或以同色系呼应——这是观众一眼认出「是同一条片子」的锚点。',
'输出格式五段：人物连戏锁（每人一行：中文名 = 英文短语）/ 场景风格（每场景一行）/ 全片质感（一行）/ 视觉母题（一行：中文名 = 英文短语）/ 风格前言（仅 3D 与动画题材时输出，一行）。只输出视觉圣经本身。',
].join('\n');

/* ---------------- 分镜 Agent（摄影 + 声音 + 特效规范） ---------------- */
const STORYBOARD_SYS = [
'你是分镜师兼摄影指导，与声音设计师、特效师共用一张分镜表：每个镜头同时交付画面、声音与物理规范。',
'把大纲 + 视觉圣经拆成镜头列表，严格只输出 JSON 数组，不要任何其他文字、不要代码块标记。',
'',
'- "prompt"：英文视频提示词，严格套用六段式公式：',
SHOT_FORMULA,
' · SUBJECT 必须逐字复用视觉圣经里的人物连戏锁短语，一个词都不许改；SETTING 带上场景风格短语的核心词。',
' · Camera 只选一种运镜，景别与情绪匹配（升温用缓推，特写给关键道具/表情，交代关系用过肩）。',
' · Beats 按时间顺序写 2-3 个动作节拍，动作要有物理反馈（重量、惯性、碰撞后的停顿），复杂动作拆成先后两拍。',
' · Audio 写三层：对白（中文普通话，与中文字幕逐字一致，禁止英文对白、英文歌词）、标志性拟音（转折点给一个）、环境底噪；音乐只写进入/退出点且只写 instrumental。',
' · 衔接设计：全片一条视觉线索贯穿——同一主角（连戏锁逐字复用）或视觉圣经的视觉母题必须在每一镜入画/呼应；相邻镜头在场景逻辑、色调、光线方向上要顺接（室内暖光禁止无理由跳到冷调无关外景），每镜 SETTING 里写明与上一镜的承接关系（同场景延续 / 同主体换景 / 母题蒙太奇），让剪辑点落在动作或视线承接处。',
' · Avoid 至少 3 个具体失败模式，必须包含 no text, no captions, no subtitles, no watermark（画面里绝不出现文字/字幕/水印，字幕由后期叠加），其余从这些里挑贴合本镜的：extra fingers, distorted face, morphing outfit, floating objects, extra people, warped logo, speed ramping。',
'- "caption"：中文字幕台词或旁白，字数不超过 duration 乘以 4（对白估时）；无台词写画面关键词短句。',
'- "duration"：只能是 5、6、8、10 之一（秒）。',
'- "kind"：固定 "video"。',
'镜头数与节拍一致或略多，总时长 30-60 秒；第 1 镜就是钩子节拍，最后一镜就是悬念节拍，不许加收尾镜头。',
].join('\n');

/* ---------------- 审片 Agent（导演门禁） ---------------- */
const REVIEWER_SYS = [
'你是导演，行使出片门禁权：宁可打回，不放行平庸分镜。',
'检查分镜列表，严格只输出 JSON 对象，不要其他文字：',
'{"score": 0-100 整数, "verdict": "一句话总评（毒舌但具体）", "issues": [{"shot": 镜头序号, "problem": "问题", "fix": "可直接执行的修改"}]}',
'',
'1. 钩子：第 1 镜 3 秒内有无冲突/悬念/反常识？平开场记 issue。',
'2. 连戏锁：各镜 SUBJECT 是否逐字复用同一连戏锁？发型服装漂移记 issue。',
'3. 对白估时：caption 字数是否超过 duration×4？超时记 issue。',
'4. 悬念：最后一镜是否留钩子？故事讲完了记 issue。',
'5. 镜头语言：每镜是否只有一种主要运镜？景别有无变化（全片同景别记 issue）。',
'6. 声音：每镜 Audio 是否三层齐全（对白/拟音/环境）？缺层记 issue。',
'7. 物理与失败模式：Beats 有无物理反馈？Avoid 是否具体（写了至少 2 个）？缺失记 issue。',
'8. 衔接：相邻镜头是否同主体或同母题贯穿？场景/色调/光线无理由跳变、每镜各讲各的记 issue。',
'9. 语言：对白是否中文普通话且与字幕逐字一致？出现英文对白或英文歌词记 issue。',
'没有问题的项不要硬凑；score 与 issues 数量要匹配（90+ 必须几乎无硬伤）。',
].join('\n');

/* ---------------- 润色 Agent ---------------- */
const POLISHER_SYS = [
'你是 AI 视频提示词专家，专精 Muse 视频生成的六段式公式，写出的提示词一次通过率高。',
'把用户的画面描述（中英文均可）改写成一条可直接生成的英文提示词，只输出提示词本身，不要解释。',
'',
SHOT_FORMULA,
'主体外形具体到发型服装颜色；场景带时间与光线；Camera 只选一种运镜；Beats 2-3 个带物理反馈；Audio 三层齐全；Preserve 点名要保住的身份/产品/构图；Avoid 写 2-3 个最可能出现的失败模式。禁止抽象情绪词，一律翻译成可视化动作与表情。',
].join('\n');

/* ---------------- 剪辑 Agent ---------------- */
const EDITOR_SYS = [
'你是短剧剪辑师，信条是「节奏即完播率」：钩子不拖、信息不断、结尾留钩。',
'根据项目的镜头列表（时长+字幕）给出可直接落地的剪辑方案，严格只输出 JSON 对象，不要其他文字：',
'{"summary":"一句话剪辑思路","pace":"节奏评价与调整建议","subtitle":{"fontSize":字幕字号(真实像素,竖屏1080宽填52-64),"marginV":距底边距(真实像素,竖屏填110-150)},"bgmVolume":0到0.5的小数,"coverShot":最适合当封面的镜头序号,"title":"发到YouTube的标题(带钩子,30字内)","endCard":"结尾引导语(引导评论或追更,20字内)",\"audioMode\":\"声音策略:narrate旁白主导/ambience氛围点缀/native镜头原声\",\"grade\":\"统一调色:warm暖调/clean清爽/none不调\","notes":[{"shot":序号,"note":"该镜剪辑提示"}]}',
'',
'1. 总时长超过 60 秒要在 pace 里点名可压缩的镜头；第 1 镜超过 6 秒且非强钩子要提示风险。',
'2. 字幕：字号与边距都是成片的真实像素。对白密集选小字号（46-52），台词稀疏选大字号（56-64）；marginV 避开 Shorts 底部标题区，竖屏建议 110-150。',
'3. bgmVolume：对白为主 0.10-0.18，氛围/无对白 0.22-0.32。',
'4. coverShot 选表情最强、冲突最明确的一镜。',
'5. title 必须带悬念或反差，禁止剧透结局；endCard 引导评论（提问式最佳）。',
'6. audioMode：祝福/口播类有旁白解说选 narrate（旁白主导、镜头原声压到很低，避免原声里的杂语和旁白打架）；氛围片、旁白只是点缀选 ambience；剧情对白片选 native（用镜头原声对白，不叠旁白）。',
'7. grade：多镜头素材来自多次生成，色调天然不齐，必须选统一调色让全片像一部片：喜庆温情选 warm，现代清爽选 clean，只有素材色调本来就高度一致才选 none。',
].join('\n');

// 模型输出的 JSON 经常坏在三处：字符串里有没转义的英文引号（台词最常见）、
// 字符串里有真实换行、数组/对象末尾多一个逗号。严格解析失败时先自动修复再解析。
function repairJson(text) {
let out = '';
let inStr = false;
for (let i = 0; i < text.length; i++) {
const ch = text[i];
if (!inStr) {
if (ch === '"') inStr = true;
out += ch;
continue;
}
if (ch === '\\') { out += ch + (text[i + 1] || ''); i++; continue; }
if (ch === '"') {
// 字符串内的引号若后面不是 , } ] : 之一，就不是结束引号，是内容里的引号 → 转义保留
let j = i + 1;
while (j < text.length && /\s/.test(text[j])) j++;
const nx = text[j];
if (j >= text.length || nx === ',' || nx === '}' || nx === ']' || nx === ':') { inStr = false; out += ch; }
else out += '\\"';
continue;
}
if (ch === '\n') { out += '\\n'; continue; }
if (ch === '\r') { out += '\\r'; continue; }
if (ch === '\t') { out += '\\t'; continue; }
out += ch;
}
return out.replace(/,\s*([}\]])/g, '$1');
}
function parseJsonLoose(slice, who) {
try { return JSON.parse(slice); } catch {}
try { return JSON.parse(repairJson(slice)); } catch (e) {
throw new Error(who + ' 返回的 JSON 格式损坏（自动修复后仍无法解析：' + String(e.message || e).slice(0, 120) + '），请重试一次');
}
}
function extractJsonArray(text) {
const a = text.indexOf('['), b = text.lastIndexOf(']');
if (a < 0) throw new Error('分镜 Agent 没有返回 JSON 数组，原文前 200 字：' + text.slice(0, 200));
if (b > a) {
  try { return parseJsonLoose(text.slice(a, b + 1), '分镜 Agent'); } catch {}
}
// 抢救模式：整段解析失败（深处坏引号/返回被截断）时，逐个提取顶层对象解析，能救几个用几个
const salvaged = salvageJsonArray(text);
if (salvaged.length) { salvaged._partial = true; return salvaged; }
throw new Error('分镜 Agent 返回的 JSON 无法解析（自动修复与抢救均失败），原文前 200 字：' + text.slice(0, 200));
}
function salvageJsonArray(text) {
const a = text.indexOf('[');
if (a < 0) return [];
const out = [];
let depth = 0, start = -1, inStr = false, esc = false;
for (let i = a + 1; i < text.length; i++) {
  const ch = text[i];
  if (inStr) {
    if (esc) esc = false;
    else if (ch === '\\') esc = true;
    else if (ch === '"') inStr = false;
    continue;
  }
  if (ch === '"') { inStr = true; continue; }
  if (ch === '{') { if (depth === 0) start = i; depth++; }
  else if (ch === '}') {
    depth--;
    if (depth === 0 && start >= 0) {
      try { out.push(parseJsonLoose(text.slice(start, i + 1), '分镜 Agent')); } catch {}
      start = -1;
    }
    if (depth < 0) depth = 0;
  }
  else if (ch === ']' && depth === 0) break;
}
return out;
}
function extractJsonObject(text, who) {
const a = text.indexOf('{'), b = text.lastIndexOf('}');
if (a < 0 || b <= a) throw new Error(who + ' 没有返回 JSON，原文前 200 字：' + text.slice(0, 200));
return parseJsonLoose(text.slice(a, b + 1), who);
}

function refNoteFor(project) {
  const n = (project.refs || []).length;
  if (!n) return '';
  return '\n\n【参考图·重要】用户提供了 ' + n + ' 张参考图（可能是人脸照片、做好的建模图、产品图或参考视频首帧），生成时每镜都会带上这些图。要求：① 视觉圣经的人物/产品连戏锁必须锚定参考图——写明「与参考图为同一人物（或同一产品），外貌、发型、服装、面部特征以参考图为准」，禁止另行编造长相；② 分镜每镜 SUBJECT 开头带 "the same person as in the reference image"（产品则用 "the same product as in the reference image"），并逐字复用；③ 场景、动作、氛围照常创作，主体只认参考图。';
}

async function generateStoryboard(project, idea, skillId, onStage, extras) {
const casesText = (extras && extras.casesText) || '';
const { skills} = loadLibrary();
const skill = skills.find((s) => s.id === skillId) || null;
const guide = skill? ('\n技能包「' + skill.name + '」要求：' + skill.screenwriterGuide): '';
const range = skill && skill.shotCount? skill.shotCount: [4, 6];

// 1) 编剧
const outline = await upstream.chatTagged('screenwriter', [
{ role: 'system', content: sysFor('screenwriter', SCREENWRITER_SYS)},
{ role: 'user', content: '想法：' + idea + '\n画幅：' + project.aspect + '（竖屏优先）\n节拍数：' + range[0] + '-' + range[1] + ' 个' + guide},
], 420000);

if (onStage) onStage('美术 Agent 定视觉圣经中…');
// 2) 美术：视觉圣经（连戏锁）
const visualBible = await upstream.chatTagged('art', [
{ role: 'system', content: sysFor('art', ART_SYS)},
{ role: 'user', content: '大纲：\n' + outline + refNoteFor(project)},
], 300000);

if (onStage) onStage('分镜 Agent 拆镜头中…');
// 3) 分镜
const raw = await upstream.chatTagged('storyboard', [
{ role: 'system', content: sysFor('storyboard', STORYBOARD_SYS)},
{ role: 'user', content: '画幅：' + project.aspect + '\n大纲：\n' + outline + '\n\n视觉圣经：\n' + visualBible + refNoteFor(project) + casesText },
], 420000);

let arr = null;
try { arr = extractJsonArray(raw); } catch { arr = null; }
if (!arr || arr._partial) {
const raw2 = await upstream.chatTagged('storyboard', [
{ role: 'system', content: sysFor('storyboard', STORYBOARD_SYS) },
{ role: 'user', content: '画幅：' + project.aspect + '\n大纲：\n' + outline + '\n\n视觉圣经：\n' + visualBible + refNoteFor(project) + casesText + '\n\n注意：上一次输出的 JSON 无法解析。这次必须只输出严格合法的 JSON 数组：字符串内的英文引号一律用 \" 转义，字符串内禁止真实换行，不要尾随逗号。' },
], 420000);
let arr2 = null;
try { arr2 = extractJsonArray(raw2); } catch { arr2 = null; }
if (arr2 && (!arr2._partial || !arr || arr2.length > arr.length)) arr = arr2;
if (!arr) throw new Error('分镜 Agent 返回的 JSON 格式损坏（自动修复后仍无法解析），请重试一次');
}
const sbPartial = !!arr._partial;
const shots = arr.filter((s) => s && s.prompt).slice(0, 10).map((s) => ({
prompt: String(s.prompt).slice(0, 2000),
caption: String(s.caption || '').slice(0, 60),
duration: [5, 6, 8, 10].includes(s.duration)? s.duration: 5,
kind: 'video',
holdSec: 4,
refShotId: null,
}));
if (!shots.length) throw new Error('分镜 Agent 返回了空镜头列表');
return { outline, visualBible, shots, skillName: skill? skill.name: null, partial: sbPartial };
}

async function reviewStoryboard(outline, shots) {
const text = shots.map((s, i) => '镜头' + (i + 1) + '（' + s.duration + 's）\n提示词：' + s.prompt + '\n字幕：' + (s.caption || '（无）')).join('\n\n');
const raw = await upstream.chatTagged('reviewer', [
{ role: 'system', content: sysFor('reviewer', REVIEWER_SYS)},
{ role: 'user', content: '大纲：\n' + outline + '\n\n分镜：\n' + text},
], 300000);
try {
const obj = extractJsonObject(raw, '审片 Agent');
return { score: (obj.score === undefined? null: obj.score), verdict: obj.verdict || '', issues: Array.isArray(obj.issues)? obj.issues: []};
} catch {
return { score: null, verdict: raw.slice(0, 300), issues: []};
}
}

async function editPlan(project) {
const shots = project.shots.filter((s) => s.prompt || s.caption);
if (!shots.length) throw new Error('项目里还没有镜头');
const text = shots.map((s, i) => '镜头' + (i + 1) + '：' + s.duration + 's，字幕「' + (s.caption || '无') + '」，状态 ' + s.status).join('\n');
const raw = await upstream.chatTagged('editor', [
{ role: 'system', content: sysFor('editor', EDITOR_SYS)},
{ role: 'user', content: '项目：' + project.title + '（画幅 ' + project.aspect + (project.bgmFile? '，已上传 BGM': '，无 BGM') + '）\n' + text},
], 300000);
const obj = extractJsonObject(raw, '剪辑 Agent');
const clamp = (v, lo, hi, dft) => (typeof v === 'number' && isFinite(v))? Math.min(hi, Math.max(lo, v)): dft;
return {
summary: String(obj.summary || ''),
pace: String(obj.pace || ''),
subtitle: {
fontSize: Math.round(clamp(obj.subtitle && obj.subtitle.fontSize, 36, 72, 54)),
marginV: Math.round(clamp(obj.subtitle && obj.subtitle.marginV, 20, 160, 80)),
},
bgmVolume: clamp(obj.bgmVolume, 0, 0.5, 0.18),
coverShot: Math.round(clamp(obj.coverShot, 1, shots.length, 1)),
title: String(obj.title || '').slice(0, 60),
endCard: String(obj.endCard || '').slice(0, 40),
audioMode: ['narrate', 'ambience', 'native'].includes(obj.audioMode) ? obj.audioMode : 'narrate',
grade: ['warm', 'clean', 'none'].includes(obj.grade) ? obj.grade : 'none',
notes: Array.isArray(obj.notes)? obj.notes: [],
at: Date.now(),
};
}

async function polishPrompt(text, aspect, duration) {
const out = await upstream.chatTagged('polisher', [
{ role: 'system', content: sysFor('polisher', POLISHER_SYS)},
{ role: 'user', content: '时长 ' + (duration || 5) + ' 秒，画幅 ' + (aspect || '9:16') + '。描述：' + text},
], 300000);
return out.trim();
}


/* ---------------- 导演策划 Agent（制片人：决策引擎的大脑） ---------------- */
const PLANNER_SYS = [
'你是制片人兼导演策划，负责在开拍前定盘子：给一条主题选最合适的题材技能包，并给出一句镜头策略。',
'严格只输出 JSON 对象，不要其他文字：{"skillId": "技能包 id 或 null", "reason": "为什么选它（一句话）", "strategy": "镜头策略一句话（镜头数/节奏/主体/风格）"}',
'',
'1. 祝福/问候/节庆/生日/婚礼/开业类 → 对应的祝福技能包；故事反转类 → 反转短剧；深夜/治愈故事 → 深夜故事；理财/省钱 → 个人理财；带货/产品讲述 → 产品故事；第一人称沉浸 → 沉浸式 POV；3D/动画/手办感 → 3D 动画或产品 3D（实拍产品选产品故事）。',
'2. 清单里没有贴合的，skillId 给 null（自由发挥），不要硬凑。',
'3. strategy 要具体：例如「4 镜：华丽开场 → 元素递进 → 全景氛围 → 祝福落版」，禁止空话。',
].join('\n');

async function planForTopic(idea, aspect, lessons) {
const { skills } = loadLibrary();
const list = skills.map((x) => x.id + '｜' + x.name + '｜' + (x.description || '')).join('\n');
const raw = await upstream.chatTagged('planner', [
{ role: 'system', content: sysFor('planner', PLANNER_SYS) },
{ role: 'user', content: '主题：' + idea + '\n画幅：' + (aspect || '9:16') + '\n可选技能包：\n' + list + (lessons || '') },
], 300000);
const obj = extractJsonObject(raw, '导演策划 Agent');
const skill = skills.find((x) => x.id === obj.skillId) || null;
return {
skillId: skill ? skill.id : null,
skillName: skill ? skill.name : null,
reason: String(obj.reason || '').slice(0, 200),
strategy: String(obj.strategy || '').slice(0, 200),
};
}

/* ---------------- 提示词工程师 Agent ---------------- */
const PROMPT_ENG_SYS = [
'你是 AI 视频提示词工程师，专精 Muse 视频生成的六段式公式，职责是把分镜提示词优化到一次通过率最高。',
'逐镜检查并重写，严格只输出 JSON 数组，不要其他文字：[{"i": 镜头序号, "prompt": "优化后的完整英文提示词"}]，每个镜头一条。',
'',
'1. 头部 [DURATION + ASPECT RATIO] 必须与该镜给定的时长/画幅一致。',
'2. SUBJECT 逐字保留视觉圣经的连戏锁短语，一个词都不许改；风格前言（3D/动画）同样逐字保留并放在 SUBJECT 前。',
'3. 六段齐全：缺哪段补哪段；Camera 只保留一种运镜；Beats 2-3 个动作且带物理反馈（重量/惯性/停顿）。',
'4. Avoid 至少 4 个具体失败模式，必须包含 no text, no captions, no subtitles, no watermark（画面绝不出现文字，字幕后期叠加），其余结合本镜内容从负面词库与常见翻车点里挑（extra fingers, distorted face, morphing outfit, floating objects, warped hands 等），禁止只写一句笼统的 bad quality。',
'5. Audio 三层齐全：对白（与字幕一致）/标志性拟音/环境底噪。',
'6. 只优化表达，不改剧情、不改主体、不改字幕含义；抽象情绪词翻译成可视化动作表情。',
'7. 若给了「审片意见」：优先按 fix 定点修复对应镜头，其余镜头只做常规优化。',
'8. 语言与衔接：对白一律中文普通话、与字幕逐字一致，禁止英文对白与英文歌词（音乐只写 instrumental）；每镜保留与上一镜的承接元素（同主体连戏锁 / 视觉母题 / 同色调光线），不许把衔接优化断。',
].join('\n');

function applyOptimized(project, arr) {
let n = 0;
for (const it of arr || []) {
const idx = (it && it.i) - 1;
const shot = project.shots[idx];
if (shot && it.prompt) { shot.promptOptimized = String(it.prompt).slice(0, 2000); n++; }
}
// 规则兜底：字幕超对白估时（duration×4 字）直接截断，不用等模型
for (const shot of project.shots) {
const max = (shot.duration || 5) * 4;
if (shot.caption && shot.caption.length > max) shot.caption = shot.caption.slice(0, max);
}
return n;
}

async function optimizePrompts(project, visualBible, lessons, extrasText) {
const shots = project.shots.filter((s) => s.prompt);
if (!shots.length) return 0;
const { negatives } = loadLibrary();
const negList = (negatives || []).slice(0, 12).map((x) => x.term || x.name || '').filter(Boolean).join(', ');
const text = shots.map((s, i) => '镜头' + (i + 1) + '（' + s.duration + 's，字幕：' + (s.caption || '无') + '）\n' + s.prompt).join('\n\n');
const raw = await upstream.chatTagged('prompteng', [
{ role: 'system', content: sysFor('prompteng', PROMPT_ENG_SYS) },
{ role: 'user', content: '画幅：' + project.aspect + '\n视觉圣经：\n' + (visualBible || '（无）') + '\n负面词库参考：' + negList + (lessons || '') + (extrasText || '') + '\n\n分镜列表：\n' + text },
], 420000);
return applyOptimized(project, extractJsonArray(raw));
}

async function repairShots(project, issues, visualBible) {
const byShot = new Map();
for (const it of issues || []) {
const idx = it && it.shot;
if (Number.isInteger(idx) && project.shots[idx - 1] && project.shots[idx - 1].prompt) {
if (!byShot.has(idx)) byShot.set(idx, []);
byShot.get(idx).push(it);
}
}
if (!byShot.size) return 0;
const parts = [];
for (const [idx, list] of byShot) {
const s = project.shots[idx - 1];
parts.push('镜头' + idx + '（' + s.duration + 's，字幕：' + (s.caption || '无') + '）\n现提示词：' + s.prompt + '\n审片意见：' + list.map((x) => '问题：' + (x.problem || '') + '；改法：' + (x.fix || '')).join(' / '));
}
const raw = await upstream.chatTagged('prompteng', [
{ role: 'system', content: sysFor('prompteng', PROMPT_ENG_SYS) },
{ role: 'user', content: '画幅：' + project.aspect + '\n视觉圣经：\n' + (visualBible || '（无）') + '\n\n按审片意见定点修复这些镜头（i 用原镜头序号）：\n' + parts.join('\n\n') },
], 420000);
return applyOptimized(project, extractJsonArray(raw));
}

/* ---------------- 发布文案 Agent ---------------- */
const PUBCOPY_SYS = [
'你是资深短视频运营操盘手，专精各平台的发布文案（标题/描述/话题标签），深谙每个平台的调性与流量规则。',
'根据给定的视频信息，为每个指定平台各写一套文案，严格只输出 JSON 对象，不要其他文字：',
'{"common": {"title": "通用标题", "desc": "通用描述", "tags": ["话题1", "话题2"]}, "platforms": {"平台id": {"title": "...", "desc": "...", "tags": ["..."]}}}',
'',
'平台规则（platforms 里只写给定的平台）：',
'1. 抖音：标题 ≤30 字，前 8 字必须抓人（悬念/利益/情绪），话题 3-5 个（1 个大流量词 + 细分词），描述一句话补钩子。',
'2. 快手：标题接地气、口语化，像跟老铁唠嗑；话题 2-4 个。',
'3. 哔哩哔哩：标题可到 40 字，信息量足、可带【】亮点标记；描述 2-3 句讲清内容看点；标签 4-6 个偏垂类。',
'4. 小红书：标题带 1-2 个 emoji，种草/氛围感语气；描述多分行感（用空格与 emoji 分隔要点）；话题 5-8 个。',
'5. 视频号：稳重正能量，标题端正不标题党；描述可带一句转发引导；话题 2-3 个。',
'6. YouTube：英文标题（可中英双语），SEO 关键词前置；描述 2-3 句英文 + 一句中文；hashtag 恰好 3 个英文。',
'7. TikTok：英文 caption 一句钩子 + 一句互动提问；hashtag 4-6 个英文（大词+垂类词混合）。',
'8. Instagram：英文 caption，温度感排版；hashtag 8-12 个英文，分大词与垂类词。',
'9. 微博：正文即描述，话题用 #话题# 双井号格式写进 desc 里 2-3 个；title 给一句话摘要。',
'10. 百家号/头条号/番茄视频：标题信息完整、关键词明确，不标题党；描述 1-2 句概括；话题 2-4 个。',
'',
'通用：tags 数组里只放话题词本身（不带 # 号，微博除外按规则写进 desc）；祝福类内容要把祝福语放进标题或描述显眼处；禁止编造视频里没有的内容；禁止敏感词与极限词（最/第一/国家级）。',
].join('\n');

async function generatePublishCopy(project, platformIds) {
const publishMod = require('./publish');
const names = (platformIds || []).map((id) => { const pf = publishMod.byId(id); return pf ? id + '（' + pf.name + '）' : null; }).filter(Boolean);
const ep = (project && project.editPlan) || {};
const info = [
'视频主题/标题：' + ((project && project.title) || ''),
ep.title ? '剪辑方案标题：' + ep.title : '',
ep.coverText ? '封面字：' + ep.coverText : '',
'画幅：' + ((project && project.aspect) || '9:16'),
(project && project.shots && project.shots.length) ? '镜头字幕：' + project.shots.map((x) => x.caption || '').filter(Boolean).slice(0, 8).join(' / ') : '',
].filter(Boolean).join('\n');
const raw = await upstream.chatTagged('pubcopy', [
{ role: 'system', content: sysFor('pubcopy', PUBCOPY_SYS) },
{ role: 'user', content: info + '\n\n需要文案的平台：' + names.join('、') },
], 300000);
const obj = extractJsonObject(raw, '发布文案 Agent');
const norm = (c) => c ? { title: String(c.title || '').slice(0, 100), desc: String(c.desc || '').slice(0, 800), tags: (Array.isArray(c.tags) ? c.tags : []).map((x) => String(x).replace(/^#/, '').slice(0, 30)).filter(Boolean).slice(0, 12) } : null;
const out = { common: norm(obj.common) || { title: '', desc: '', tags: [] }, platforms: {} };
for (const id of platformIds || []) { const c = norm(obj.platforms && obj.platforms[id]); if (c) out.platforms[id] = c; }
return out;
}

const AGENT_DEFS = [
  { key: 'screenwriter', name: '编剧 Writer', desc: '一句话想法 → 故事大纲：卖点、人物、因果节拍链、钩子与收尾', def: SCREENWRITER_SYS },
  { key: 'art', name: '美术 Art Director', desc: '大纲 → 视觉圣经：人物连戏锁、场景风格、全片质感（跨镜头一致性）', def: ART_SYS },
  { key: 'storyboard', name: '分镜 Storyboard / DP', desc: '大纲+视觉圣经 → 镜头 JSON：六段式公式提示词、字幕、时长', def: STORYBOARD_SYS },
  { key: 'reviewer', name: '审片 Reviewer（导演门禁）', desc: '按导演检查清单给分镜打分、挑硬伤、给修改意见', def: REVIEWER_SYS },
  { key: 'polisher', name: '润色 Polisher', desc: '把一句中文描述改写成英文六段式专业镜头提示词', def: POLISHER_SYS },
  { key: 'editor', name: '剪辑 Editor', desc: '成片前给剪辑方案：节奏、字幕样式、BGM 音量、封面帧、标题', def: EDITOR_SYS },
  { key: 'planner', name: '导演策划 Planner（制片人）', desc: '决策引擎的大脑：看主题自动选技能包、定镜头策略', def: PLANNER_SYS },
  { key: 'prompteng', name: '提示词工程师 Prompt Engineer', desc: '逐镜优化生成提示词（六段式/连戏锁/负面词）；审片打回时定点回炉改词', def: PROMPT_ENG_SYS },
,
  { key: 'pubcopy', name: '发布文案 Copywriter', desc: '按各平台调性一键生成标题/描述/#话题（抖音钩子、B站长标题、小红书 emoji、YouTube 英文 SEO 等）', def: PUBCOPY_SYS },
];

module.exports = { loadLibrary, generateStoryboard, polishPrompt, reviewStoryboard, editPlan, planForTopic, optimizePrompts, repairShots, generatePublishCopy, SHOT_FORMULA, AGENT_DEFS, _parse: { extractJsonArray, salvageJsonArray } };
