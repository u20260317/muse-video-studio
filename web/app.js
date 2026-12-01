'use strict';
let state = null;
let library = null;
let currentId = null;
const openExports = new Set(); // 成片库：哪些卡片展开了详情（重渲染后保持）
const $ = (id) => document.getElementById(id);

function toast(msg, isErr) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'show' + (isErr ? ' err' : '');
  setTimeout(() => { t.className = ''; }, 3400);
}
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
  return json;
}
async function reloadLibrary() {
  try { library = await api('GET', '/api/library'); renderLibrary(); } catch {}
}
async function refresh() {
  state = await api('GET', '/api/state');
  if (!library) {
    try { library = await api('GET', '/api/library'); renderLibrary(); } catch {}
  }
  render();
  renderBatches();
  if (currentView === 'publish') renderPublishes();
  if (currentView === 'dashboard') renderDashboard();
  const mcpEl = $('mcpConfig');
  if (mcpEl && state.appInfo && state.appInfo.mcpPath) {
    const cfg = { mcpServers: { 'muse-video-studio': { command: state.appInfo.exePath, args: [state.appInfo.mcpPath], env: { ELECTRON_RUN_AS_NODE: '1' } } } };
    const txt = JSON.stringify(cfg, null, 2);
    if (mcpEl.textContent !== txt) mcpEl.textContent = txt;
  }
}
function skillStatText(id) {
  const st = state && state.memory && state.memory.skillStats && state.memory.skillStats[id];
  if (!st || !st.runs) return '';
  return '（战绩 ' + st.runs + ' 次' + (st.avgScore !== null && st.avgScore !== undefined ? ' · 均分 ' + st.avgScore : '') + '）';
}
function renderLibrary() {
  if (!library) return;
  const sel = $('aiSkill');
  sel.innerHTML = '<option value="">无技能包（自由发挥）</option>';
  for (const s of library.skills) {
    const o = document.createElement('option');
    o.value = s.id; o.textContent = '技能：' + s.name + skillStatText(s.id); o.title = s.description || '';
    sel.appendChild(o);
  }
  const lib = $('promptLib');
  lib.innerHTML = '';
  for (const item of library.prompts) {
    const div = document.createElement('div');
    div.className = 'libitem';
    const t = document.createElement('div');
    t.className = 't';
    t.textContent = `[${item.category}] ${item.name} · ${item.duration}s · ${item.aspect}`;
    const p = document.createElement('div');
    p.className = 'p'; p.textContent = item.prompt;
    const row = document.createElement('div');
    row.className = 'row';
    const use = document.createElement('button');
    use.className = 'btn small primary'; use.textContent = '套用';
    use.onclick = () => {
      $('nsPrompt').value = item.prompt;
      $('nsDuration').value = String(item.duration || 5);
      $('nsPrompt').scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('已填入，可改后再添加');
    };
    const s = document.createElement('span');
    s.className = 's'; s.textContent = '来源：' + (item.source || '内置');
    row.appendChild(use); row.appendChild(s);
    div.appendChild(t); div.appendChild(p); div.appendChild(row);
    lib.appendChild(div);
  }
  // 虚拟剧组
  const rl = $('roleLib');
  rl.innerHTML = '';
  for (const r of library.roles || []) {
    const div = document.createElement('div');
    div.className = 'libitem';
    const t = document.createElement('div');
    t.className = 't'; t.textContent = r.name;
    const p = document.createElement('div');
    p.className = 'p'; p.textContent = r.duty + '｜要点：' + (r.keyRules || []).join('；');
    div.appendChild(t); div.appendChild(p);
    rl.appendChild(div);
  }
  // 运镜库 / 负面词库：点击追加片段到提示词框
  const fillChips = (el, items, makeText) => {
    el.innerHTML = '';
    for (const it of items || []) {
      const b = document.createElement('button');
      b.className = 'btn small ghost'; b.textContent = it.name; b.title = it.en + (it.use ? '｜' + it.use : '');
      b.onclick = () => {
        const ta = $('nsPrompt');
        ta.value = (ta.value ? ta.value.replace(/\s+$/, '') + ' ' : '') + makeText(it);
        ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
        toast('已追加：' + it.name);
      };
      el.appendChild(b);
    }
  };
  fillChips($('moveLib'), library.moves, (it) => 'Camera: ' + it.en + '.');
  fillChips($('negLib'), library.negatives, (it) => 'Avoid: ' + it.en + '.');
  // FFmpeg 技能库
  const renderRecipes = (el, items, getCode, getDesc) => {
    el.innerHTML = '';
    for (const s of items || []) {
      const div = document.createElement('div');
      div.className = 'libitem';
      const t = document.createElement('div');
      t.className = 't'; t.textContent = s.name;
      const p = document.createElement('div');
      p.className = 'p'; p.textContent = getDesc(s);
      const code = document.createElement('div');
      code.className = 'p'; code.style.fontFamily = 'monospace'; code.style.wordBreak = 'break-all'; code.style.whiteSpace = 'pre-wrap'; code.textContent = getCode(s);
      const cp = document.createElement('button');
      cp.className = 'btn small ghost'; cp.textContent = '复制';
      cp.onclick = async () => {
        try { await navigator.clipboard.writeText(getCode(s)); toast('已复制'); }
        catch { toast('复制失败，手动选中复制', true); }
      };
      div.appendChild(t); div.appendChild(p); div.appendChild(code); div.appendChild(cp);
      el.appendChild(div);
    }
  };
  renderRecipes($('ffmpegLib'), library.ffmpegSkills, (s) => s.cmd, (s) => s.scene);
  renderRecipes($('modelLib'), library.modelSkills, (s) => s.code, (s) => s.scene);
  renderRecipes($('colorLib'), library.colorSkills, (s) => s.vf, (s) => s.scene);
  renderRecipes($('transLib'), library.transitions, (s) => s.cmd, (s) => s.scene);
  renderRecipes($('titleLib'), library.titles, (s) => s.example, (s) => '公式：' + s.formula);
  renderRecipes($('subStyleLib'), library.subtitleStyles, (s) => s.style, (s) => s.scene);
  const bs = $('batchSkill');
  if (bs) {
    const cur = bs.value;
    bs.innerHTML = '<option value="">🤖 导演自动选包（推荐）</option>';
    for (const sk of library.skills) {
      const o = document.createElement('option');
      o.value = sk.id; o.textContent = '技能：' + sk.name + skillStatText(sk.id); o.title = sk.description || '';
      bs.appendChild(o);
    }
    bs.value = cur;
  }
  renderCustomLib();
}
function currentProject() {
  return state && state.projects.find((p) => p.id === currentId);
}
const STATUS_TEXT = { idle: '未生成', queued: '排队中', generating: '生成中', done: '已完成', failed: '失败' };

function render() {
  if (!state) return;
  // 环境指示
  const ff = $('ffmpegState');
  if (state.env.ffmpeg.ok) { ff.textContent = 'FFmpeg：就绪'; ff.className = 'pill ok'; }
  else { ff.textContent = 'FFmpeg：未找到'; ff.className = 'pill bad'; }
  if (state.upstreamHint) $('upstreamHint').textContent = '⚠ ' + state.upstreamHint;
  const usEl = $('upstreamStatus');
  if (usEl) usEl.textContent = state.upstreamStatus ? ('引擎状态：' + state.upstreamStatus.message) : '';

  // 项目列表
  const pl = $('projectList');
  pl.innerHTML = '';
  for (const p of state.projects) {
    const li = document.createElement('li');
    if (p.id === currentId) li.className = 'active';
    const done = p.shots.filter((s) => s.status === 'done').length;
    li.innerHTML = '';
    li.append(document.createTextNode(p.title));
    const sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = `${p.aspect} · ${p.shots.length} 个镜头 · 已完成 ${done}`;
    li.appendChild(sub);
    const pdel = document.createElement('span');
    pdel.className = 'pdel'; pdel.textContent = '×'; pdel.title = '删除项目';
    pdel.onclick = async (ev) => {
      ev.stopPropagation();
      if (!confirm('删除项目「' + p.title + '」？（已生成素材文件保留在 data/media）')) return;
      try { await api('DELETE', '/api/projects/' + p.id); if (currentId === p.id) currentId = null; refresh(); } catch (e) { toast(e.message, true); }
    };
    li.appendChild(pdel);
    li.onclick = () => { currentId = p.id; showView('studio'); render(); };
    pl.appendChild(li);
  }
  // 成片库（卡片网格）
  const grid = $('exportGrid');
  grid.innerHTML = '';
  const nec = $('navExportCount');
  if (nec) { nec.textContent = state.exports.length; nec.classList.toggle('hidden', !state.exports.length); }
  const ee = $('exportEmpty');
  if (ee) ee.classList.toggle('hidden', state.exports.length > 0);
  const edh2 = $('exportsDirHint');
  if (edh2 && state.exportsDir) { edh2.textContent = '📁 输出文件夹：' + (state.exportsDirRel || state.exportsDir); edh2.title = state.exportsDir; }
  for (const ex of state.exports) {
    const card = document.createElement('div');
    card.className = 'export-card';
    if (ex.coverFile) {
      const img = document.createElement('img');
      img.className = 'cover'; img.src = '/exports/' + ex.coverFile; img.alt = '封面';
      card.appendChild(img);
    }
    const a = document.createElement('a');
    a.href = '/exports/' + ex.file; a.target = '_blank'; a.className = 'export-title';
    a.textContent = '⬇ ' + (ex.projectTitle || '成片');
    card.appendChild(a);
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = `${new Date(ex.createdAt).toLocaleString()} · ${ex.shotsUsed} 镜头 · ${ex.duration ? ex.duration.toFixed(1) + 's' : ''}`;
    if (ex.qc) {
      const q = document.createElement('div');
      q.className = 'badge' + (ex.qc.ok ? ' done' : ' failed');
      q.style.marginTop = '4px';
      q.textContent = ex.qc.ok ? '✅ 质检通过' : '⚠️ 质检：' + (ex.qc.warnings || []).join('、');
      card.appendChild(q);
    }
    card.appendChild(sub);
    // 生成进度条：所属项目还有镜头在排队/生成时显示，宽度锁在卡片内
    const projOf = (state.projects || []).find((x) => x.id === ex.projectId);
    if (projOf && (projOf.shots || []).length) {
      const total = projOf.shots.length;
      const active = projOf.shots.filter((s) => s.status === 'queued' || s.status === 'generating').length;
      const done = projOf.shots.filter((s) => s.status === 'done').length;
      if (active > 0) {
        const pct = Math.max(2, Math.round((done / total) * 100));
        const bar = document.createElement('div');
        bar.className = 'exp-progress';
        const fill = document.createElement('i');
        fill.style.width = pct + '%';
        bar.appendChild(fill);
        const cap = document.createElement('div');
        cap.className = 'exp-progress-cap';
        cap.textContent = '生成中 ' + done + '/' + total + ' 镜头 · ' + pct + '%';
        card.appendChild(bar);
        card.appendChild(cap);
      }
    }
    // 详情区（默认收起，点「详情」展开）：链接 + 全部成片工具都收纳在这里
    const details = document.createElement('div');
    details.className = 'exp-details';
    const links = document.createElement('div');
    links.className = 'row';
    if (ex.srtFile) {
      const sa = document.createElement('a');
      sa.href = '/exports/' + ex.srtFile; sa.target = '_blank'; sa.textContent = '字幕 SRT'; sa.className = 'mini-link';
      links.appendChild(sa);
    }
    if (ex.coverFile) {
      const ca = document.createElement('a');
      ca.href = '/exports/' + ex.coverFile; ca.target = '_blank'; ca.textContent = '封面图'; ca.className = 'mini-link';
      links.appendChild(ca);
    }
    if (links.children.length) details.appendChild(links);
    if (/\.mp4$/i.test(ex.file)) {
      const tools = document.createElement('div');
      tools.className = 'row wrap'; tools.style.marginTop = '6px';
      for (const [tool, label] of [['thumbnail', '截封面'], ['loudnorm', '响度标准化'], ['compress', '压缩版'], ['grade-film', '调色·胶片'], ['grade-teal', '调色·青橙'], ['grade-vivid', '调色·鲜活'], ['grade-threat', '调色·悬疑'], ['grade-kodak', '调色·怀旧']]) {
        const b = document.createElement('button');
        b.className = 'btn small ghost'; b.textContent = label;
        b.onclick = async (ev) => {
          ev.stopPropagation();
          b.disabled = true; b.textContent = '处理中…';
          try {
            const r = await api('POST', `/api/exports/${ex.id}/tool`, { tool });
            toast('已生成：' + r.file); refresh();
          } catch (e) { toast(e.message, true); }
          b.disabled = false; b.textContent = label;
        };
        tools.appendChild(b);
      }
      const advTools = [
        ['trim', '✂ 裁剪', () => { const s1 = prompt('开始秒', '0'); if (s1 === null) return null; const s2 = prompt('结束秒', '10'); if (s2 === null) return null; return { start: parseFloat(s1) || 0, end: parseFloat(s2) || 0 }; }],
        ['speed', '⏩ 变速', () => { const v = prompt('倍率（0.5 / 0.75 / 1.25 / 1.5 / 2）', '1.5'); return v === null ? null : { rate: parseFloat(v) || 1.5 }; }],
        ['flip', '🔀 翻转', () => { const v = prompt('方向：h = 水平镜像，v = 上下翻转', 'h'); return v === null ? null : { mode: String(v).trim().toLowerCase() === 'v' ? 'v' : 'h' }; }],
        ['rotate', '🔄 旋转', () => { const v = prompt('角度（90 / 180 / 270）', '90'); return v === null ? null : { deg: parseInt(v, 10) || 90 }; }],
        ['aspect', '🖼 转画幅', () => { const v = prompt('目标画幅（9:16 / 16:9 / 1:1），模糊背景填充', '16:9'); return v === null ? null : { to: String(v).trim() }; }],
        ['gif', '🎞 GIF', () => ({})],
        ['audio', '🎵 提音频', () => ({})],
        ['watermark', '©️ 水印', () => { const v = prompt('水印文字（右上角）', ''); return v === null || !v.trim() ? null : { text: v.trim() }; }],
        ['covertitle', '🅰 大字封面', () => { const v = prompt('封面大字（16 字内）', ''); return v === null || !v.trim() ? null : { text: v.trim() }; }],
        ['custom', '🛠 自定义命令', () => { const v = prompt('FFmpeg 命令模板，用 {in} 和 {out} 占位。例：\nffmpeg -i {in} -vf eq=saturation=1.4 -c:a copy {out}', ''); return v === null || !v.trim() ? null : { cmd: v.trim() }; }],
      ];
      for (const [tool, label, getParams] of advTools) {
        const b = document.createElement('button');
        b.className = 'btn small ghost'; b.textContent = label;
        b.onclick = async (ev) => {
          ev.stopPropagation();
          const params = getParams();
          if (params === null) return;
          b.disabled = true; b.textContent = '处理中…';
          try {
            const r = await api('POST', '/api/exports/' + ex.id + '/tool', { tool, params });
            toast('已生成：' + r.file); refresh();
          } catch (e) { toast(e.message, true); }
          b.disabled = false; b.textContent = label;
        };
        tools.appendChild(b);
      }
      const pubBtn = document.createElement('button');
      pubBtn.className = 'btn small primary'; pubBtn.textContent = '📤 发布';
      pubBtn.onclick = (ev) => {
        ev.stopPropagation();
        showView('publish');
        renderPublishes();
        const sel = $('pubExport');
        if (sel) sel.value = ex.id;
        const proj = (state.projects || []).find((x) => x.id === ex.projectId);
        if (proj && proj.editPlan && proj.editPlan.title) $('pubTitle').value = proj.editPlan.title;
        toast('已带入发布页，勾选平台后点「创建发布任务」');
      };
      tools.appendChild(pubBtn);
      details.appendChild(tools);
    }
    if (details.children.length) {
      const tgl = document.createElement('button');
      tgl.className = 'btn small ghost exp-toggle';
      const paint = () => {
        const open = openExports.has(ex.id);
        details.classList.toggle('hidden', !open);
        tgl.textContent = open ? '收起 ▴' : '详情 · 工具 ▾';
      };
      tgl.onclick = (ev) => {
        ev.stopPropagation();
        if (openExports.has(ex.id)) openExports.delete(ex.id); else openExports.add(ex.id);
        paint();
      };
      paint();
      card.appendChild(tgl);
      card.appendChild(details);
    }
    grid.appendChild(card);
  }

  const p = currentProject();
  $('emptyStage').classList.toggle('hidden', !!p);
  $('projectStage').classList.toggle('hidden', !p);
  if (!p) return;
  $('projTitle').textContent = p.title;
  const trSel = $('projTransition');
  if (trSel && trSel.dataset.for !== p.id) { trSel.value = p.transition || ''; trSel.dataset.for = p.id; }
  const epb = $('editPlanBox');
  if (p.editPlan) { epb.textContent = formatEditPlan(p.editPlan); epb.classList.remove('hidden'); }
  else { epb.classList.add('hidden'); epb.textContent = ''; }
  const apEl = $('agentProgress');
  if (apEl) {
    if (p.agentProgress && p.agentProgress.stage) {
      const secs = Math.max(0, Math.round((Date.now() - (p.agentProgress.startedAt || p.agentProgress.at)) / 1000));
      apEl.textContent = '⏳ ' + p.agentProgress.stage + '（已 ' + secs + ' 秒 · 四个 Agent 轮流干活，整条约 1-2 分钟）';
      apEl.classList.remove('hidden');
    } else apEl.classList.add('hidden');
  }
  const dEl = $('decisionBox');
  if (dEl) {
    const ds = p.decisions || [];
    if (ds.length) {
      dEl.innerHTML = '';
      const dh = document.createElement('div');
      dh.className = 'dec-head';
      dh.textContent = '🧠 决策引擎日志' + (p.lastReview ? ' · 最近审片：' + (p.lastReview.score === null || p.lastReview.score === undefined ? '—' : p.lastReview.score + ' 分') + (p.lastReview.verdict ? '（' + p.lastReview.verdict + '）' : '') : '');
      dEl.appendChild(dh);
      for (const d of ds.slice(0, 14)) {
        const row = document.createElement('div');
        row.className = 'dec-item';
        const tm = document.createElement('span');
        tm.className = 'dec-time'; tm.textContent = new Date(d.at).toLocaleTimeString();
        row.appendChild(tm);
        row.appendChild(document.createTextNode(d.text));
        dEl.appendChild(row);
      }
      dEl.classList.remove('hidden');
    } else dEl.classList.add('hidden');
  }
  const edh = $('exportsDirHint');
  if (edh && state.exportsDir) { edh.textContent = '📁 ' + (state.exportsDirRel || state.exportsDir); edh.title = state.exportsDir; }
    $('projAspect').textContent = p.aspect + (p.aspect === '9:16' ? ' · Shorts' : '');
  $('bgmName').textContent = p.bgmFile ? '已设置 BGM' : '';
  const pt = $('projTts');
  if (pt) pt.checked = !!p.tts;
  renderProjRefs(p);

  // 生成进度条
  const prog = $('projProgress');
  if (prog && p.shots.length) {
    const doneN = p.shots.filter((x) => x.status === 'done').length;
    const active = p.shots.some((x) => x.status === 'queued' || x.status === 'generating');
    if (active || (doneN > 0 && doneN < p.shots.length)) {
      prog.classList.remove('hidden');
      prog.querySelector('.bar').style.width = Math.round((doneN / p.shots.length) * 100) + '%';
      prog.querySelector('.txt').textContent = '镜头生成进度 ' + doneN + ' / ' + p.shots.length;
    } else prog.classList.add('hidden');
  } else if (prog) prog.classList.add('hidden');

  // 参考图下拉
  const refSel = $('nsRef');
  const prevRef = refSel.value;
  refSel.innerHTML = '<option value="">无参考图</option>';
  p.shots.forEach((s, i) => {
    if (s.kind === 'image' && s.status === 'done') {
      const o = document.createElement('option');
      o.value = s.id; o.textContent = `参考：镜头 ${i + 1} 的图片`;
      refSel.appendChild(o);
    }
  });
  refSel.value = prevRef;

  // 镜头列表
  const list = $('shotList');
  list.innerHTML = '';
  p.shots.forEach((s, i) => list.appendChild(shotEl(p, s, i)));
}

function shotEl(p, s, i) {
  const div = document.createElement('div');
  div.className = 'shot';
  const isImg = s.mediaFile && /\.(webp|png|jpe?g)$/i.test(s.mediaFile);
  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  if (s.mediaFile && !isImg) thumb.innerHTML = `<video src="/media/${s.mediaFile}" controls preload="metadata"></video>`;
  else if (s.mediaFile) thumb.innerHTML = `<img src="/media/${s.mediaFile}">`;
  else thumb.innerHTML = '<div class="nophoto">暂无素材<br>生成或上传</div>';
  div.appendChild(thumb);

  const body = document.createElement('div');
  body.className = 'body';
  const head = document.createElement('div');
  head.className = 'row wrap';
  head.innerHTML = `<strong>镜头 ${i + 1}</strong>
    <span class="badge">${s.kind === 'image' ? '图片' : '视频 ' + s.duration + 's'}</span>
    <span class="badge ${s.status}">${STATUS_TEXT[s.status] || s.status}${s.status === 'generating' && s.progress ? ' ' + s.progress + '%' : ''}</span>`;
  body.appendChild(head);

  const ta = document.createElement('textarea');
  ta.rows = 2; ta.value = s.prompt || ''; ta.placeholder = '画面提示词';
  ta.onchange = async () => { await api('PATCH', `/api/projects/${p.id}/shots/${s.id}`, { prompt: ta.value }); toast('已保存'); };
  body.appendChild(ta);
  if (s.promptOptimized) {
    const od = document.createElement('div');
    od.className = 'opt-line';
    od.title = s.promptOptimized;
    od.textContent = '⚡ 提示词工程师优化版（生成时用它）：' + s.promptOptimized.slice(0, 120) + '…';
    body.appendChild(od);
  }
  const cap = document.createElement('input');
  cap.type = 'text'; cap.value = s.caption || ''; cap.placeholder = '字幕台词（成片烧录）';
  cap.onchange = async () => { await api('PATCH', `/api/projects/${p.id}/shots/${s.id}`, { caption: cap.value }); toast('已保存'); };
  body.appendChild(cap);
  if (s.error) { const e = document.createElement('div'); e.className = 'err'; e.textContent = s.error; body.appendChild(e); }

  const meta = document.createElement('div');
  meta.className = 'meta';
  const btnGen = document.createElement('button');
  btnGen.className = 'btn small primary'; btnGen.textContent = s.status === 'done' ? '重新生成' : '生成';
  btnGen.disabled = s.status === 'generating' || s.status === 'queued';
  btnGen.onclick = async () => { try { await api('POST', `/api/shots/${s.id}/generate`); toast('已入队'); refresh(); } catch (e) { toast(e.message, true); } };
  meta.appendChild(btnGen);

  const upLabel = document.createElement('label');
  upLabel.className = 'btn small ghost file-label'; upLabel.textContent = '上传素材';
  const upInput = document.createElement('input');
  upInput.type = 'file'; upInput.hidden = true; upInput.accept = '.mp4,.mov,.webm,.webp,.png,.jpg,.jpeg';
  upInput.onchange = async () => {
    const f = upInput.files[0]; if (!f) return;
    const ext = '.' + f.name.split('.').pop().toLowerCase();
    try {
      const res = await fetch(`/api/shots/${s.id}/upload`, { method: 'POST', headers: { 'x-file-ext': ext }, body: f });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || '上传失败');
      toast('素材已上传'); refresh();
    } catch (e) { toast(e.message, true); }
  };
  upLabel.appendChild(upInput);
  meta.appendChild(upLabel);

  for (const [label, dir] of [['↑ 上移', -1], ['↓ 下移', 1]]) {
    const b = document.createElement('button');
    b.className = 'btn small ghost'; b.textContent = label;
    b.onclick = async () => { try { await api('POST', `/api/projects/${p.id}/shots/${s.id}/move`, { dir }); refresh(); } catch (e) { toast(e.message, true); } };
    meta.appendChild(b);
  }
  const del = document.createElement('button');
  del.className = 'btn small danger ghost'; del.textContent = '删除';
  del.onclick = async () => { if (confirm('删除这个镜头？')) { await api('DELETE', `/api/projects/${p.id}/shots/${s.id}`); refresh(); } };
  meta.appendChild(del);
  body.appendChild(meta);
  div.appendChild(body);
  return div;
}

// 事件绑定
function toggleSidebar() {
  document.body.classList.toggle('sidebar-hidden');
  try { localStorage.setItem('mvs-sidebar', document.body.classList.contains('sidebar-hidden') ? 'hidden' : 'shown'); } catch {}
}
$('btnSidebar').onclick = toggleSidebar;
$('btnSidebarFloat').onclick = toggleSidebar;
try { if (localStorage.getItem('mvs-sidebar') === 'hidden') document.body.classList.add('sidebar-hidden'); } catch {}

// 视图切换（创作台 / 成片库 / 账号 / 设置）
let currentView = 'studio';
function showView(v) {
  currentView = v;
  for (const name of ['studio', 'library', 'batch', 'publish', 'dashboard', 'accounts', 'settings']) {
    const el = $('view-' + name);
    if (el) el.classList.toggle('hidden', name !== v);
  }
  document.querySelectorAll('.navitem').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  if (v === 'accounts') loadPoolAccounts();
  if (v === 'publish') renderPublishes();
  if (v === 'dashboard') { loadPoolAccounts(); renderDashboard(); }
  if (v === 'settings') { refreshUpstreamLog(); loadPoolAccounts(); loadAgentPrompts(); }
}
document.querySelectorAll('.navitem').forEach((b) => { b.onclick = () => showView(b.dataset.view); });
showView('studio');

function openSettings() {
  if (state) $('setBase').value = state.settings.upstreamBaseUrl || '';
  if (state) $('setExportsDir').value = state.settings.exportsDir || '';
  const tv = $('setTtsVoice');
  if (tv && state.tts && state.tts.voices) {
    const cur = state.settings.ttsVoice || state.tts.voices[0].id;
    if (!tv.options.length) for (const v of state.tts.voices) { const o = document.createElement('option'); o.value = v.id; o.textContent = v.name; tv.appendChild(o); }
    tv.value = cur;
    const th = $('ttsHint');
    if (th && !state.tts.available) th.textContent = '⚠️ 配音引擎还没就绪（edge-tts 未安装或引擎未启动完），重启应用等引擎装好后可用；现在开配音导出会自动跳过旁白。';
  }
  showView('settings');
}
function closeSettings() { showView('studio'); }
let lastLogText = '';
function renderLog() {
  const el = $('upstreamLog');
  if (!el) return;
  let t = lastLogText || '';
  const f = $('chkLogFilter');
  if (f && f.checked) t = t.split('\n').filter((ln) => !/"(GET|POST|PUT|PATCH|DELETE) [^"]*HTTP\/1\.1"/.test(ln)).join('\n');
  el.textContent = t || '（暂无日志）';
  el.scrollTop = el.scrollHeight;
}
async function refreshUpstreamLog() {
  const el = $('upstreamLog');
  if (!el) return;
  try {
    const r = await api('GET', '/api/upstream-log');
    lastLogText = r.text || '';
    const dp = $('logDirPath');
    if (dp && r.dir) dp.textContent = '日志目录：' + r.dir;
    renderLog();
  } catch (e) { el.textContent = '读取日志失败：' + e.message; }
}
$('btnRefreshLog').onclick = refreshUpstreamLog;
const chkLogFilter = $('chkLogFilter');
if (chkLogFilter) chkLogFilter.onchange = renderLog;
const btnOpenLogDir = $('btnOpenLogDir');
if (btnOpenLogDir) btnOpenLogDir.onclick = async () => {
  try { await api('POST', '/api/logs/open', {}); toast('已打开日志目录'); }
  catch (e) { toast('打开失败：' + e.message, true); }
};

// 账号池（经平台转发引擎 /admin/accounts）
let poolCache = [];
const exitInfo = {};
const exitTested = new Set();
function exitText(a) {
  const info = exitInfo[a.id];
  const ip = (info && info.exit_ip) || (a.proxyStatus && a.proxyStatus.exit_ip) || null;
  if (!ip) return '未检测';
  let t = ip;
  if (info && info.geo) t += ' · ' + [info.geo.country, info.geo.region, info.geo.city].filter(Boolean).join(' ');
  if (info && info.session_ok === false) t += '（会话异常）';
  return t;
}
async function testProxyFlow(id, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
  try {
    const r = await api('POST', '/api/pool-accounts/' + encodeURIComponent(id) + '/proxy-test', {});
    exitInfo[id] = { exit_ip: r.result && r.result.exit_ip, geo: r.geo, session_ok: r.result && r.result.session_ok, message: r.result && r.result.message };
  } catch (e) {
    exitInfo[id] = { exit_ip: null, geo: null, session_ok: false, message: e.message };
  }
  exitTested.add(id);
  renderPoolCards();
  renderProxyPanel(poolCache);
}
function renderPoolCards() {
  const box = $('poolList');
  if (!box) return;
  const accs = poolCache;
  if (!accs.length) {
    box.innerHTML = '<div class="empty">账号池还是空的，用菜单「上游 → ＋账号小窗：登录新账号」登录一个小号，登录成功会自动同步进来</div>';
    return;
  }
  box.innerHTML = '';
    for (const a of accs) {
      const card = document.createElement('div');
      card.className = 'account-card';
      const av = document.createElement('div');
      av.className = 'acc-avatar'; av.textContent = '👤';
      card.appendChild(av);
      const main = document.createElement('div');
      main.className = 'acc-main';
      const nameRow = document.createElement('div');
      nameRow.className = 'row';
      const nm = document.createElement('span');
      nm.className = 'acc-name'; nm.textContent = a.label || '未命名账号';
      nameRow.appendChild(nm);
      const chip = document.createElement('span');
      chip.className = 'badge ' + (a.enabled ? 'done' : 'failed');
      chip.textContent = a.enabled ? '可用' : '已停用';
      nameRow.appendChild(chip);
      main.appendChild(nameRow);
      const tiles = document.createElement('div');
      tiles.className = 'acc-tiles';
      const t1 = document.createElement('div');
      t1.className = 'acc-tile';
      t1.innerHTML = '<div class="acc-tile-k">代理</div>';
      const v1 = document.createElement('div');
      v1.className = 'acc-tile-v'; v1.textContent = a.proxy || '直连（无代理）';
      t1.appendChild(v1);
      const t2 = document.createElement('div');
      t2.className = 'acc-tile';
      t2.innerHTML = '<div class="acc-tile-k">会话到期</div>';
      const v2 = document.createElement('div');
      v2.className = 'acc-tile-v';
      v2.textContent = a.expires_at ? new Date(a.expires_at * 1000).toLocaleString() : '—';
      t2.appendChild(v2);
      const t3 = document.createElement('div');
      t3.className = 'acc-tile';
      t3.innerHTML = '<div class="acc-tile-k">代理出口（IP · 地区）</div>';
      const v3 = document.createElement('div');
      v3.className = 'acc-tile-v'; v3.textContent = a.proxy ? exitText(a) : '—';
      t3.appendChild(v3);
      tiles.appendChild(t1); tiles.appendChild(t2); tiles.appendChild(t3);
      main.appendChild(tiles);
      if (a.proxy) {
        const tb = document.createElement('button');
        tb.className = 'btn small ghost'; tb.style.marginTop = '8px'; tb.textContent = '🌐 测出口';
        tb.title = '经这个账号的代理实测出口 IP 和地区，并顺带验一次 Muse 会话';
        tb.onclick = () => testProxyFlow(a.id, tb);
        main.appendChild(tb);
      }
      card.appendChild(main);
      box.appendChild(card);
    }
}
async function loadPoolAccounts() {
  const box = $('poolList');
  if (!box) return;
  try {
    const r = await api('GET', '/api/pool-accounts');
    poolCache = r.accounts || [];
    const badge = $('navAccCount');
    if (badge) { badge.textContent = poolCache.length; badge.classList.toggle('hidden', !poolCache.length); }
    renderProxyPanel(poolCache);
    renderPoolCards();
    // 有代理但还没测过出口的，自动逐个测一次（引擎会把结果存回账号）
    for (const a of poolCache) {
      if (a.proxy && !exitTested.has(a.id) && !(exitInfo[a.id] && exitInfo[a.id].exit_ip)) {
        await testProxyFlow(a.id, null);
      }
    }
  } catch (e) {
    box.innerHTML = '<p class="hint">读取账号池失败：' + e.message + '（引擎未连通时读不到）</p>';
  }
}
document.querySelectorAll('#pubFilters [data-pf2]').forEach((b) => {
  b.onclick = () => { pubFilter = b.dataset.pf2; document.querySelectorAll('#pubFilters [data-pf2]').forEach((x) => x.classList.toggle('primary', x === b)); renderPublishes(); };
});

// ---------------- 数据看板 ----------------
const AGENT_NAMES = { screenwriter: '编剧', art: '美术', storyboard: '分镜', reviewer: '审片', polisher: '润色', editor: '剪辑', planner: '导演策划', prompteng: '提示词工程师', pubcopy: '发布文案' };
function fmtTok(n) {
  n = Number(n) || 0;
  if (n >= 1000000) return (n / 1000000).toFixed(2) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
  return String(n);
}
function renderDashboard() {
  if (!state) return;
  const u = state.usageStats || { total: {}, byDay: {}, byAgent: {} };
  const t = u.total || {};
  const todayKey = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0') + '-' + String(new Date().getDate()).padStart(2, '0');
  const td = (u.byDay || {})[todayKey] || {};
  const genTotal = (t.videos || 0) + (t.images || 0);
  const failRate = genTotal + (t.genFailed || 0) ? Math.round((t.genFailed || 0) / (genTotal + (t.genFailed || 0)) * 100) : 0;
  const cards = [
    ['今日 Token（估算）', fmtTok((td.estTokensIn || 0) + (td.estTokensOut || 0)), '进 ' + fmtTok(td.estTokensIn) + ' · 出 ' + fmtTok(td.estTokensOut)],
    ['累计 Token（估算）', fmtTok((t.estTokensIn || 0) + (t.estTokensOut || 0)), '进 ' + fmtTok(t.estTokensIn) + ' · 出 ' + fmtTok(t.estTokensOut)],
    ['对话调用', String(t.chatCalls || 0), '今日 ' + (td.chatCalls || 0) + ' 次'],
    ['生成视频', String(t.videos || 0), '今日 ' + (td.videos || 0) + ' 条'],
    ['生成图片', String(t.images || 0), '今日 ' + (td.images || 0) + ' 张'],
    ['发布成功', String(t.publishes || 0), '今日 ' + (td.publishes || 0) + ' 次'],
    ['成片总数', String((state.exports || []).length), '项目 ' + (state.projects || []).length + ' 个'],
    ['生成失败率', failRate + '%', '失败 ' + (t.genFailed || 0) + ' 次'],
  ];
  const grid = $('dashStats');
  if (grid) {
    grid.innerHTML = '';
    for (const [k, num, sub] of cards) {
      const c = document.createElement('div');
      c.className = 'stat-card';
      c.innerHTML = '';
      const kEl = document.createElement('div'); kEl.className = 'stat-k'; kEl.textContent = k;
      const nEl = document.createElement('div'); nEl.className = 'stat-num'; nEl.textContent = num;
      const sEl = document.createElement('div'); sEl.className = 'stat-sub'; sEl.textContent = sub;
      c.appendChild(kEl); c.appendChild(nEl); c.appendChild(sEl);
      grid.appendChild(c);
    }
  }
  const ag = $('dashAgents');
  if (ag) {
    const entries = Object.entries(u.byAgent || {}).sort((a, b) => ((b[1].estTokensIn + b[1].estTokensOut) - (a[1].estTokensIn + a[1].estTokensOut)));
    if (!entries.length) ag.innerHTML = '<p class="hint">还没有对话记录，跑一次智能成片或生成文案后这里就有数据。</p>';
    else {
      const max = Math.max(1, ...entries.map(([, v]) => v.estTokensIn + v.estTokensOut));
      ag.innerHTML = '';
      for (const [key, v] of entries) {
        const row = document.createElement('div');
        row.style.cssText = 'display:grid;grid-template-columns:110px 1fr 170px;gap:10px;align-items:center;padding:5px 0';
        const nm = document.createElement('span'); nm.style.fontWeight = '600'; nm.textContent = AGENT_NAMES[key] || key;
        const bar = document.createElement('div'); bar.className = 'agent-bar';
        const fill = document.createElement('div'); fill.style.width = Math.round((v.estTokensIn + v.estTokensOut) / max * 100) + '%';
        bar.appendChild(fill);
        const tx = document.createElement('span'); tx.className = 'hint'; tx.textContent = v.calls + ' 次 · ' + fmtTok(v.estTokensIn + v.estTokensOut) + ' tok';
        row.appendChild(nm); row.appendChild(bar); row.appendChild(tx);
        ag.appendChild(row);
      }
    }
  }
  const di = $('dashInsights');
  if (di) {
    const ins = state.insights || { lessons: [] };
    di.innerHTML = '';
    if (!ins.lessons || !ins.lessons.length) {
      di.innerHTML = '<p class="hint">还没有历史数据。跑完第一条智能成片后，这里会出现第一批经验。</p>';
    } else {
      for (const lsn of ins.lessons) {
        const row = document.createElement('div');
        row.className = 'proxy-row';
        row.textContent = '· ' + lsn;
        di.appendChild(row);
      }
      const meta = document.createElement('p');
      meta.className = 'hint';
      meta.textContent = '样本：生产 ' + (ins.runs || 0) + ' 条' + (ins.avgScore !== null && ins.avgScore !== undefined ? ' · 平均审片 ' + ins.avgScore + ' 分' : '') + (ins.shotSuccessRate !== null && ins.shotSuccessRate !== undefined ? ' · 镜头成功率 ' + ins.shotSuccessRate + '%' : '');
      di.appendChild(meta);
    }
  }
  const dm = $('dashMemory');
  if (dm) {
    const m = state.memory || {};
    dm.innerHTML = '';
    const head = document.createElement('p');
    head.className = 'hint';
    head.textContent = '记忆库 memory.db（永久保存，越用越厚）：生产 ' + (m.totalRuns || 0) + ' 条 · 发布 ' + (m.totalPubs || 0) + ' 条 · 高分案例 ' + (m.cases || 0) + ' 条 · 技能变体 ' + (m.variants || 0) + ' 个';
    dm.appendChild(head);
    for (const l of (m.topLessons || []).slice(0, 5)) {
      const row = document.createElement('div');
      row.className = 'proxy-row';
      row.textContent = '⚠ 踩过的坑：' + l.text + '（' + l.count + ' 次）';
      dm.appendChild(row);
    }
  }
  const dp = $('dashPool');
  if (dp) {
    if (!poolCache.length) dp.innerHTML = '<p class="hint">账号池暂无数据（引擎未就绪或还没同步账号）。</p>';
    else {
      dp.innerHTML = '';
      for (const a of poolCache) {
        const row = document.createElement('div');
        row.className = 'proxy-row';
        const nm = document.createElement('span'); nm.style.fontWeight = '600'; nm.textContent = a.label || a.id;
        const info = document.createElement('span'); info.className = 'hint';
        const exp = a.expires_at ? new Date(a.expires_at * 1000).toLocaleString() : '—';
        const ps = a.proxyStatus || {};
        let health = '';
        if (a.expires_at) {
          const leftH = (a.expires_at * 1000 - Date.now()) / 3600000;
          if (leftH < 0) health = ' · ⚠️ 会话已过期，请在账号小窗重新登录';
          else if (leftH < 24) health = ' · ⚠️ 会话 ' + Math.max(1, Math.round(leftH)) + ' 小时后到期';
        }
        info.textContent = (a.enabled ? '启用' : '停用') + ' · 会话到期 ' + exp + (ps.exit_ip ? ' · 出口 ' + ps.exit_ip : ' · 未测出口') + health;
        if (health) info.style.color = '#c0392b';
        row.appendChild(nm); row.appendChild(info);
        dp.appendChild(row);
      }
    }
  }
  const dd = $('dashDays');
  if (dd) {
    const days = Object.keys(u.byDay || {}).sort().slice(-14).reverse();
    if (!days.length) dd.innerHTML = '<p class="hint">暂无按天记录。</p>';
    else {
      const tbl = document.createElement('table');
      tbl.className = 'dash-table';
      tbl.innerHTML = '<tr><th>日期</th><th>对话</th><th>Token 进</th><th>Token 出</th><th>视频</th><th>图片</th><th>发布</th></tr>';
      for (const d of days) {
        const v = u.byDay[d];
        const tr = document.createElement('tr');
        for (const cell of [d, v.chatCalls || 0, fmtTok(v.estTokensIn), fmtTok(v.estTokensOut), v.videos || 0, v.images || 0, v.publishes || 0]) {
          const tdEl = document.createElement('td'); tdEl.textContent = cell; tr.appendChild(tdEl);
        }
        tbl.appendChild(tr);
      }
      dd.innerHTML = ''; dd.appendChild(tbl);
    }
  }
}

// ---------------- 发布分发 ----------------
let pubFilter = 'all';
const PUB_STATUS = { pending: '待发布', uploading: '发布中', done: '已发布', '需登录': '需登录', '待手动': '待手动确认', failed: '失败' };
const PF_COLORS = { douyin: '#161823', kuaishou: '#FF4906', bilibili: '#00A1D6', xiaohongshu: '#FF2442', shipinhao: '#07C160', youtube: '#FF0000', tiktok: '#111111', baijiahao: '#2932E1', toutiao: '#F04142', fanqie: '#FF5E3A', weibo: '#E6162D', instagram: '#E1306C' };
const PF_SHORT = { douyin: '抖', kuaishou: '快', bilibili: 'B', xiaohongshu: '红', shipinhao: '视', youtube: 'YT', tiktok: 'Tk', baijiahao: '百', toutiao: '头', fanqie: '番', weibo: '微', instagram: 'IG' };
function accountsOf(pfId) {
  return [{ id: 'default', label: '默认账号' }, ...((state.publishAccounts || []).filter((x) => x.platform === pfId))];
}
function renderPublishes() {
  if (!state) return;
  const sel = $('pubExport');
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '';
    for (const ex of (state.exports || []).filter((e) => /\.mp4$/i.test(e.file))) {
      const o = document.createElement('option');
      o.value = ex.id; o.textContent = ex.projectTitle + '（' + ex.file + '）';
      sel.appendChild(o);
    }
    if (cur) sel.value = cur;
  }
  // 账号墙：每平台一张卡，账号可增删，各自独立窗口登录
  const wall = $('pubAccounts');
  if (wall) {
    wall.innerHTML = '';
    for (const pf of state.publishPlatforms || []) {
      const card = document.createElement('div');
      card.className = 'pf-card';
      const head = document.createElement('div');
      head.className = 'pf-head';
      const ava = document.createElement('div');
      ava.className = 'pf-ava'; ava.style.background = PF_COLORS[pf.id] || '#8a6d1f'; ava.textContent = PF_SHORT[pf.id] || pf.name.slice(0, 1);
      const nm = document.createElement('span');
      nm.innerHTML = '';
      const nmB = document.createElement('span'); nmB.className = 'pf-name'; nmB.textContent = pf.name;
      const rg = document.createElement('span'); rg.className = 'pf-region'; rg.textContent = pf.region;
      nm.appendChild(nmB); nm.appendChild(rg);
      head.appendChild(ava); head.appendChild(nm);
      card.appendChild(head);
      const row = document.createElement('div');
      row.className = 'row wrap';
      for (const acc of accountsOf(pf.id)) {
        const chip = document.createElement('span');
        chip.className = 'acc-chip';
        chip.appendChild(document.createTextNode(acc.label));
        const ob = document.createElement('button');
        ob.className = 'btn small ghost'; ob.textContent = '打开';
        ob.title = '打开这个账号的独立窗口（登录/查看）';
        ob.onclick = async () => { try { await api('POST', '/api/publish/open-window', { platform: pf.id, account: acc.id }); toast('已发送打开请求，' + pf.name + '窗口马上弹出'); } catch (e) { toast(e.message, true); } };
        chip.appendChild(ob);
        if (acc.id !== 'default') {
          const db2 = document.createElement('button');
          db2.className = 'btn small danger ghost'; db2.textContent = '删';
          db2.onclick = async () => { if (!confirm('删除账号「' + acc.label + '」？它的登录窗口数据会保留在磁盘上，但不再出现在列表里。')) return; try { await api('DELETE', '/api/publish/accounts/' + acc.id); refresh(); } catch (e) { toast(e.message, true); } };
          chip.appendChild(db2);
        }
        row.appendChild(chip);
      }
      const add = document.createElement('button');
      add.className = 'btn small'; add.textContent = '＋ 添加账号';
      add.onclick = async () => {
        const label = prompt('给这个' + pf.name + '账号起个备注名（比如：主号 / 矩阵2号 / 客户A）', '');
        if (label === null || !label.trim()) return;
        try {
          await api('POST', '/api/publish/accounts', { platform: pf.id, label: label.trim() });
          toast('账号已添加，点它的「打开」按钮登录');
          refresh();
        } catch (e) { toast(e.message, true); }
      };
      row.appendChild(add);
      card.appendChild(row);
      const hint = document.createElement('div');
      hint.className = 'hint'; hint.textContent = pf.hint || '';
      card.appendChild(hint);
      wall.appendChild(card);
    }
  }
  // 目标选择（结构不变时不重建，保住勾选）
  const tg = $('pubTargets');
  if (tg) {
    const sig = (state.publishPlatforms || []).map((pf) => pf.id + ':' + accountsOf(pf.id).map((x) => x.id).join('.')).join('|');
    if (tg.dataset.sig !== sig) {
      tg.dataset.sig = sig;
      tg.innerHTML = '';
      for (const pf of state.publishPlatforms || []) {
        const g = document.createElement('div');
        g.className = 'tgt-group';
        const nm = document.createElement('span');
        nm.className = 'tgt-pf'; nm.textContent = pf.name;
        g.appendChild(nm);
        for (const acc of accountsOf(pf.id)) {
          const lab = document.createElement('label');
          lab.className = 'chk';
          const cb = document.createElement('input');
          cb.type = 'checkbox'; cb.value = pf.id + ':' + acc.id;
          cb.checked = acc.id === 'default' && ['douyin', 'kuaishou', 'bilibili'].includes(pf.id);
          lab.appendChild(cb);
          lab.appendChild(document.createTextNode(' ' + acc.label));
          g.appendChild(lab);
        }
        tg.appendChild(g);
      }
    }
  }
  const allTasks = state.publishes || [];
  const tasks = allTasks.filter((t) => {
    if (!pubFilter || pubFilter === 'all') return true;
    const sts = Object.values(t.platforms || {}).map((x) => x.status);
    if (pubFilter === 'active') return sts.some((x) => x === 'pending' || x === 'uploading');
    if (pubFilter === 'attention') return sts.some((x) => x === '需登录' || x === '待手动' || x === 'failed');
    if (pubFilter === 'done') return sts.length > 0 && sts.every((x) => x === 'done');
    return true;
  });
  const badge = $('navPubCount');
  if (badge) {
    const active = allTasks.filter((t) => Object.values(t.platforms || {}).some((x) => x.status === 'pending' || x.status === 'uploading')).length;
    badge.textContent = active; badge.classList.toggle('hidden', !active);
  }
  const box = $('publishList');
  if (!box) return;
  box.innerHTML = '';
  if (!tasks.length) { box.innerHTML = '<p class="hint">还没有发布任务。从成片库选一条成片，在上面建任务，或在成片卡上点「📤 发布」。</p>'; return; }
  for (const t of tasks) {
    const entries = Object.entries(t.platforms || {});
    const doneN = entries.filter(([, st]) => st.status === 'done').length;
    const card = document.createElement('div');
    card.className = 'card'; card.style.marginBottom = '12px';
    const head = document.createElement('div');
    head.className = 'row between';
    const tt = document.createElement('b');
    tt.textContent = (t.title || t.file) + ' · ' + new Date(t.createdAt).toLocaleString() + (t.scheduledAt ? ' · 定时：' + new Date(t.scheduledAt).toLocaleString() : '');
    head.appendChild(tt);
    const del = document.createElement('button');
    del.className = 'btn small danger ghost'; del.textContent = '删除任务';
    del.onclick = async () => { try { await api('DELETE', '/api/publish/' + t.id); refresh(); } catch (e) { toast(e.message, true); } };
    head.appendChild(del);
    card.appendChild(head);
    const bar = document.createElement('div');
    bar.className = 'pub-progress';
    const fill = document.createElement('div');
    fill.style.width = (entries.length ? Math.round(doneN / entries.length * 100) : 0) + '%';
    bar.appendChild(fill);
    card.appendChild(bar);
    const fn = document.createElement('div');
    fn.className = 'hint'; fn.textContent = '进度 ' + doneN + '/' + entries.length + ' · 文件：' + t.file + (t.desc ? ' · 简介：' + t.desc.slice(0, 60) : '') + (t.tags ? ' · 标签：' + t.tags : '');
    card.appendChild(fn);
    for (const [key, st] of entries) {
      const meta = (state.publishPlatforms || []).find((x) => x.id === (st.platform || key.split(':')[0]));
      const row = document.createElement('div');
      row.className = 'proxy-row';
      const nm = document.createElement('span');
      nm.style.fontWeight = '600'; nm.textContent = (meta ? meta.name : key) + ' · ' + (st.label || '默认账号');
      const chip = document.createElement('span');
      chip.className = 'badge' + (st.status === 'done' ? ' done' : st.status === 'failed' || st.status === '需登录' ? ' failed' : '');
      chip.style.whiteSpace = 'normal';
      chip.textContent = (PUB_STATUS[st.status] || st.status) + (st.note ? '：' + st.note : '');
      row.appendChild(nm); row.appendChild(chip);
      if (st.status !== 'done' && st.status !== 'uploading' && st.status !== 'pending') {
        const rb = document.createElement('button');
        rb.className = 'btn small'; rb.textContent = '重试';
        rb.onclick = async () => { try { await api('POST', '/api/publish/' + t.id + '/platform/' + encodeURIComponent(key), { action: 'retry' }); toast('已重新排队，执行器会再次打开窗口'); refresh(); } catch (e) { toast(e.message, true); } };
        row.appendChild(rb);
      }
      if (st.status === '待手动') {
        const mb = document.createElement('button');
        mb.className = 'btn small'; mb.textContent = '我已手动发完';
        mb.onclick = async () => { try { await api('POST', '/api/publish/' + t.id + '/platform/' + encodeURIComponent(key), { status: 'done', note: '用户手动完成' }); refresh(); } catch (e) { toast(e.message, true); } };
        row.appendChild(mb);
      }
      card.appendChild(row);
    }
    box.appendChild(card);
  }
}
let pubCopies = null; // {platformId: {title, desc, tags}}，建任务时带上
$('btnAiCopy').onclick = async () => {
  const exportId = $('pubExport').value;
  if (!exportId) return toast('先选一条成片', true);
  const pfs = [...new Set([...document.querySelectorAll('#pubTargets input:checked')].map((x) => x.value.split(':')[0]))];
  if (!pfs.length) return toast('先勾选要发布的平台', true);
  const btn = $('btnAiCopy');
  btn.disabled = true; btn.textContent = '✨ Muse 正在写文案…（约半分钟）';
  try {
    const r = await api('POST', '/api/publish/ai-copy', { exportId, platforms: pfs });
    const copies = r.copies || {};
    pubCopies = copies.platforms || {};
    if (copies.common) {
      if (copies.common.title) $('pubTitle').value = copies.common.title;
      if (copies.common.desc) $('pubDesc').value = copies.common.desc;
      if (copies.common.tags && copies.common.tags.length) $('pubTags').value = copies.common.tags.join(',');
    }
    const box = $('pubCopyPreview');
    box.innerHTML = '';
    for (const pfId of pfs) {
      const c = pubCopies[pfId];
      if (!c) continue;
      const meta = (state.publishPlatforms || []).find((x) => x.id === pfId);
      const div = document.createElement('div');
      div.className = 'hint';
      div.style.cssText = 'background:rgba(212,146,42,.08);border:1px solid rgba(212,146,42,.25);border-radius:12px;padding:7px 10px;margin-bottom:6px;white-space:normal';
      div.textContent = '【' + (meta ? meta.name : pfId) + '】' + c.title + ' ｜ ' + c.desc.slice(0, 90) + ' ｜ ' + c.tags.map((t) => '#' + t).join(' ');
      box.appendChild(div);
    }
    toast('文案已生成：表单里是通用版，各平台定制版会在建任务时自动带上');
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = '✨ Muse 一键生成发布文案';
};
$('btnCreatePublish').onclick = async () => {
  const exportId = $('pubExport').value;
  if (!exportId) return toast('先选一条成片', true);
  const targets = [...document.querySelectorAll('#pubTargets input:checked')].map((x) => { const [platform, account] = x.value.split(':'); return { platform, account }; });
  if (!targets.length) return toast('至少勾一个平台账号', true);
  const when = $('pubWhen').value ? new Date($('pubWhen').value).getTime() : 0;
  try {
    await api('POST', '/api/publish', { exportId, title: $('pubTitle').value, desc: $('pubDesc').value, tags: $('pubTags').value, targets, copies: pubCopies || {}, scheduledAt: when > Date.now() ? when : 0 });
    toast(when > Date.now() ? '定时发布任务已创建，到点自动执行' : '发布任务已创建，执行器开始逐个账号发布');
    refresh();
  } catch (e) { toast(e.message, true); }
};

const mcpInstall = async (target, label) => {
  try {
    const r = await api('POST', '/api/mcp/install', { target });
    toast('已写入 ' + label + ' 配置（' + r.file + '），重启 ' + label + ' 即可生效');
  } catch (e) { toast('写入失败：' + e.message, true); }
};
const btnMcpClaude = $('btnMcpClaude');
if (btnMcpClaude) btnMcpClaude.onclick = () => mcpInstall('claude', 'Claude Desktop');
const btnMcpCursor = $('btnMcpCursor');
if (btnMcpCursor) btnMcpCursor.onclick = () => mcpInstall('cursor', 'Cursor');

const webUrlEl = $('webUrlText');
if (webUrlEl) webUrlEl.textContent = location.origin;
const btnCopyWebUrl = $('btnCopyWebUrl');
if (btnCopyWebUrl) btnCopyWebUrl.onclick = async () => {
  const text = location.origin;
  try { await navigator.clipboard.writeText(text); return toast('✅ Web 界面地址已复制：' + text); } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    toast(ok ? '✅ Web 界面地址已复制：' + text : '复制失败，请手动复制', !ok);
  } catch { toast('复制失败，请手动复制', true); }
};

const btnCopyMcp = $('btnCopyMcp');
if (btnCopyMcp) btnCopyMcp.onclick = async () => {
  const el = $('mcpConfig');
  const text = el && el.textContent;
  if (!text) return toast('配置还没生成，等状态刷新后再试', true);
  try { await navigator.clipboard.writeText(text); return toast('✅ MCP 配置已复制，粘贴到工具的配置文件即可'); } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    toast(ok ? '✅ MCP 配置已复制，粘贴到工具的配置文件即可' : '复制失败，请手动选中复制', !ok);
  } catch { toast('复制失败，请手动选中复制', true); }
};

// 设置页子分页
document.querySelectorAll('.subitem').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('.subitem').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('[data-subpanel]').forEach((el) => el.classList.toggle('hidden', el.dataset.subpanel !== b.dataset.sub));
    if (b.dataset.sub === 'proxy') loadPoolAccounts();
    if (b.dataset.sub === 'agents') loadAgentPrompts();
    if (b.dataset.sub === 'engine') refreshUpstreamLog();
  };
});
// ---------------- 批量生产 ----------------
$('btnStartBatch').onclick = async () => {
  const lines = $('batchLines').value.split('\n').map((x) => x.trim()).filter(Boolean);
  if (!lines.length) return toast('先粘贴主题，一行一个', true);
  try {
    await api('POST', '/api/batch', { lines, skillId: $('batchSkill').value || null, aspect: $('batchAspect').value, tts: $('batchTts').checked });
    toast('批量生产已开始，共 ' + lines.length + ' 条');
    showView('batch');
    refresh();
  } catch (e) { toast(e.message, true); }
};
function renderBatches() {
  const box = $('batchList');
  if (!box || !state) return;
  box.innerHTML = '';
  const batches = state.batches || [];
  if (!batches.length) { box.innerHTML = '<p class="hint">还没有批量任务。</p>'; return; }
  for (const b of batches) {
    const card = document.createElement('div');
    card.className = 'card';
    card.style.marginBottom = '12px';
    const done = b.items.filter((i) => i.status === 'done').length;
    const head = document.createElement('div');
    head.className = 'row between';
    const t = document.createElement('b');
    t.textContent = new Date(b.createdAt).toLocaleString() + ' · 共 ' + b.items.length + ' 条 · 完成 ' + done + ' · ' + ({ running: '进行中', finished: '已结束', cancelled: '已取消' }[b.status] || b.status);
    head.appendChild(t);
    if (b.status === 'running') {
      const c = document.createElement('button');
      c.className = 'btn small danger'; c.textContent = '取消批次';
      c.onclick = async () => { try { await api('POST', '/api/batch/' + b.id + '/cancel', {}); refresh(); } catch (e) { toast(e.message, true); } };
      head.appendChild(c);
    } else {
      const del = document.createElement('button');
      del.className = 'btn small danger ghost'; del.textContent = '删除批次';
      del.onclick = async () => { if (!confirm('删除这条批次记录？（已经生成的项目和成片不受影响）')) return; try { await api('DELETE', '/api/batch/' + b.id); refresh(); } catch (e) { toast(e.message, true); } };
      head.appendChild(del);
    }
    card.appendChild(head);
    for (const it of b.items) {
      const row = document.createElement('div');
      row.className = 'proxy-row';
      const nm = document.createElement('span');
      nm.style.flex = '1'; nm.style.fontWeight = '600'; nm.textContent = it.title;
      const chip = document.createElement('span');
      chip.className = 'badge' + (it.status === 'done' ? ' done' : it.status === 'failed' ? ' failed' : '');
      chip.style.whiteSpace = 'normal';
      chip.textContent = it.status + (it.exportFile ? '：' + it.exportFile : '') + (it.error ? '：' + it.error : '');
      row.appendChild(nm); row.appendChild(chip);
      card.appendChild(row);
      if (it.note) {
        const nt = document.createElement('div');
        nt.className = 'hint'; nt.style.padding = '0 4px 6px';
        nt.textContent = '🧠 ' + it.note;
        card.appendChild(nt);
      }
    }
    box.appendChild(card);
  }
}

// ---------------- Agent 系统提示词（可自定义） ----------------
let agentDefsLoaded = false;
async function loadAgentPrompts() {
  if (agentDefsLoaded) return;
  try {
    const data = await api('GET', '/api/agent-defaults');
    agentDefsLoaded = true;
    const box = $('agentPromptList');
    if (!box) return;
    box.innerHTML = '';
    for (const a of data.agents) {
      const wrap = document.createElement('div');
      wrap.className = 'agent-prompt';
      const head = document.createElement('div');
      head.className = 'row between';
      const t = document.createElement('b'); t.textContent = a.name;
      const load = document.createElement('button');
      load.className = 'btn small ghost'; load.textContent = '载入默认版编辑';
      head.appendChild(t); head.appendChild(load);
      const d = document.createElement('p');
      d.className = 'hint'; d.textContent = a.desc + '（默认版 ' + a.def.length + ' 字）';
      const ta = document.createElement('textarea');
      ta.rows = 7; ta.dataset.agentKey = a.key;
      ta.value = (data.overrides || {})[a.key] || '';
      ta.placeholder = '留空 = 使用内置顶级默认版';
      load.onclick = () => { ta.value = a.def; ta.focus(); };
      wrap.appendChild(head); wrap.appendChild(d); wrap.appendChild(ta);
      box.appendChild(wrap);
    }
  } catch {}
}
$('btnSaveAgentPrompts').onclick = async () => {
  const agentPrompts = {};
  document.querySelectorAll('textarea[data-agent-key]').forEach((ta) => { agentPrompts[ta.dataset.agentKey] = ta.value; });
  try {
    await api('POST', '/api/settings', { agentPrompts });
    $('agentPromptMsg').textContent = '已保存，立即生效';
    toast('Agent 提示词已保存');
  } catch (e) { toast(e.message, true); }
};

// ---------------- 素材库自定义条目 ----------------
const LIB_CATS = [
  { cat: 'skills', label: '题材技能包', fields: [['name', '名称', 'text'], ['description', '简介', 'text'], ['screenwriterGuide', '编剧指导', 'ta'], ['shotMin', '最少镜头数', 'num'], ['shotMax', '最多镜头数', 'num']] },
  { cat: 'prompts', label: 'Prompt 灵感', fields: [['name', '名称', 'text'], ['prompt', '提示词', 'ta'], ['duration', '时长（秒）', 'num'], ['aspect', '画幅', 'text']] },
  { cat: 'roles', label: 'Agent 角色', fields: [['name', '名称', 'text'], ['duty', '职责', 'ta'], ['keyRules', '要点（一行一条）', 'ta']] },
  { cat: 'moves', label: '运镜', fields: [['name', '名称', 'text'], ['en', '英文片段', 'text'], ['use', '适用场景', 'text']] },
  { cat: 'negatives', label: '负面词', fields: [['name', '名称', 'text'], ['en', '英文片段', 'text']] },
  { cat: 'ffmpegSkills', label: 'FFmpeg 技能', fields: [['name', '名称', 'text'], ['cmd', '命令', 'ta'], ['scene', '适用场景', 'text']] },
  { cat: 'modelSkills', label: '3D 建模技能', fields: [['name', '名称', 'text'], ['code', 'Blender 脚本', 'ta'], ['scene', '说明', 'text']] },
  { cat: 'colorSkills', label: '调色', fields: [['name', '名称', 'text'], ['vf', 'FFmpeg 滤镜串', 'ta'], ['scene', '适用场景', 'text']] },
  { cat: 'transitions', label: '转场', fields: [['name', '名称', 'text'], ['cmd', '命令', 'ta'], ['scene', '适用场景', 'text']] },
  { cat: 'titles', label: '标题钩子', fields: [['name', '名称', 'text'], ['formula', '公式', 'text'], ['example', '示例', 'text']] },
  { cat: 'subtitleStyles', label: '字幕样式', fields: [['name', '名称', 'text'], ['style', 'force_style 串', 'ta'], ['scene', '适用场景', 'text']] },
];
let customEditing = null;
function renderCustomLib() {
  const sel = $('customCat');
  if (!sel || !library) return;
  if (!sel.options.length) {
    for (const c of LIB_CATS) {
      const o = document.createElement('option');
      o.value = c.cat; o.textContent = c.label;
      sel.appendChild(o);
    }
  }
  const box = $('customLibList');
  box.innerHTML = '';
  let any = false;
  for (const c of LIB_CATS) {
    for (const it of (library[c.cat] || []).filter((x) => x._custom)) {
      any = true;
      const row = document.createElement('div');
      row.className = 'proxy-row';
      const nm = document.createElement('span');
      nm.style.flex = '1'; nm.style.fontWeight = '600';
      nm.textContent = '[' + c.label + '] ' + it.name;
      const ed = document.createElement('button');
      ed.className = 'btn small ghost'; ed.textContent = '编辑';
      ed.onclick = () => openCustomForm(c.cat, it);
      const del = document.createElement('button');
      del.className = 'btn small danger'; del.textContent = '删除';
      del.onclick = async () => {
        if (!confirm('删除这条自定义' + c.label + '？')) return;
        try { await api('DELETE', '/api/library/custom/' + it._custom); toast('已删除'); reloadLibrary(); }
        catch (e) { toast(e.message, true); }
      };
      row.appendChild(nm); row.appendChild(ed); row.appendChild(del);
      box.appendChild(row);
    }
  }
  if (!any) box.innerHTML = '<p class="hint">还没有自定义条目。内置的都是现成的顶级货，你也可以把自己的独门配方加进来——加的技能包能直接在分镜时选用，调色能直接套用到成片。</p>';
}
function openCustomForm(cat, item) {
  const cfg = LIB_CATS.find((x) => x.cat === cat);
  if (!cfg) return;
  customEditing = { id: item ? item._custom : null, cat };
  const box = $('customForm');
  box.innerHTML = '';
  box.classList.remove('hidden');
  const title = document.createElement('b');
  title.textContent = (item ? '编辑' : '添加') + '自定义 · ' + cfg.label;
  box.appendChild(title);
  const inputs = {};
  for (const [key, label, type] of cfg.fields) {
    const lab = document.createElement('label');
    lab.textContent = label;
    const inp = type === 'ta' ? document.createElement('textarea') : document.createElement('input');
    if (type === 'num') inp.type = 'number';
    if (type === 'ta') inp.rows = 4;
    if (item) {
      if (cat === 'skills' && key === 'shotMin') inp.value = (item.shotCount || [4, 6])[0];
      else if (cat === 'skills' && key === 'shotMax') inp.value = (item.shotCount || [4, 6])[1];
      else if (cat === 'roles' && key === 'keyRules') inp.value = (item.keyRules || []).join('\n');
      else inp.value = item[key] !== undefined && item[key] !== null ? item[key] : '';
    }
    lab.appendChild(inp);
    box.appendChild(lab);
    inputs[key] = inp;
  }
  const row = document.createElement('div');
  row.className = 'row';
  row.style.marginTop = '10px';
  const save = document.createElement('button');
  save.className = 'btn small primary'; save.textContent = '保存';
  save.onclick = async () => {
    const obj = {};
    for (const [key] of cfg.fields) obj[key] = inputs[key].value;
    if (cat === 'skills') {
      obj.shotCount = [parseInt(obj.shotMin, 10) || 3, parseInt(obj.shotMax, 10) || 5];
      delete obj.shotMin; delete obj.shotMax;
    }
    if (cat === 'roles') obj.keyRules = String(obj.keyRules || '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (cat === 'prompts') { obj.category = '自定义'; obj.source = '我的自定义'; obj.duration = parseInt(obj.duration, 10) || 5; obj.aspect = obj.aspect || '9:16'; }
    if (!String(obj.name || '').trim()) return toast('条目要有名称', true);
    try {
      if (customEditing.id) await api('PUT', '/api/library/custom/' + customEditing.id, { item: obj });
      else await api('POST', '/api/library/custom', { cat, item: obj });
      box.classList.add('hidden');
      toast('已保存');
      reloadLibrary();
    } catch (e) { toast(e.message, true); }
  };
  const cancel = document.createElement('button');
  cancel.className = 'btn small ghost'; cancel.textContent = '取消';
  cancel.onclick = () => box.classList.add('hidden');
  row.appendChild(save); row.appendChild(cancel);
  box.appendChild(row);
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
$('btnCustomAdd').onclick = () => openCustomForm($('customCat').value, null);

function renderProxyPanel(accs) {
  const sys = $('proxySysRow');
  if (sys) {
    sys.innerHTML = '';
    const k = document.createElement('span'); k.className = 'proxy-sys-k'; k.textContent = '系统代理';
    const v = document.createElement('span'); v.className = 'proxy-sys-v';
    v.textContent = state && state.systemProxy ? state.systemProxy + '（已侦测，自动绑账号）' : '未侦测到本机系统代理';
    sys.appendChild(k); sys.appendChild(v);
  }
  const box = $('proxyAccList');
  if (!box) return;
  box.innerHTML = '';
  if (!accs.length) { box.innerHTML = '<p class="hint">账号池还是空的，先去账号页登录一个小号。</p>'; return; }
  for (const a of accs) {
    const row = document.createElement('div');
    row.className = 'proxy-row';
    const nm = document.createElement('span'); nm.className = 'proxy-name'; nm.textContent = a.label || '未命名账号';
    const ad = document.createElement('span'); ad.className = 'proxy-addr'; ad.textContent = a.proxy || '直连（无代理）';
    const chip = document.createElement('span');
    chip.className = 'badge ' + (a.proxy ? 'done' : 'failed');
    chip.textContent = a.proxy ? '走代理' : '未绑代理';
    row.appendChild(nm); row.appendChild(ad);
    if (a.proxy) {
      const ex = document.createElement('span');
      ex.className = 'proxy-addr'; ex.style.flex = 'none';
      ex.textContent = '出口：' + exitText(a);
      row.appendChild(ex);
    }
    row.appendChild(chip);
    box.appendChild(row);
  }
}

$('btnRefreshPool').onclick = loadPoolAccounts;
$('btnOpenPool').onclick = () => window.open(((state && state.settings.upstreamBaseUrl) || 'http://127.0.0.1:18610') + '/admin', '_blank');

const btnExportWorkflow = $('btnExportWorkflow');
if (btnExportWorkflow) btnExportWorkflow.onclick = async () => {
  try {
    const wf = await api('GET', '/api/workflows/export');
    const blob = new Blob([JSON.stringify(wf, null, 2)], { type: 'application/json' });
    const aEl = document.createElement('a');
    aEl.href = URL.createObjectURL(blob);
    aEl.download = 'mvs-workflow.json';
    aEl.click();
    setTimeout(() => URL.revokeObjectURL(aEl.href), 4000);
    toast('工作流已导出：mvs-workflow.json');
  } catch (e) { toast(e.message, true); }
};
const workflowInput = $('workflowInput');
if (workflowInput) workflowInput.onchange = async () => {
  const f = workflowInput.files[0];
  if (!f) return;
  try {
    const wf = JSON.parse(await f.text());
    const r = await api('POST', '/api/workflows/import', { workflow: wf });
    toast('工作流已导入：' + ((r.applied || []).join('、') || '无可应用内容'));
    refresh();
  } catch (e) { toast('导入失败：' + e.message, true); }
  workflowInput.value = '';
};
$('btnSaveSettings').onclick = async () => {
  try {
    await api('POST', '/api/settings', { upstreamBaseUrl: $('setBase').value, upstreamApiKey: $('setKey').value, exportsDir: $('setExportsDir').value.trim(), ttsVoice: $('setTtsVoice').value });
    $('setKey').value = '';
    $('settingsMsg').textContent = '已保存';
    toast('设置已保存'); refresh();
  } catch (e) { toast(e.message, true); }
};
async function testUpstream() {
  const r = await api('POST', '/api/settings/test');
  const el = $('upstreamState');
  if (r.ok) { el.textContent = '上游：已连通'; el.className = 'pill ok'; }
  else { el.textContent = '上游：连不上'; el.className = 'pill bad'; }
  return r;
}
$('btnTestUpstream').onclick = async () => {
  const r = await testUpstream();
  $('settingsMsg').textContent = r.ok ? '上游可达（HTTP ' + r.status + '）' : ('连不上：' + (r.error || ''));
};
$('btnNewProject').onclick = () => $('newProjectForm').classList.toggle('hidden');
$('npCreate').onclick = async () => {
  const title = $('npTitle').value.trim() || '未命名短剧';
  const p = await api('POST', '/api/projects', { title, aspect: $('npAspect').value });
  currentId = p.id;
  $('newProjectForm').classList.add('hidden');
  refresh();
};
$('btnAddShot').onclick = async () => {
  const p = currentProject(); if (!p) return;
  const prompt = $('nsPrompt').value.trim();
  if (!prompt) { toast('先写提示词', true); return; }
  await api('POST', `/api/projects/${p.id}/shots`, {
    prompt, caption: $('nsCaption').value.trim(),
    kind: $('nsKind').value, duration: Number($('nsDuration').value),
    holdSec: Number($('nsHold').value) || 4, refShotId: $('nsRef').value || null,
  });
  $('nsPrompt').value = ''; $('nsCaption').value = '';
  refresh();
};
$('btnStoryboard').onclick = async (ev) => {
  const p = currentProject(); if (!p) return;
  const idea = $('aiIdea').value.trim();
  if (!idea) { toast('先写一句话想法', true); return; }
  ev.target.disabled = true; ev.target.textContent = '编剧＋分镜中…（约 1-2 分钟）';
  try {
    const r = await api('POST', `/api/projects/${p.id}/ai-storyboard`, { idea, skillId: $('aiSkill').value || null });
    const box = $('aiOutline');
    let txt = '【编剧大纲】\n' + r.outline;
    if (r.visualBible) txt += '\n\n【美术·视觉圣经】\n' + r.visualBible;
    if (r.review) txt += '\n\n' + formatReview(r.review);
    box.textContent = txt;
    box.classList.remove('hidden');
    toast('已生成 ' + r.shots.length + ' 个分镜');
    refresh();
  } catch (e) { toast(e.message, true); }
  ev.target.disabled = false; ev.target.textContent = '编剧＋分镜 一键生成';
};
function formatReview(rv) {
  let t = '【审片 Agent】' + (rv.score !== null && rv.score !== undefined ? '评分 ' + rv.score + ' 分。' : '') + (rv.verdict || '');
  for (const i of rv.issues || []) t += '\n- 镜头' + i.shot + '：' + i.problem + ' → ' + i.fix;
  if (!rv.issues || !rv.issues.length) t += '\n- 没有发现硬伤';
  return t;
}
$('btnOptimize').onclick = async () => {
  const p = currentProject();
  if (!p || !p.shots.length) return toast('项目里还没有镜头', true);
  try {
    toast('提示词工程师优化中，约 1 分钟…');
    const r = await api('POST', '/api/projects/' + p.id + '/ai-optimize', {});
    toast('已优化 ' + r.count + ' 个镜头，生成时自动用优化版');
    refresh();
  } catch (e) { toast(e.message, true); }
};
$('btnSmartRun').onclick = async () => {
  const p = currentProject();
  if (!p) return;
  const idea = ($('aiIdea').value || '').trim() || p.title;
  try {
    const r = await api('POST', '/api/projects/' + p.id + '/smart-run', { idea, skillId: $('aiSkill').value || null });
    if (r.started === false) return toast('这个项目已经在智能生产中了', true);
    toast('🧠 决策引擎已接管：策划 → 分镜 → 审片回炉 → 优化 → 生成 → 成片，看下方决策日志');
    refresh();
  } catch (e) { toast(e.message, true); }
};
$('btnReview').onclick = async (ev) => {
  const p = currentProject(); if (!p) return;
  ev.target.disabled = true; ev.target.textContent = '审片中…';
  try {
    const r = await api('POST', `/api/projects/${p.id}/ai-review`);
    const box = $('aiOutline');
    box.textContent = formatReview(r.review);
    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) { toast(e.message, true); }
  ev.target.disabled = false; ev.target.textContent = '🔍 审片检查';
};
$('btnPolish').onclick = async (ev) => {
  const text = $('nsPrompt').value.trim();
  if (!text) { toast('先在提示词框里写点描述', true); return; }
  const p = currentProject();
  ev.target.disabled = true; ev.target.textContent = '润色中…';
  try {
    const r = await api('POST', '/api/agents/polish', { text, aspect: p ? p.aspect : '9:16', duration: Number($('nsDuration').value) || 5 });
    $('nsPrompt').value = r.prompt;
    toast('已润色成英文公式提示词');
  } catch (e) { toast(e.message, true); }
  ev.target.disabled = false; ev.target.textContent = '🪄 润色提示词';
};
$('btnGenAll').onclick = async () => {
  const p = currentProject(); if (!p) return;
  try { const r = await api('POST', `/api/projects/${p.id}/generate-all`); toast('已入队 ' + r.queued + ' 个镜头'); refresh(); }
  catch (e) { toast(e.message, true); }
};
function formatEditPlan(pl) {
  let t = '【剪辑方案】' + (pl.summary || '');
  if (pl.pace) t += '\n节奏：' + pl.pace;
  t += '\n字幕：字号 ' + pl.subtitle.fontSize + '，距底 ' + pl.subtitle.marginV + '｜BGM 音量：' + pl.bgmVolume + '｜封面：第 ' + pl.coverShot + ' 镜';
  if (pl.title) t += '\n建议标题：' + pl.title;
  if (pl.endCard) t += '\n结尾引导：' + pl.endCard;
  for (const n of pl.notes || []) t += '\n- 镜头' + n.shot + '：' + n.note;
  t += '\n（点「一键成片」即按此方案的字幕/BGM/封面出片）';
  return t;
}
$('btnEditPlan').onclick = async (ev) => {
  const p = currentProject(); if (!p) return;
  ev.target.disabled = true; ev.target.textContent = '剪辑师思考中…';
  try {
    const r = await api('POST', `/api/projects/${p.id}/ai-edit-plan`);
    const box = $('editPlanBox');
    box.textContent = formatEditPlan(r.editPlan);
    box.classList.remove('hidden');
    toast('剪辑方案已生成，成片会按它执行');
    refresh();
  } catch (e) { toast(e.message, true); }
  ev.target.disabled = false; ev.target.textContent = '✂️ 剪辑方案';
};
$('projTransition').onchange = async () => {
  const p = currentProject();
  if (!p) return;
  try {
    await api('POST', '/api/projects/' + p.id + '/transition', { value: $('projTransition').value });
    p.transition = $('projTransition').value;
    toast('转场已设置，下次成片生效');
  } catch (e) { toast(e.message, true); }
};
$('btnExport').onclick = async (ev) => {
  const p = currentProject(); if (!p) return;
  ev.target.disabled = true; ev.target.textContent = '剪辑中…（可能几分钟）';
  try { const r = await api('POST', `/api/projects/${p.id}/export`); toast('成片完成：' + r.file); refresh(); }
  catch (e) { toast('成片失败：' + e.message, true); }
  ev.target.disabled = false; ev.target.textContent = '🎞 一键成片';
};
$('btnDelProject').onclick = async () => {
  const p = currentProject(); if (!p) return;
  if (confirm('删除项目「' + p.title + '」？（已生成素材文件保留在 data/media）')) {
    await api('DELETE', `/api/projects/${p.id}`);
    currentId = null; refresh();
  }
};
function renderProjRefs(p) {
  const box = $('projRefs');
  if (!box) return;
  box.innerHTML = '';
  const refs = (p && p.refs) || [];
  if (!refs.length) {
    const h = document.createElement('span');
    h.className = 'hint';
    h.textContent = '参考素材：可上传人脸照片 / 做好的建模图 / 产品图 / 参考视频——生成时每镜自动带图锚定主体（视频自动抽首帧）。';
    box.appendChild(h);
    return;
  }
  for (const r of refs) {
    const wrap = document.createElement('span');
    wrap.style.cssText = 'position:relative;display:inline-block';
    const img = document.createElement('img');
    img.src = '/media/' + (r.frameFile || r.file);
    img.style.cssText = 'width:64px;height:64px;object-fit:cover;border-radius:12px;border:2px solid rgba(212,146,42,.55)';
    img.title = r.kind === 'video' ? '参考视频（已抽首帧）' : '参考图';
    const del = document.createElement('button');
    del.className = 'btn small danger';
    del.textContent = '×';
    del.style.cssText = 'position:absolute;top:-6px;right:-6px;border-radius:999px;padding:0 6px;line-height:1.4';
    del.onclick = async () => { try { await api('DELETE', '/api/projects/' + p.id + '/refs/' + r.id); refresh(); } catch (e) { toast(e.message, true); } };
    wrap.appendChild(img); wrap.appendChild(del);
    box.appendChild(wrap);
  }
  const tip = document.createElement('span');
  tip.className = 'hint';
  tip.textContent = '已带 ' + refs.length + ' 张参考图，生成时自动锚定主体（人脸/建模/产品）。';
  box.appendChild(tip);
}
$('refInput').onchange = async () => {
  const p = currentProject();
  const files = [...($('refInput').files || [])];
  if (!p || !files.length) return;
  for (const f of files) {
    const ext = '.' + f.name.split('.').pop().toLowerCase();
    const res = await fetch('/api/projects/' + p.id + '/refs', { method: 'POST', headers: { 'x-file-ext': ext }, body: f });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { toast(j.error || '参考素材上传失败', true); continue; }
    toast('参考素材已加入：' + (j.ref && j.ref.kind === 'video' ? '视频（已抽首帧）' : '图片'));
  }
  $('refInput').value = '';
  refresh();
};
const projTtsEl = $('projTts');
if (projTtsEl) projTtsEl.onchange = async () => {
  const p = currentProject();
  if (!p) return;
  try {
    await api('POST', '/api/projects/' + p.id + '/tts', { enabled: projTtsEl.checked });
    toast(projTtsEl.checked ? '配音已开：导出时自动生成旁白' : '配音已关');
    refresh();
  } catch (e) { toast(e.message, true); }
};
$('bgmInput').onchange = async () => {
  const p = currentProject(); const f = $('bgmInput').files[0];
  if (!p || !f) return;
  const ext = '.' + f.name.split('.').pop().toLowerCase();
  const res = await fetch(`/api/projects/${p.id}/bgm`, { method: 'POST', headers: { 'x-file-ext': ext }, body: f });
  const j = await res.json();
  if (!res.ok) { toast(j.error || 'BGM 上传失败', true); return; }
  toast('BGM 已设置'); refresh();
};

refresh().then(() => testUpstream()).catch((e) => toast('加载失败：' + e.message, true));
setInterval(() => { refresh().catch(() => {}); }, 4000);


// 技能库分区折叠：把静态 h4 标题和其内容包成 details，页面不再一长条
(function wrapLibrarySections() {
  const anchor = $('promptLib');
  if (!anchor) return;
  const container = anchor.parentElement;
  if (!container || container.dataset.wrapped) return;
  container.dataset.wrapped = '1';
  const heads = Array.from(container.querySelectorAll(':scope > h4'));
  heads.forEach((h, idx) => {
    const body = h.nextElementSibling;
    if (!body) return;
    const det = document.createElement('details');
    det.className = 'libsec';
    if (idx === 0) det.open = true;
    const sum = document.createElement('summary');
    sum.textContent = h.textContent;
    const wrap = document.createElement('div');
    wrap.className = 'libsec-body';
    container.insertBefore(det, h);
    det.appendChild(sum);
    det.appendChild(wrap);
    wrap.appendChild(body);
    h.remove();
  });
})();
