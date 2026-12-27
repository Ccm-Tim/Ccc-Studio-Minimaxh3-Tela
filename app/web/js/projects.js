// 🎬 项目视频工作台 — 项目卡片墙 → 项目内页（生成 + 排序 + 剪辑 + 合并输出）
import { api } from './api.js?v=13';
import { el, toast, openModal, closeModal, framesToSeconds, secondsToFrames, snapFrames, mediaUrl,
         wireRefDrag, pushUploadingRef, finishUploadingRef, computeKnots } from './components.js?v=8';
import { createPromptEditor, refreshPromptEditor, insertPromptAsset, syncPromptEditor } from './components/prompt_editor.js?v=1';
import { initUiPrefs, registerUiPrefsExtension } from './ui_prefs.js?v=5';
import { initTips } from './tooltip.js?v=1';

initUiPrefs();
initTips();
registerUiPrefsExtension(renderProjectPrefsExtra);

const H3_SIZES = ['480x832', '832x480', '576x1024', '1024x576', '736x1280', '1280x736',
  '832x1216', '1216x832', '960x960', '1088x1920', '1920x1088', '1088x1088'];
// 官方常用多档 MP 对应的 16:9 画幅（9:16 为其宽高互换）。
const H3_MORE_SIZES = [
  '608x352', '736x416', '864x480', '960x544', '1056x608', '1152x640',
  '1216x672', '1344x768', '1376x768', '1504x832', '1664x928', '1696x960', '1824x1024',
  '352x608', '416x736', '480x864', '544x960', '608x1056', '640x1152',
  '672x1216', '768x1344', '768x1376', '832x1504', '928x1664', '960x1696', '1024x1824',
];
const SIZE_MP_LABEL = {
  '480x832': '0.4 MP', '832x480': '0.4 MP',
  '576x1024': '0.6 MP', '1024x576': '0.6 MP',
  '736x1280': '0.92 MP', '1280x736': '0.92 MP',
  '832x1216': '1.0 MP', '1216x832': '1.0 MP',
  '960x960': '0.92 MP',
  '1088x1920': '2.0 MP', '1920x1088': '2.0 MP',
  '1088x1088': '1.2 MP',
  '608x352': '0.2 MP', '352x608': '0.2 MP',
  '736x416': '0.3 MP', '416x736': '0.3 MP',
  '864x480': '0.4 MP', '480x864': '0.4 MP',
  '960x544': '0.5 MP', '544x960': '0.5 MP',
  '1056x608': '0.6 MP', '608x1056': '0.6 MP',
  '1152x640': '0.7 MP', '640x1152': '0.7 MP',
  '1216x672': '0.8 MP', '672x1216': '0.8 MP',
  '1344x768': '0.98 MP', '768x1344': '0.98 MP',
  '1376x768': '1.0 MP', '768x1376': '1.0 MP',
  '1504x832': '1.2 MP', '832x1504': '1.2 MP',
  '1664x928': '1.5 MP', '928x1664': '1.5 MP',
  '1696x960': '1.6 MP', '960x1696': '1.6 MP',
  '1824x1024': '1.8 MP', '1024x1824': '1.8 MP',
};
const ALL_H3_SIZES = [...new Set([...H3_SIZES, ...H3_MORE_SIZES])];
const RATIOS = { '16:9': 16 / 9, '9:16': 9 / 16, '4:3': 4 / 3, '3:4': 3 / 4,
  '3:2': 3 / 2, '2:3': 2 / 3, '1:1': 1, '21:9': 21 / 9 };
const MP_LADDER = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.92, 1.0, 1.2, 1.5, 1.6, 2.0];
const RELAY_OVERLAP_DEFAULT = 39;
// Seamless relay inputs are effective (post-trim) frames. The backend adds
// RELAY_OVERLAP_DEFAULT, then snaps the generated total to 17k+5; this mirrors
// that decision so the group header/hint show what the edited clip will be.
function relayEffectiveFramesForNet(net) {
  const n = Math.max(1, Number(net) || 73);
  const k = Math.max(1, Math.round((n + RELAY_OVERLAP_DEFAULT - 5) / 17));
  return 17 * k + 5 - RELAY_OVERLAP_DEFAULT;
}
const SAMPLERS = ['lcm', 'euler', 'piflow', 'res_2s', 'euler_ancestral', 'res_multistep',
  'dpmpp_2m', 'dpmpp_2m_sde', 'er_sde', 'dpmpp_3m_sde'];
const SCHED_OPTS = [{ v: '12/3', t: '标准 12/3' }, { v: '6/3', t: '轻快 6/3' },
  { v: '15/3', t: '平滑 15/3' }, { v: '17/3', t: '电影感 17/3' }];
const SIGMA_PRESETS = [
  { id: 'sigma_5_dmad', t: '1 · 5步 Sigmas（配4步 LoRA，如 DMAD）', csv: '1,0.98234,0.9234,0.7207,0.3604,0' },
  { id: 'sigma_6_viggle', t: '2 · Viggle Remake Edit 6步 Sigmas', csv: '1,0.983607,0.96,0.923077,0.857143,0.705882,0' },
  { id: 'sigma_8', t: '3 · 8步 Sigmas', csv: '1,0.976744,0.947368,0.909091,0.857143,0.782609,0.666667,0.461538,0' },
  { id: 'sigma_10', t: '4 · 10步 Sigmas（吃猪侠）', csv: '1,0.9882,0.973,0.9524,0.9231,0.878,0.8,0.6316,0.4737,0.1579,0' },
  { id: 'sigma_12', t: '5 · 12步 Sigmas', csv: '1,0.9925,0.9836,0.973,0.96,0.9438,0.9231,0.8955,0.8571,0.8,0.7059,0.5217,0' },
  { id: 'sigma_15', t: '6 · 15步 Sigmas（吃猪侠）', csv: '1,0.99,0.975,0.95,0.915,0.87,0.81,0.735,0.645,0.545,0.435,0.325,0.22,0.13,0.055,0' },
];
function _sigmaPresetIdFor(raw) {
  const cur = _parseCustomKnots(raw);
  if (!cur.ok) return '__custom';
  return SIGMA_PRESETS.find(p => _parseCustomKnots(p.csv).csv === cur.csv)?.id || '__custom';
}

// 原生 <select> 带搜索的浮层版本。保留原 select 作为真实值和 options 来源，
// 这样保存、提交和已有的联动代码不需要改动。
let _searchSelectClose = null;
function makeSearchSelect(select, opts = {}) {
  select.classList.add('ssel-native');
  const wrap = el(`<div class="ssel"></div>`);
  const btn = el(`<button type="button" class="ssel-btn" aria-haspopup="listbox" aria-expanded="false"><span class="ssel-value"></span><span class="ssel-caret">▾</span></button>`);
  if (opts.name) btn.setAttribute('aria-label', opts.name);
  const pop = el(`<div class="ssel-pop" hidden>
    <input type="search" class="ssel-input" placeholder="${escHtml(opts.searchPlaceholder || '搜索…')}" aria-label="${escHtml(opts.searchPlaceholder || '搜索选项')}" autocomplete="off" spellcheck="false">
    <div class="ssel-list" role="listbox"></div>
    <div class="ssel-empty muted" hidden>没有匹配项</div>
  </div>`);
  wrap.append(select, btn);
  const valueEl = btn.querySelector('.ssel-value');
  const input = pop.querySelector('.ssel-input');
  const list = pop.querySelector('.ssel-list');
  const empty = pop.querySelector('.ssel-empty');
  let isOpen = false;

  const sync = () => {
    const o = select.options[select.selectedIndex];
    valueEl.textContent = o ? o.textContent : '';
    btn.title = o ? o.textContent : '';
  };
  const build = () => {
    const terms = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const frag = document.createDocumentFragment();
    let shown = 0;
    for (const o of select.options) {
      const hay = `${o.textContent} ${o.value}`.toLowerCase();
      if (terms.length && !terms.every(t => hay.includes(t))) continue;
      shown++;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ssel-opt' + (o.value === select.value ? ' selected' : '');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', o.value === select.value ? 'true' : 'false');
      item.title = o.textContent;
      item.textContent = o.textContent;
      item.onclick = () => {
        select.value = o.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        sync();
        close();
        btn.focus();
      };
      frag.appendChild(item);
    }
    list.replaceChildren(frag);
    empty.hidden = shown > 0;
    if (!terms.length) list.querySelector('.ssel-opt.selected')?.scrollIntoView({ block: 'nearest' });
  };
  const position = () => {
    const r = btn.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(r.width, 420), vw - 16);
    pop.style.width = `${width}px`;
    let left = r.left;
    if (left + width > vw - 8) left = vw - width - 8;
    pop.style.left = `${Math.max(8, left)}px`;
    pop.style.top = '0px';
    const ph = pop.offsetHeight;
    let top = r.bottom + 5;
    if (top + ph > vh - 8) top = Math.max(8, r.top - 5 - ph);
    pop.style.top = `${top}px`;
  };
  function close() {
    if (!isOpen) return;
    isOpen = false;
    pop.hidden = true;
    pop.remove();
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', position);
    window.removeEventListener('scroll', onScroll, true);
    if (_searchSelectClose === close) _searchSelectClose = null;
  }
  function onPointer(e) {
    if (!wrap.contains(e.target) && !pop.contains(e.target)) close();
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      close(); btn.focus();
    }
  }
  function onScroll(e) {
    if (!pop.contains(e.target)) close();
  }
  function openPop() {
    if (isOpen) return;
    if (_searchSelectClose) _searchSelectClose();
    _searchSelectClose = close;
    isOpen = true;
    input.value = '';
    build();
    if (pop.parentNode !== document.body) document.body.appendChild(pop);
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    position();
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', onScroll, true);
    requestAnimationFrame(() => {
      input.focus();
      list.querySelector('.ssel-opt.selected')?.scrollIntoView({ block: 'nearest' });
    });
  }
  btn.onclick = () => { if (isOpen) close(); else openPop(); };
  input.oninput = build;
  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      const first = list.querySelector('.ssel-opt');
      if (first) { e.preventDefault(); first.click(); }
    } else if (e.key === 'ArrowDown') {
      const first = list.querySelector('.ssel-opt');
      if (first) { e.preventDefault(); first.focus(); }
    }
  };
  list.addEventListener('keydown', (e) => {
    const cur = document.activeElement;
    if (!cur || !cur.classList.contains('ssel-opt')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = [...list.querySelectorAll('.ssel-opt')];
      const i = items.indexOf(cur);
      const next = items[i + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) next.focus();
    }
  });
  select.addEventListener('change', sync);
  sync();
  return { el: wrap, sync, close };
}
const REF_MP_CHOICES = [
  ['', '默认（自适应）'], ['match', 'match（匹配）'], ['max', 'max（不放大）'],
  ['0.23mp', '0.23 MP'], ['0.3mp', '0.3 MP'], ['0.4mp', '0.4 MP'], ['0.5mp', '0.5 MP'],
  ['0.6mp', '0.6 MP'], ['0.7mp', '0.7 MP'], ['0.8mp', '0.8 MP'], ['0.92mp', '0.92 MP'],
  ['1.2mp', '1.2 MP'], ['1.5mp', '1.5 MP'], ['2.0mp', '2.0 MP'],
];
const SEED_MODE_META = {
  random: { label: 'Randomize Each Time', icon: '🎲', hint: '每次生成都会重新随机；数值框显示 -1。' },
  fixed: { label: 'New Fixed Random', icon: '🎲', hint: '固定使用这个数值；再次点「New Fixed Random」会换一颗新种子。' },
  last: { label: 'Use Last Queued Seed', icon: '♻', hint: '已填入上一段生成实际使用的种子并固定；再点此模式可更新为最新一段。' },
};
function seedModeOf(g) {
  const mode = g.seed_mode;
  if (mode === 'last' && Number(g.seed) > 0) return 'last';
  if (mode === 'random' || !(Number(g.seed) > 0)) return 'random';
  return 'fixed';
}
function freshFixedSeed() {
  try {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return (a[0] % 2147483647) + 1;
  } catch {
    return Math.floor(Math.random() * 2147483646) + 1;
  }
}
const PREVIEW_AUTO_LIMIT_MB = 320;
let systemMetrics = null;
function previewAutoLimitMB() {
  const total = Number(systemMetrics?.ram_total_mb) || 0;
  if (!(total > 0)) return PREVIEW_AUTO_LIMIT_MB;
  // The original 320 MB limit was tuned on a 32 GB host. Give extra RAM a
  // proportional preview allowance (32 GB→320 MB, 64 GB→~1.9 GB, 128 GB→~5.1 GB).
  const extraGb = Math.max(0, total / 1024 - 32);
  return Math.round(PREVIEW_AUTO_LIMIT_MB + extraGb * 50);
}
function groupPreviewEstimate(g, idx) {
  const m = /^(\d+)x(\d+)$/i.exec(String(g.size || '').trim());
  if (!m) return null;
  const frames = (Number(g.frames) || 0) + ((idx > 0 && g.seamless) ? RELAY_OVERLAP_DEFAULT : 0);
  const mb = Number(m[1]) * Number(m[2]) * frames * 3 / (1024 * 1024);
  const limit = previewAutoLimitMB();
  return { mb: Math.round(mb * 10) / 10, frames, limit, heavy: mb >= limit };
}
function formatPreviewMB(mb) {
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)}GB` : `${Math.round(mb)}MB`;
}
function toggleGroupPreviewForce(g, idx) {
  if (g.preview_force) {
    g.preview_force = false;
    saveProject({ settings: st() });
    refreshGroupPreviews();
    toast('已恢复自动预览策略：小/中任务开，大任务自动关（下次生成生效）', 'ok', 3600);
    return;
  }
  const est = groupPreviewEstimate(g, idx);
  const risk = est?.heavy
    ? `当前估算解码缓冲约 ${formatPreviewMB(est.mb)}，已超过本机 ${est.limit}MB 自动保护线；重任务将改用 Tela linear 轻量预览。`
    : '强制开启会优先使用 Tela auto 预览。';
  if (!confirm(`手动强制开启实时预览？\n${risk}\n\n预览解码需要额外内存/显存，可能导致生成变慢、显存不足或失败。确定开启吗？`)) return;
  g.preview_force = true;
  saveProject({ settings: st() });
  refreshGroupPreviews();
  toast('已设置为强制开启实时预览（重任务用 Tela linear 轻量档；下次生成生效，可能增加内存/显存占用）', 'warn', 5200);
}
function refreshGroupPreviews() {
  if (view !== 'project' || !pid || document.visibilityState === 'hidden') return;
  const root = document.getElementById('pj-groups');
  if (!root) return;
  const s = st();
  root.querySelectorAll('.g-live-preview').forEach(pv => {
    const gid = pv.dataset.liveGid;
    const idx = s.gen_groups.findIndex(x => x.id === gid);
    if (idx < 0) return;
    const g = s.gen_groups[idx];
    const est = groupPreviewEstimate(g, idx);
    const related = (jobs || []).filter(j => j.type === 'render' && j.params?.project_id === pid && j.params?.group_id === gid)
      .sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0));
    const runningJob = related.find(j => j.status === 'running' || j.status === 'postprocess');
    const active = runningJob || related.find(j => j.status === 'queued') || null;
    const latestJob = related[0] || null;
    const activeId = active?.id || '';
    const shot = pv.querySelector('.glp-shot');
    const img = pv.querySelector('.glp-img');
    const empty = pv.querySelector('.glp-empty');
    const statusEl = pv.querySelector('.glp-status');
    const forceBtn = pv.querySelector('.glp-force');
    if (pv.dataset.liveJob !== activeId) {
      pv.dataset.liveJob = activeId;
      pv.dataset.glpFetchAt = '0';
      img.hidden = true;
      img.removeAttribute('src');
      pv.classList.remove('has-frame', 'is-live', 'is-autooff');
      shot.classList.remove('expanded');
      shot.setAttribute('aria-expanded', 'false');
    }
    let text = '生成时显示预览';
    let status = '';
    let live = false;
    let autoOff = false;
    let showForce = !!(g.preview_force || est?.heavy);
    let policyShort = '自动开启';
    if (g.preview_force) {
      policyShort = est?.heavy ? `手动强开 · linear（估算 ${formatPreviewMB(est.mb)}）` : '手动强开 · auto';
    } else if (est?.heavy) {
      policyShort = `自动关闭 · 估算 ${formatPreviewMB(est.mb)} ≥ 本机预算 ${est.limit}MB`;
    } else if (est && est.mb >= PREVIEW_AUTO_LIMIT_MB) {
      policyShort = `自动开启 · linear 轻量 · 估算 ${formatPreviewMB(est.mb)} / 预算 ${formatPreviewMB(est.limit)}`;
    } else if (est) {
      policyShort = `自动开启 · 估算 ${Math.round(est.mb)}MB / 预算 ${formatPreviewMB(est.limit)}`;
    }
    if (active && active.status === 'queued') {
      text = '排队中…';
      status = '等待前面的任务完成';
      autoOff = String(active.params?.preview || 'auto').toLowerCase() === 'off';
    } else if (runningJob) {
      const pct = Math.round((Number(active.progress) || 0) * 100);
      const mode = String(active.params?.preview || 'auto').toLowerCase();
      const off = mode === 'off';
      const forcedForActive = !!active.params?.preview_force;
      if (off) {
        text = '自动关闭预览';
        autoOff = true;
        status = (g.preview_force && !forcedForActive)
          ? '本次任务启动时已自动关闭；强开设置将在下次生成生效'
          : `大任务自动关闭预览（估算缓冲 ${est ? formatPreviewMB(est.mb) : '较大'}${est ? ` ≥ 本机预算 ${est.limit}MB` : ''}）`;
      } else if (active.preview_available || pv.classList.contains('has-frame')) {
        text = 'TELA LIVE';
        live = true;
        status = `生成中 ${pct}% · 实时预览` +
          (forcedForActive ? (mode === 'linear' ? ' · linear 手动强开' : ' · 手动强开') : (mode === 'linear' ? ' · linear 自动' : ''));
      } else if (pct >= 60) {
        text = forcedForActive ? '已强制开启 · 暂无图' : '暂无实时预览';
        status = `生成中 ${pct}% · Tela 暂未输出预览（可能显存预算不足或已被引擎关闭）`;
      } else if (forcedForActive) {
        text = '已强制开启';
        status = `生成中 ${pct}% · ${mode === 'linear' ? 'linear 轻量预览 · ' : ''}等待首帧…`;
      } else {
        text = '等待首帧预览…';
        status = `生成中 ${pct}% · 等待 Tela 预览帧`;
      }
    } else {
      const lastStatus = latestJob?.status;
      if (lastStatus === 'done') {
        text = '✓ 已完成';
        status = `下次预览：${policyShort}`;
        autoOff = !g.preview_force && !!est?.heavy;
      } else if (lastStatus === 'failed') {
        text = '上次生成失败';
        status = `下次预览：${policyShort}`;
        autoOff = !g.preview_force && !!est?.heavy;
      } else if (lastStatus === 'cancelled') {
        text = '上次已取消';
        status = `下次预览：${policyShort}`;
        autoOff = !g.preview_force && !!est?.heavy;
      } else if (g.preview_force) {
        text = '已强制开启预览';
        status = est?.heavy
          ? '下次生成生效 · linear 轻量预览 · 可能增加内存/显存'
          : '下次生成生效 · auto 预览';
      } else if (est?.heavy) {
        text = '大任务自动关闭';
        autoOff = true;
        status = `自动保护关闭 · 估算 ${formatPreviewMB(est.mb)} ≥ 本机预算 ${est.limit}MB`;
      } else if (est) {
        status = est.mb >= PREVIEW_AUTO_LIMIT_MB
          ? `自动开启 · linear 轻量 · 估算 ${formatPreviewMB(est.mb)} / 预算 ${formatPreviewMB(est.limit)}`
          : `自动开启 · 估算 ${Math.round(est.mb)}MB / 预算 ${formatPreviewMB(est.limit)}`;
      } else {
        status = '自动开启 · 生成时显示';
      }
    }
    if (autoOff) showForce = true;
    empty.textContent = text;
    statusEl.textContent = status;
    pv.classList.toggle('is-live', live);
    pv.classList.toggle('is-autooff', autoOff);
    forceBtn.hidden = !showForce;
    if (g.preview_force) {
      forceBtn.textContent = '恢复自动预览';
      forceBtn.title = '取消强制开启，恢复自动策略（下次生成生效）';
    } else {
      forceBtn.textContent = est?.heavy ? '⚠ 强制开启预览' : '强制开启预览';
      forceBtn.title = '强制开启预览，会提示内存/显存风险；下次生成生效';
    }
    const r = pv.getBoundingClientRect();
    const onScreen = shot.classList.contains('expanded') ||
      (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth);
    if (runningJob && runningJob.preview_available && onScreen) {
      const now = Date.now();
      if (now - Number(pv.dataset.glpFetchAt || 0) >= 900) {
        pv.dataset.glpFetchAt = String(now);
        const url = `/api/jobs/${encodeURIComponent(active.id)}/preview?t=${now}`;
        const loader = new Image();
        loader.onload = () => {
          if (!pv.isConnected || pv.dataset.liveJob !== activeId) return;
          img.src = url;
          img.hidden = false;
          pv.classList.add('has-frame');
        };
        loader.src = url;
      }
    }
  });
}

const LIMITS = { image: 9, video: 3, audio: 3 };
let groupSeq = 0;

let view = 'gallery';   // gallery | project
let pid = null;
let proj = null;
let models = null;
let jobs = [];
let dragId = null;
let saveT = null;
let _pendingPatch = null;
let _saveLoopPromise = null;
let _saveState = 'saved';
let _lastSavedAt = 0;
let _lastSaveError = '';
let _saveErrToasted = false;
let mergedItems = [];
let mergedSelected = '';
let _mergedTop = '';
let _mergedSig = '';
let workspaceRoot = '';
let outdirVal = '';
let clipStrength = 0.6;
let clipAudio = 'transition';
let queuePanelOpen = false;
let queueAutoFree = false;
let outputNaming = { enabled: true, video_prefix: 'H3CSVideo', image_prefix: 'H3CSImage' };
let _clipsSig = '';    // 片段列表数据签名：轮询时没变化就不重建 DOM（防缩略图闪烁）
let _queueSig = '';    // 队列面板数据签名：同上
let _jobTipId = '';
let _jobTipAnchor = null;
let _jobTipBox = null;
const GALLERY_SORT_KEY = 'ccc.studio.gallery_sort';
const GALLERY_SORTS = ['manual', 'name', 'created', 'updated'];
let galleryProjects = [];
let galleryOrder = [];
let galleryView = { q: '', created: '', updated: '', sort: 'manual' };
try {
  const storedSort = localStorage.getItem(GALLERY_SORT_KEY);
  if (GALLERY_SORTS.includes(storedSort)) galleryView.sort = storedSort;
} catch { /* storage unavailable */ }

function _galleryMonth(ts) {
  const d = new Date(Number(ts) * 1000);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function _galleryDateTime(ts) {
  const d = new Date(Number(ts) * 1000);
  if (!Number.isFinite(d.getTime())) return '未知';
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function _gallerySaveSort() {
  try { localStorage.setItem(GALLERY_SORT_KEY, galleryView.sort); } catch { /* */ }
}

function st() {
  const s = proj.settings ||= {};
  // migrate legacy scheduler labels ("标准 12/3") to raw values ("12/3")
  const vals = SCHED_OPTS.map(o => o.v);
  if (s.scheduler && !vals.includes(s.scheduler)) {
    s.scheduler = (SCHED_OPTS.find(o => String(s.scheduler).includes(o.t.split(' ')[0])) || { v: '12/3' }).v;
  }
  // migrate legacy single-form into generation groups (min 1)
  if (!s.gen_groups || !s.gen_groups.length) {
    s.gen_groups = [{ id: 'g1', name: '生成组 1', open: true,
      prompt: s.prompt || '', refs: s.refs || { image: [], video: [], audio: [] },
      ratio: s.ratio || '9:16', size: s.size || '480x832',
      frames: s.frames || 73, seed: s.seed ?? -1 }];
  }
  return s;
}
function clipsArr() { return proj.clips ||= []; }
function _saveClock(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
function setSaveUI(state) {
  _saveState = state;
  const label = state === 'saving' ? '正在保存…'
    : state === 'dirty' ? '有改动待保存'
    : state === 'error' ? '保存失败，可重试'
    : `已保存${_lastSavedAt ? ' · ' + _saveClock(_lastSavedAt) : ''}`;
  document.querySelectorAll('[data-save-state]').forEach(node => {
    node.className = `save-state ${state}`;
    const t = node.querySelector('.save-label');
    if (t) t.textContent = label;
  });
  const btn = document.getElementById('p-save');
  if (btn) {
    btn.disabled = state === 'saving';
    btn.textContent = state === 'saving' ? '⏳ 保存中…'
      : state === 'error' ? '↻ 重试保存当前设置' : '💾 保存当前设置';
    btn.title = '立即保存当前项目的全部设置（Ctrl+S）';
  }
}
async function _drainSave() {
  clearTimeout(saveT); saveT = null;
  while (_pendingPatch) {
    const patch = _pendingPatch;
    _pendingPatch = null;
    setSaveUI('saving');
    try {
      const r = await fetch(`/api/projects/${pid}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch), keepalive: true,
      });
      if (!r.ok) {
        let msg = `${r.status}`;
        try { const j = await r.json(); msg = j.detail || msg; } catch { /* plain */ }
        throw new Error(msg);
      }
      // 绝不把响应回写 proj：慢响应会覆盖用户更新中的状态。
      _lastSavedAt = Date.now();
      _lastSaveError = '';
    } catch (e) {
      // 保留未发送成功的完整 patch；若期间又有新改动，较新的顶层 key 优先
      _pendingPatch = Object.assign({}, patch, _pendingPatch || {});
      _lastSaveError = e.message || String(e);
      setSaveUI('error');
      if (!_saveErrToasted) {
        toast(`保存失败: ${_lastSaveError}`, 'err', 7000);
        _saveErrToasted = true;
      }
      return;
    }
  }
  _saveErrToasted = false;
  setSaveUI('saved');
}
function flushSave() {
  clearTimeout(saveT); saveT = null;
  if (!_saveLoopPromise) {
    _saveLoopPromise = _drainSave().finally(() => {
      _saveLoopPromise = null;
      // 保存期间若又产生改动：继续自动保存（失败状态等用户点按钮/下次改动）
      if (_pendingPatch && _saveState !== 'saving' && _saveState !== 'error') {
        saveT = setTimeout(() => flushSave(), 350);
      }
    });
  }
  return _saveLoopPromise;
}
function saveProject(patch) {
  // 合并待发送 patch，避免旧的 500ms 防抖把 settings / clips 中的一项吃掉
  _pendingPatch = Object.assign({}, _pendingPatch || {}, patch);
  if (_saveState !== 'saving') setSaveUI('dirty');
  clearTimeout(saveT);
  saveT = setTimeout(() => flushSave(), 450);
}
async function saveNow() {
  if (_saveLoopPromise) await _saveLoopPromise.catch(() => {});
  await flushSave();
  if (_saveState === 'saved') {
    toast('当前项目设置已保存', 'ok', 3500);
    return true;
  }
  toast(`保存失败：${_lastSaveError || '未知错误'}`, 'err', 7000);
  return false;
}
function tagOf(kind) { return kind === 'image' ? 'Picture' : kind === 'video' ? 'Video' : 'Audio'; }
function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
function computeH3Size(ratioKey, mp) {
  const ratio = RATIOS[ratioKey];
  const targetMp = Number(mp) || 0.8;
  if (!ratio) return `${targetMp}mp`;
  const h = Math.sqrt((targetMp * 1e6) / ratio);
  const w = h * ratio;
  const snap = (v) => Math.max(320, Math.round(v / 32) * 32);
  return `${snap(w)}x${snap(h)}`;
}
function nearestRatioKey(size) {
  const m = /^(\d+)x(\d+)$/i.exec(String(size || ''));
  if (!m) return '';
  const ratio = Number(m[1]) / Number(m[2]);
  let best = '', bestErr = Infinity;
  for (const [k, r] of Object.entries(RATIOS)) {
    const err = Math.abs(Math.log(ratio / r));
    if (err < bestErr) { best = k; bestErr = err; }
  }
  return best;
}
function nominalMpForSize(size) {
  const m = /^(\d+)x(\d+)$/i.exec(String(size || ''));
  if (!m) return 0.8;
  const actual = Number(m[1]) * Number(m[2]) / 1e6;
  let best = MP_LADDER[0], bestDiff = Infinity;
  for (const mp of MP_LADDER) {
    const diff = Math.abs(mp - actual);
    if (diff < bestDiff) { best = mp; bestDiff = diff; }
  }
  return best;
}
function mpLabelForSize(size) {
  if (SIZE_MP_LABEL[size]) return SIZE_MP_LABEL[size];
  const m = /^(\d+)x(\d+)$/i.exec(String(size || ''));
  if (!m) return '';
  return `${(Number(m[1]) * Number(m[2]) / 1e6).toFixed(2)} MP`;
}
function normalizeGroupDimension(g) {
  let changed = false;
  const oldSize = String(g.size || '').trim();
  if (/^\d+(?:\.\d+)?mp$/i.test(oldSize)) {
    // Migrate old ambiguous "1.2mp" strings: Tela needs an explicit WxH or it
    // falls back to a square. Resolve them now from the group's chosen ratio.
    g.mp = parseFloat(oldSize) || Number(g.mp) || 0.8;
    g.auto_size = true;
    g.size = computeH3Size(g.ratio || '16:9', g.mp);
    return true;
  }
  const m = /^(\d+)x(\d+)$/i.exec(oldSize);
  if (m) {
    if (g.auto_size) {
      const calc = computeH3Size(g.ratio || '16:9', Number(g.mp) || 0.8);
      if (g.size !== calc) { g.size = calc; changed = true; }
    } else {
      const nr = nearestRatioKey(oldSize);
      if (nr && g.ratio !== nr) { g.ratio = nr; changed = true; }
      const mp = nominalMpForSize(oldSize);
      if (g.mp !== mp) { g.mp = mp; changed = true; }
    }
    return changed;
  }
  g.ratio = '16:9'; g.mp = 0.4; g.auto_size = false; g.size = '832x480';
  return true;
}
function moduleState(key) {
  const s = st();
  s.module_ui ||= {};
  const m = s.module_ui[key] ||= { open: true, pinned: false };
  if (m.pinned) m.open = true;
  return m;
}
function wireModule(root) {
  const key = root?.dataset?.module;
  const head = root?.querySelector(':scope > .module-head');
  if (!key || !head) return;
  if (!head.querySelector('.mod-drag-grip')) {
    const grip = el('<span class="mod-drag-grip" title="按住拖动模块；未固定时会磁吸到其他模块的上方/下方" aria-hidden="true">⋮⋮</span>');
    const fold = head.querySelector('.mod-fold');
    if (fold) fold.insertAdjacentElement('afterend', grip);
    else head.insertBefore(grip, head.firstChild);
  }
  const state = moduleState(key);
  const refresh = () => {
    root.classList.toggle('module-collapsed', !state.open);
    root.classList.toggle('module-pinned', !!state.pinned);
    const slot = root.closest('.project-module-slot');
    if (slot) slot.classList.toggle('slot-pinned', !!state.pinned);
    const fold = head.querySelector('.mod-fold');
    const pin = head.querySelector('.mod-pin');
    head.setAttribute('aria-expanded', state.open ? 'true' : 'false');
    if (fold) {
      fold.textContent = state.open ? '▾' : '▸';
      fold.title = state.pinned ? '已固定展开；先点图钉解锁' : (state.open ? '点击收缩模块' : '点击展开模块');
    }
    if (pin) {
      pin.classList.toggle('pinned', !!state.pinned);
      pin.textContent = state.pinned ? '📌' : '📍';
      pin.title = state.pinned ? '已固定展开并锁定位置/大小：点击取消固定后，才能收缩、拖动或调宽' : '点击固定展开并锁定位置/大小，防止误操作';
      pin.setAttribute('aria-pressed', state.pinned ? 'true' : 'false');
    }
  };
  const toggle = () => {
    if (state.pinned) {
      toast('此模块已固定展开。请先点击图钉解锁，再收缩模块。', 'warn', 3500);
      return;
    }
    state.open = !state.open;
    saveProject({ settings: st() });
    refresh();
  };
  head.addEventListener('click', (e) => {
    if (e.target.closest('button, a, input, select, textarea, label, .mod-drag-grip')) return;
    toggle();
  });
  head.querySelector('.mod-fold')?.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  head.querySelector('.mod-pin')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.pinned = !state.pinned;
    if (state.pinned) state.open = true;
    saveProject({ settings: st() });
    refresh();
    toast(state.pinned ? '已固定展开并锁定位置/大小：之后点击标题、拖动或边界都不会误改' : '已取消固定展开：现在可以收缩、拖动模块或拖动边界调宽', 'ok', 3200);
  });
  refresh();
}

const _MODULE_KEYS = ['model', 'gen', 'clips', 'merged'];
const _MODULE_NAMES = { model: '模型与采样设置', gen: '视频生成组', clips: '剪辑台', merged: '合并成片' };

function moduleLayoutState() {
  const s = st();
  let m = s.module_layout;
  if (!m || typeof m !== 'object') m = s.module_layout = {};
  // left/main are arrays of rows; each row is an array of module keys.
  // Older saved layouts used flat string arrays — treat each as a one-item row.
  if (!Array.isArray(m.left)) m.left = [['model']];
  if (!Array.isArray(m.main)) m.main = [['gen'], ['clips'], ['merged']];
  const seen = new Set();
  const cleanRows = (rows) => rows.map(row => {
    const out = [];
    for (const k of (Array.isArray(row) ? row : [row])) {
      if (_MODULE_KEYS.includes(k) && !seen.has(k)) { seen.add(k); out.push(k); }
    }
    return out;
  }).filter(row => row.length);
  m.left = cleanRows(m.left);
  m.main = cleanRows(m.main);
  for (const k of _MODULE_KEYS) if (!seen.has(k)) m.main.push([k]);
  if (!m.widths || typeof m.widths !== 'object') m.widths = {};
  for (const k of Object.keys(m.widths)) {
    const v = Number(m.widths[k]);
    if (!Number.isFinite(v) || v <= 0.08 || v >= 20) delete m.widths[k];
    else m.widths[k] = v;
  }
  if (m.sideRatio !== undefined && m.sideRatio !== null) {
    const v = Number(m.sideRatio);
    if (Number.isFinite(v) && v >= 0.12 && v <= 0.65) m.sideRatio = v;
    else delete m.sideRatio;
  }
  return m;
}

function applyModuleBoardLayout(layout, left, mid, slots) {
  const ml = moduleLayoutState();
  for (const k of _MODULE_KEYS) {
    const slot = slots[k];
    if (!slot) continue;
    slot.classList.add('project-module-slot');
    slot.dataset.boardKey = k;
    if (!slot.querySelector(':scope > .mod-resize-handle')) {
      slot.appendChild(el('<div class="mod-resize-handle" title="按住拖动右侧边界调整宽度（模块固定时锁定）"></div>'));
    }
  }
  const makeRow = (keys) => {
    const row = el('<div class="module-row"></div>');
    for (const k of keys) if (slots[k]) row.appendChild(slots[k]);
    return row;
  };
  left.replaceChildren(...ml.left.map(makeRow));
  mid.replaceChildren(...ml.main.map(makeRow));
  const leftEmpty = !left.children.length;
  const mainEmpty = !mid.children.length;
  left.style.display = leftEmpty ? 'none' : '';
  mid.style.display = mainEmpty ? 'none' : '';
  layout.classList.toggle('single-pane', leftEmpty || mainEmpty);
  if (!leftEmpty && !mainEmpty && ml.sideRatio) {
    layout.style.setProperty('--side-w', `${(ml.sideRatio * 100).toFixed(2)}%`);
  } else {
    layout.style.removeProperty('--side-w');
  }
  for (const row of [...left.children, ...mid.children]) {
    const members = [...row.children];
    const n = members.length;
    for (const slot of members) {
      const k = slot.dataset.boardKey;
      const w = Number(ml.widths[k]);
      slot.style.width = '';
      if (n === 1) {
        if (Number.isFinite(w) && w > 0.25 && w < 0.995) {
          slot.style.flex = `0 0 ${(w * 100).toFixed(2)}%`;
          slot.classList.add('module-width-custom');
        } else {
          slot.style.flex = '';
          slot.classList.remove('module-width-custom');
        }
      } else {
        if (Number.isFinite(w) && w > 0.02 && w < 20) {
          slot.style.flex = `${w.toFixed(4)} 1 0%`;
          slot.classList.add('module-width-custom');
        } else {
          slot.style.flex = '';
          slot.classList.remove('module-width-custom');
        }
      }
      slot.classList.toggle('slot-pinned', !!moduleState(k).pinned);
    }
  }
}

function wireModuleBoard(layout, left, mid, slots) {
  const nameOf = (key) => _MODULE_NAMES[key] || key;
  let drag = null;
  let suppressClick = false;

  function removeDragUI() {
    if (!drag) return;
    if (drag.ghost) drag.ghost.remove();
    drag.line?.remove();
    drag.hint?.remove();
    drag.slot.classList.remove('module-drag-source');
    document.body.classList.remove('module-board-dragging');
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragUp);
    window.removeEventListener('pointercancel', onDragCancel);
    drag = null;
  }

  function beginDrag() {
    const d = drag;
    const rect = d.slot.getBoundingClientRect();
    const ghost = d.slot.cloneNode(true);
    ghost.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    ghost.querySelectorAll('video, audio, iframe').forEach(n => n.remove());
    ghost.classList.remove('slot-pinned');
    ghost.classList.add('module-drag-ghost');
    ghost.style.width = Math.min(Math.max(rect.width, 260), 520) + 'px';
    document.body.appendChild(ghost);
    const line = el('<div class="module-drop-line" style="display:none"></div>');
    const hint = el('<div class="module-drop-hint" style="display:none"></div>');
    document.body.append(line, hint);
    d.ghost = ghost; d.line = line; d.hint = hint; d.moved = true;
    d.slot.classList.add('module-drag-source');
    document.body.classList.add('module-board-dragging');
  }

  function findDropTarget(x, y) {
    let best = null, bestScore = Infinity;
    for (const s of layout.querySelectorAll('.project-module-slot')) {
      if (s === drag.slot) continue;
      const r = s.getBoundingClientRect();
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const score = Math.hypot(dx, dy) * 2 + Math.abs(y - (r.top + r.height / 2)) * 0.03;
      if (score < bestScore) { bestScore = score; best = s; }
    }
    if (!best) return null;
    const r = best.getBoundingClientRect();
    const nx = (x - r.left) / Math.max(1, r.width);
    const ny = (y - r.top) / Math.max(1, r.height);
    let pos = ny < 0.5 ? 'before' : 'after';
    if (ny > -0.2 && ny < 1.2) {
      if (nx < 0.25) pos = 'left';
      else if (nx > 0.75) pos = 'right';
    }
    return { slot: best, pos };
  }

  function onDragMove(e) {
    if (!drag) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
      beginDrag();
    }
    e.preventDefault();
    const ghost = drag.ghost;
    const x = Math.max(6, Math.min(window.innerWidth - ghost.offsetWidth - 8, e.clientX + 14));
    const y = Math.max(6, Math.min(window.innerHeight - 90, e.clientY + 16));
    ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    const hit = findDropTarget(e.clientX, e.clientY);
    drag.target = hit?.slot || null;
    drag.pos = hit?.pos || null;
    if (!hit) {
      drag.line.style.display = 'none'; drag.hint.style.display = 'none';
      return;
    }
    const r = hit.slot.getBoundingClientRect();
    if (hit.pos === 'left' || hit.pos === 'right') {
      drag.line.style.cssText = `display:block;left:${Math.round(hit.pos === 'left' ? r.left - 9 : r.right + 5)}px;top:${Math.round(r.top)}px;width:4px;height:${Math.round(r.height)}px`;
    } else {
      drag.line.style.cssText = `display:block;left:${Math.round(r.left)}px;width:${Math.round(r.width)}px;top:${Math.round(hit.pos === 'before' ? r.top - 9 : r.bottom + 5)}px;height:4px`;
    }
    const where = { before: '上方', after: '下方', left: '左侧并排', right: '右侧并排' }[hit.pos] || hit.pos;
    drag.hint.textContent = `磁吸吸附 → 「${nameOf(hit.slot.dataset.boardKey)}」${where}`;
    drag.hint.style.display = 'block';
  }

  function onDragUp(e) {
    if (!drag) return;
    const d = drag;
    const target = d.target, pos = d.pos, moved = d.moved;
    if (moved) e.preventDefault();
    removeDragUI();
    if (!moved) return;
    if (target && target !== d.slot && target.isConnected) {
      const sourceRow = d.slot.closest('.module-row');
      const targetRow = target.closest('.module-row');
      if (!sourceRow || !targetRow) return;
      if ((pos === 'left' || pos === 'right') &&
          [...targetRow.children].some(s => moduleState(s.dataset.boardKey).pinned)) {
        toast('目标这一行有已固定模块，先取消图钉后才能左右并排。', 'warn', 3400);
        return;
      }
      const sourcePane = sourceRow.parentElement;
      const targetPane = targetRow.parentElement;
      const sourceRowMembers = [...sourceRow.children].map(s => s.dataset.boardKey);
      const targetRowMembers = [...targetRow.children].map(s => s.dataset.boardKey);
      const affectedKeys = new Set([...sourceRowMembers, ...targetRowMembers]);
      const sameRowReorder = sourceRow === targetRow && (pos === 'left' || pos === 'right');
      sourceRow.removeChild(d.slot);
      if (!sourceRow.children.length) sourceRow.remove();
      if (pos === 'left' || pos === 'right') {
        targetRow.insertBefore(d.slot, pos === 'left' ? target : target.nextSibling);
      } else {
        const newRow = el('<div class="module-row"></div>');
        newRow.appendChild(d.slot);
        targetPane.insertBefore(newRow, pos === 'before' ? targetRow : targetRow.nextSibling);
      }
      const ml = moduleLayoutState();
      if (!sameRowReorder) for (const k of affectedKeys) delete ml.widths[k];
      if (targetPane === left && targetRow.children.length > 1 && (pos === 'left' || pos === 'right')) {
        const cur = Number(ml.sideRatio) || (left.getBoundingClientRect().width / Math.max(1, layout.getBoundingClientRect().width));
        const want = targetRow.children.length === 2 ? 0.36 : Math.min(0.58, 0.24 * targetRow.children.length);
        ml.sideRatio = Math.min(0.65, Math.max(cur, want));
      }
      ml.left = [...left.children].map(row => [...row.children].map(s => s.dataset.boardKey));
      ml.main = [...mid.children].map(row => [...row.children].map(s => s.dataset.boardKey));
      applyModuleBoardLayout(layout, left, mid, slots);
      saveProject({ settings: st() });
      const where = { before: '上方', after: '下方', left: '左侧并排', right: '右侧并排' }[pos] || pos;
      toast(`已磁吸对齐：${nameOf(d.key)} → 「${nameOf(target.dataset.boardKey)}」${where}`, 'ok', 3200);
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 100);
    }
  }

  function onDragCancel() { removeDragUI(); }

  function onBoardPointerDown(e) {
    if (e.button !== 0 || drag) return;
    if (e.target.closest('.mod-resize-handle')) { startModuleResize(e); return; }
    const slot = e.target.closest('.project-module-slot');
    if (!slot || !layout.contains(slot)) return;
    const key = slot.dataset.boardKey;
    const grip = e.target.closest('.mod-drag-grip');
    if (!grip) {
      if (e.target.closest('button, a, input, select, textarea, label')) return;
      if (!e.target.closest('.module-head')) return;
      if (moduleState(key).pinned) return;
    }
    if (moduleState(key).pinned) {
      e.preventDefault();
      toast('此模块已固定展开并锁定位置/大小；先点击图钉取消固定。', 'warn', 3200);
      return;
    }
    if (grip) e.preventDefault();
    drag = { slot, key, startX: e.clientX, startY: e.clientY, moved: false, ghost: null, target: null, pos: null };
    window.addEventListener('pointermove', onDragMove, { passive: false });
    window.addEventListener('pointerup', onDragUp);
    window.addEventListener('pointercancel', onDragCancel);
  }

  const snapSide = (r) => {
    const snaps = [0.16, 0.18, 0.20, 0.22, 0.24, 0.27, 0.30, 0.33, 0.40, 0.50];
    return snaps.find(v => Math.abs(r - v) <= 0.012) ?? Math.round(r * 100) / 100;
  };
  const snapWidth = (r) => {
    if (r >= 0.985) return 1;
    const snaps = [0.25, 0.33, 0.40, 0.50, 0.66, 0.75];
    return snaps.find(v => Math.abs(r - v) <= 0.025) ?? Math.round(r * 100) / 100;
  };

  function startModuleResize(e) {
    const slot = e.target.closest('.project-module-slot');
    const key = slot?.dataset.boardKey;
    if (!slot) return;
    e.preventDefault(); e.stopPropagation();
    if (moduleState(key).pinned) {
      toast('此模块已固定展开并锁定位置/大小；先点击图钉取消固定。', 'warn', 3200);
      return;
    }
    const row = slot.closest('.module-row');
    if (!row) return;
    const peers = [...row.children];
    const n = peers.length;
    if (n > 1 && peers.some(p => moduleState(p.dataset.boardKey).pinned)) {
      toast('同一行有已固定模块，会锁定这一行的宽度；先取消它的图钉再调宽。', 'warn', 3600);
      return;
    }
    const pane = row.parentElement;
    const inSide = pane === left && n === 1 && mid.children.length > 0;
    const startX = e.clientX;
    const startW = slot.getBoundingClientRect().width;
    const startSide = left.getBoundingClientRect().width;
    const rowW = row.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(row).columnGap) || 14;
    const free = Math.max(1, rowW - gap * (n - 1));
    const baseWeights = n > 1 ? peers.map(p => p.getBoundingClientRect().width / free) : null;
    if (n > 1) peers.forEach((p, i) => { p.style.flex = `${Math.max(0.001, baseWeights[i]).toFixed(4)} 1 0%`; });
    const layoutW = layout.getBoundingClientRect().width;
    let curW = startW, curSide = startSide;
    slot.classList.add('module-resizing');
    document.body.classList.add('module-board-resizing');
    const move = (ev) => {
      ev.preventDefault();
      if (inSide) {
        curSide = Math.min(Math.max(300, layoutW * 0.58), Math.max(260, startSide + ev.clientX - startX));
        layout.style.setProperty('--side-w', `${curSide}px`);
      } else if (n === 1) {
        curW = Math.min(rowW, Math.max(280, startW + ev.clientX - startX));
        slot.style.flex = `0 0 ${(curW / rowW * 100).toFixed(2)}%`;
      } else {
        curW = Math.min(Math.max(200, free - (n - 1) * 140), Math.max(160, startW + ev.clientX - startX));
        const i = peers.indexOf(slot);
        const otherWeight = Math.max(0.001, 1 - baseWeights[i]);
        const share = Math.min(0.94, Math.max(0.06, curW / free));
        slot.style.flex = `${(otherWeight * share / (1 - share)).toFixed(4)} 1 0%`;
      }
    };
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      slot.classList.remove('module-resizing');
      document.body.classList.remove('module-board-resizing');
      const ml = moduleLayoutState();
      if (inSide) {
        const r = Math.max(0.12, Math.min(0.65, snapSide(curSide / layoutW)));
        ml.sideRatio = r;
      } else if (n > 1) {
        const shares = peers.map(p => p.getBoundingClientRect().width / free);
        const equal = 1 / n;
        if (shares.every(v => Math.abs(v - equal) < 0.035)) {
          for (const p of peers) delete ml.widths[p.dataset.boardKey];
        } else {
          for (let i = 0; i < peers.length; i++) ml.widths[peers[i].dataset.boardKey] = Math.max(0.02, shares[i]);
        }
      } else {
        const r = Math.max(0.25, Math.min(1, snapWidth(rowW ? curW / rowW : 1)));
        if (r >= 0.995) delete ml.widths[key]; else ml.widths[key] = r;
      }
      applyModuleBoardLayout(layout, left, mid, slots);
      saveProject({ settings: st() });
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  layout.addEventListener('pointerdown', onBoardPointerDown);
  document.addEventListener('click', (e) => {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}

// ============================================================ gallery
async function renderGallery() {
  const box = document.getElementById('view-gallery');
  const projects = (await api.projects().catch(() => []))
    .filter(p => p.kind === 'video_project' || (!p.kind && !(p.segments || []).length));
  jobs = await api.jobs().catch(() => []);
  let cfg = {};
  try { cfg = await api.getConfig(); } catch { /* ordering still works for this session */ }
  const ids = projects.map(p => p.id);
  const savedOrder = Array.isArray(cfg.gallery_order) ? cfg.gallery_order : [];
  const nextOrder = [];
  for (const id of savedOrder) if (ids.includes(id) && !nextOrder.includes(id)) nextOrder.push(id);
  for (const id of ids) if (!nextOrder.includes(id)) nextOrder.push(id);
  galleryOrder = nextOrder;
  galleryProjects = projects;
  if (JSON.stringify(savedOrder) !== JSON.stringify(nextOrder)) {
    api.setConfig({ gallery_order: nextOrder }).catch(() => { /* keep in-session order */ });
  }
  box.innerHTML = '';
  box.appendChild(el(`<div class="row" style="margin-bottom:10px"><h2 class="grow">我的项目</h2>
    <button class="btn ghost" id="np-open-projects" title="打开 projects 文件夹（所有项目目录）">📁 打开项目目录</button>
    <button class="btn ghost" id="np-import">📥 导入项目</button>
    <input id="np-importfile" type="file" accept=".zip" style="display:none">
    <button class="btn ok" id="np-create">＋ 创建新项目</button></div>`));

  const openProjectsFolder = async (pid = '') => {
    try {
      if (!workspaceRoot) {
        const st = await api.getStatus();
        workspaceRoot = String(st.workspace || '').replace(/\\/g, '/').replace(/\/+$/, '');
      }
      if (!workspaceRoot) throw new Error('未获取到工作区路径');
      await api.openFolder(`${workspaceRoot}/projects${pid ? '/' + pid : ''}`, !pid);
    } catch (e) {
      toast(`打开项目目录失败: ${e.message}`, 'err', 6000);
    }
  };
  box.querySelector('#np-open-projects').onclick = () => openProjectsFolder();

  // 📥 导入项目（恢复导出包里的全部参数与素材）
  const importBtn = box.querySelector('#np-import');
  const importInput = box.querySelector('#np-importfile');
  importBtn.onclick = () => importInput.click();
  importInput.onchange = async () => {
    const f = importInput.files[0];
    importInput.value = '';
    if (!f) return;
    importBtn.disabled = true;
      importBtn.textContent = '导入中…';
      try {
        const p = await api.importProject(f);
      const importedCount = p.imported_files ?? p.imported_assets ?? 0;
      toast(`项目「${p.name}」导入完成：参数、提示词与全部项目文件已恢复（${importedCount} 个文件）` +
        (p.imported_dropped_clips ? `；${p.imported_dropped_clips} 条生成片段记录因不含视频文件已跳过` : ''), 'ok', 9000);
      await renderGallery();
      enterProject(p.id);
    } catch (e) { toast(`导入失败: ${e.message}`, 'err', 8000); }
    importBtn.disabled = false;
    importBtn.textContent = '📥 导入项目';
  };
  box.querySelector('#np-create').onclick = () => {
    const form = el(`<div class="pnew-dialog col">
      <h3>创建新项目</h3>
      <label for="pnew-name">项目名称</label>
      <input id="pnew-name" type="text" maxlength="60" placeholder="例如：测试项目 或 TelaProject" autocomplete="off" spellcheck="false">
      <div class="muted">项目卡片会显示你填写的名称；项目文件夹名自动生成为「创建日期_英文或拼音」，例如 <code>2026-12-26_telaproject</code>、<code>2026-12-26_ceshixiangmu</code>。同名项目自动加 <code>_2</code>。</div>
      <div class="pnew-rule">项目名称不能包含 Windows 文件夹非法字符：<code>\\ / : * ? " &lt; &gt; |</code>；不能以句点结尾，也不能只输入符号。</div>
      <div class="pnew-error" id="pnew-error" role="alert"></div>
      <div class="row pnew-btns"><button class="btn ghost" id="pnew-cancel" type="button">取消</button><button class="btn ok" id="pnew-ok" type="button">确定</button></div>
    </div>`);
    openModal(form);
    const nameInput = form.querySelector('#pnew-name');
    const errorEl = form.querySelector('#pnew-error');
    const okBtn = form.querySelector('#pnew-ok');
    const cancelBtn = form.querySelector('#pnew-cancel');
    const problem = (raw) => {
      const name = raw.trim();
      if (!name) return '请输入项目名称';
      if (name.length > 60) return '项目名称最多 60 个字符';
      if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) return '项目名称不能包含：\\ / : * ? " < > |';
      if (name.endsWith('.')) return '项目名称不能以句点结尾';
      if (!/[A-Za-z0-9\u3400-\u9fff]/.test(name)) return '项目名称至少要包含中文、英文字母或数字';
      return '';
    };
    let busy = false;
    const submit = async () => {
      if (busy) return;
      const name = nameInput.value.trim();
      const err = problem(nameInput.value);
      errorEl.textContent = err;
      if (err) { nameInput.focus(); return; }
      busy = true; okBtn.disabled = true; okBtn.textContent = '创建中…';
      try {
        const p = await api.createProject({ name, kind: 'video_project', clips: [], settings: {
          checkpoint_path: '', accel_lora: null, other_loras: [],
          scheduler: '12/3', sampler: 'er_sde', steps: 10, cfg: 1,
          custom_knots_enabled: true,
          custom_knots: SIGMA_PRESETS.find(p => p.id === 'sigma_10')?.csv || '',
          ratio: '9:16', mp: 0.8, size: '480x832', frames: 73,
          refs: { image: [], video: [], audio: [] }, prompt: '', seed: -1,
        } });
        closeModal();
        await enterProject(p.id);
        toast(`项目「${p.name}」已创建`, 'ok', 3500);
      } catch (e) {
        errorEl.textContent = e.message || String(e);
        busy = false; okBtn.disabled = false; okBtn.textContent = '确定';
        nameInput.focus();
      }
    };
    okBtn.onclick = submit;
    cancelBtn.onclick = () => closeModal();
    nameInput.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } };
    nameInput.oninput = () => {
      if (errorEl.textContent) errorEl.textContent = nameInput.value.trim() ? problem(nameInput.value) : '';
    };
    requestAnimationFrame(() => nameInput.focus());
  };

  // --- gallery filters + manual sort ---
  const monthsOf = (key) => [...new Set(projects.map(p => _galleryMonth(p[key])).filter(Boolean))].sort().reverse();
  const createdMonths = monthsOf('created_at');
  const updatedMonths = monthsOf('updated_at');
  if (galleryView.created && !createdMonths.includes(galleryView.created)) galleryView.created = '';
  if (galleryView.updated && !updatedMonths.includes(galleryView.updated)) galleryView.updated = '';
  const monthOptions = (months, selected) => '<option value="">全部</option>' + months.map(m =>
    `<option value="${m}" ${m === selected ? 'selected' : ''}>${m.replace('-', '年')}月</option>`).join('');
  const sortOptions = [['manual', '序号（拖动顺序）'], ['name', '项目名称 A→Z'], ['created', '创建时间 新→旧'], ['updated', '修改时间 新→旧']];
  const filters = el(`<div class="gallery-filters card">
    <div class="gfld gfld-search"><label for="pg-q">项目名称搜索</label><input id="pg-q" type="search" placeholder="输入关键词筛选项目名称…" value="${escHtml(galleryView.q)}"></div>
    <div class="gfld"><label for="pg-created">创建年月</label><select id="pg-created">${monthOptions(createdMonths, galleryView.created)}</select></div>
    <div class="gfld"><label for="pg-updated">更新年月</label><select id="pg-updated">${monthOptions(updatedMonths, galleryView.updated)}</select></div>
    <div class="gfld"><label for="pg-sort">排序方式</label><select id="pg-sort">${sortOptions.map(([v, label]) => `<option value="${v}" ${galleryView.sort === v ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
    <button class="btn small ghost" id="pg-clear" type="button" title="清除关键词、创建年月和更新年月筛选">清除筛选</button>
    <span class="muted gallery-count" id="pg-count"></span>
  </div>`);
  box.appendChild(filters);
  const grid = el('<div class="gallery"></div>');
  box.appendChild(grid);
  const qIn = filters.querySelector('#pg-q');
  const createdSel = filters.querySelector('#pg-created');
  const updatedSel = filters.querySelector('#pg-updated');
  const sortSel = filters.querySelector('#pg-sort');
  const clearBtn = filters.querySelector('#pg-clear');
  const countEl = filters.querySelector('#pg-count');

  function filteredSortedProjects() {
    let arr = galleryProjects.slice();
    const q = galleryView.q.trim().toLowerCase();
    if (q) arr = arr.filter(p => String(p.name || '').toLowerCase().includes(q));
    if (galleryView.created) arr = arr.filter(p => _galleryMonth(p.created_at) === galleryView.created);
    if (galleryView.updated) arr = arr.filter(p => _galleryMonth(p.updated_at) === galleryView.updated);
    const seq = new Map(galleryOrder.map((id, i) => [id, i]));
    const tie = (a, b) => (seq.get(a.id) ?? 1e9) - (seq.get(b.id) ?? 1e9);
    const st = galleryView.sort;
    if (st === 'name') arr.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' }) || tie(a, b));
    else if (st === 'created') arr.sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0) || tie(a, b));
    else if (st === 'updated') arr.sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0) || tie(a, b));
    else arr.sort(tie);
    return arr;
  }

  function clearGalleryFilters() {
    galleryView.q = ''; galleryView.created = ''; galleryView.updated = '';
    qIn.value = ''; createdSel.value = ''; updatedSel.value = '';
    paintGallery();
  }

  function paintGallery() {
    const visible = filteredSortedProjects();
    countEl.textContent = `显示 ${visible.length} / ${galleryProjects.length} 个项目`;
    grid.innerHTML = '';
    if (!galleryProjects.length) {
      grid.appendChild(el('<div class="card muted">还没有项目 — 上方输入名称创建第一个项目</div>'));
      return;
    }
    if (!visible.length) {
      const empty = el('<div class="card muted gallery-empty">没有符合当前筛选条件的项目。<button class="btn small ghost" type="button">清除筛选</button></div>');
      empty.querySelector('button').onclick = clearGalleryFilters;
      grid.appendChild(empty);
      return;
    }
    for (const p of visible) {
      const pj = jobs.filter(j => j.params?.project_id === p.id && j.type === 'render' && j.status === 'done');
      const preview = (p.clips?.length ? p.clips[0].output_path : pj[pj.length - 1]?.output_path) || '';
      const url = preview ? `${mediaUrl(preview)}` : '';
      const seq = galleryOrder.indexOf(p.id) + 1;
      const card = el(`<div class="card col pcard" data-pid="${escHtml(p.id)}" style="overflow:hidden;padding:0">
        <div class="pv" style="position:relative;background:#000;height:150px;cursor:pointer">
          ${url ? `<video src="${url}#t=0.5" preload="metadata" muted style="width:100%;height:150px;object-fit:cover;display:block"></video>`
                : `<div style="height:150px;display:flex;align-items:center;justify-content:center;font-size: calc(40px * var(--ui-scale, 1))">🎬</div>`}
          <div class="pghead"><span class="pgrab pgrip" title="按住拖动调整项目序号" aria-label="拖动排序">⠿</span><span class="pgrab pnum" title="当前序号（拖动排序会同步更新）">${seq}</span></div>
          <button class="btn small ok enter" style="position:absolute;top:8px;right:8px">进入项目 →</button>
        </div>
        <div class="col" style="padding:10px;gap:4px">
          <b class="pcard-name">${escHtml(p.name)}</b>
          <span class="muted">${pj.length} 个生成视频 · ${(p.clips || []).length} 已入列</span>
          <div class="row" style="align-items:flex-end;gap:8px">
            <div class="pdates grow"><span title="创建时间">创建：${_galleryDateTime(p.created_at)}</span><span title="最近更新时间">更新：${_galleryDateTime(p.updated_at)}</span></div>
            <button class="btn small ghost popen" type="button" title="打开该项目文件夹" aria-label="打开项目文件夹">📁</button>
          </div>
          <div class="row pcard-actions" style="gap:6px">
            <button class="btn small ghost ren">改名</button>
            <button class="btn small ghost pexp" title="打包导出：全部参数设置+提示词+上传素材">⬇ 导出</button>
            <button class="btn small ghost danger pdel">删除项目</button>
          </div>
        </div>
      </div>`);
      card.querySelector('.enter').onclick = (e) => { e.stopPropagation(); enterProject(p.id); };
      card.querySelector('.pv').onclick = () => enterProject(p.id);
      card.querySelector('.ren').onclick = async (e) => {
        e.stopPropagation();
        const n = prompt('新名称:', p.name);
        if (n && n.trim()) { await api.saveProject(p.id, { name: n.trim() }); renderGallery(); }
      };
      card.querySelector('.popen').onclick = (e) => {
        e.stopPropagation();
        openProjectsFolder(p.id);
      };
      card.querySelector('.pexp').onclick = (e) => {
        e.stopPropagation();
        // 浏览器直接下载（后端以「导出日期_项目名.zip」命名并流式返回）
        const a = document.createElement('a');
        a.href = `/api/projects/${p.id}/export`;
        a.download = '';
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast(`正在打包导出「${p.name}」…（含项目全部文件：anchors / inbox / merged / refs / upscaled / videos）`, 'ok', 8000);
      };
      card.querySelector('.pdel').onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`删除项目「${p.name}」？（已生成的视频文件保留）`)) return;
        await api.deleteProject(p.id);
        renderGallery();
      };
      grid.appendChild(card);
    }
  }

  qIn.oninput = () => { galleryView.q = qIn.value; paintGallery(); };
  createdSel.onchange = () => { galleryView.created = createdSel.value; paintGallery(); };
  updatedSel.onchange = () => { galleryView.updated = updatedSel.value; paintGallery(); };
  sortSel.onchange = () => { galleryView.sort = sortSel.value; _gallerySaveSort(); paintGallery(); };
  clearBtn.onclick = clearGalleryFilters;
  paintGallery();

  // Drag the number/grip of a project card to reorder all projects. The
  // visible subset may be filtered, but the inserted position is relative to
  // its target in the full manual sequence. Dropping switches to manual order.
  let gdrag = null;
  const cleanupGalleryDrag = () => {
    if (!gdrag) return;
    gdrag.ghost?.remove();
    gdrag.card.classList.remove('pcard-dragging');
    grid.querySelectorAll('.gallery-drop-before,.gallery-drop-after').forEach(c => c.classList.remove('gallery-drop-before', 'gallery-drop-after'));
    document.body.classList.remove('gallery-card-dragging');
    window.removeEventListener('pointermove', onGalleryDragMove);
    window.removeEventListener('pointerup', onGalleryDragUp);
    window.removeEventListener('pointercancel', onGalleryDragCancel);
    gdrag = null;
  };
  function onGalleryDragMove(e) {
    if (!gdrag) return;
    if (!gdrag.moved && Math.hypot(e.clientX - gdrag.startX, e.clientY - gdrag.startY) < 5) return;
    if (!gdrag.moved) {
      gdrag.moved = true;
      gdrag.card.classList.add('pcard-dragging');
      document.body.classList.add('gallery-card-dragging');
      gdrag.ghost = el(`<div class="pcard-ghost"><span class="pgrip">⠿</span><span class="pnum">${gdrag.seq}</span><b>${escHtml(gdrag.name)}</b></div>`);
      document.body.appendChild(gdrag.ghost);
    }
    e.preventDefault();
    gdrag.ghost.style.transform = `translate3d(${e.clientX + 14}px, ${e.clientY + 16}px, 0)`;
    let best = null, bestDist = Infinity;
    for (const c of grid.querySelectorAll('.pcard')) {
      if (c === gdrag.card) continue;
      const r = c.getBoundingClientRect();
      const d = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
      if (d < bestDist) { bestDist = d; best = c; }
    }
    if (gdrag.target !== best) {
      gdrag.target?.classList.remove('gallery-drop-before', 'gallery-drop-after');
      gdrag.target = best;
    }
    if (best) {
      const r = best.getBoundingClientRect();
      const pos = e.clientX < r.left + r.width / 2 ? 'before' : 'after';
      if (gdrag.pos !== pos) {
        best.classList.remove('gallery-drop-before', 'gallery-drop-after');
        best.classList.add(pos === 'before' ? 'gallery-drop-before' : 'gallery-drop-after');
        gdrag.pos = pos;
      }
    }
  }
  function onGalleryDragCancel() { cleanupGalleryDrag(); }
  function onGalleryDragUp(e) {
    if (!gdrag || !gdrag.moved) { cleanupGalleryDrag(); return; }
    const d = gdrag;
    const targetId = d.target?.dataset.pid;
    cleanupGalleryDrag();
    if (!targetId || targetId === d.id) return;
    const arr = galleryOrder.filter(id => id !== d.id);
    let ti = arr.indexOf(targetId);
    if (ti < 0) ti = arr.length;
    arr.splice(ti + (d.pos === 'after' ? 1 : 0), 0, d.id);
    galleryOrder = arr;
    if (galleryView.sort !== 'manual') { galleryView.sort = 'manual'; _gallerySaveSort(); sortSel.value = 'manual'; }
    paintGallery();
    const moved = galleryProjects.find(p => p.id === d.id);
    const target = galleryProjects.find(p => p.id === targetId);
    api.setConfig({ gallery_order: galleryOrder }).then(() => {
      toast(`已调整「${moved?.name || d.id}」到第 ${arr.indexOf(d.id) + 1} 位${target ? `（${d.pos === 'after' ? '放到' : '放到'}「${target.name}」${d.pos === 'after' ? '后面' : '前面'}）` : ''}`, 'ok', 3200);
    }).catch(err => toast(`排序已生效，但保存顺序失败: ${err.message}`, 'warn', 6000));
  }
  grid.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, a, input, select, textarea, video')) return;
    const handle = e.target.closest('.pgrab');
    const card = handle?.closest('.pcard');
    if (!card || !grid.contains(card)) return;
    e.preventDefault();
    const p = galleryProjects.find(x => x.id === card.dataset.pid);
    gdrag = { card, id: card.dataset.pid, name: p?.name || '', seq: galleryOrder.indexOf(card.dataset.pid) + 1,
      startX: e.clientX, startY: e.clientY, moved: false, ghost: null, target: null, pos: null };
    window.addEventListener('pointermove', onGalleryDragMove, { passive: false });
    window.addEventListener('pointerup', onGalleryDragUp);
    window.addEventListener('pointercancel', onGalleryDragCancel);
  });
}

async function enterProject(id) {
  if (view === 'project' && pid && pid !== id) {
    await flushSave();
    if (_saveState === 'error' && !confirm('当前项目还有未保存成功的改动，仍要切换项目吗？')) return;
  }
  pid = id;
  proj = await api.getProject(id);
  if (!proj.settings.refs) proj.settings.refs = { image: [], video: [], audio: [] };
  view = 'project';
  _clipsSig = '';   // 切换项目后强制重建片段列表
  _mergedSig = '';
  _mergedTop = '';
  mergedSelected = '';
  mergedItems = [];
  _pendingPatch = null;
  _saveState = 'saved';
  _lastSavedAt = Number(proj.updated_at || 0) * 1000 || Date.now();
  _lastSaveError = '';
  document.getElementById('view-gallery').style.display = 'none';
  const v = document.getElementById('view-project');
  v.style.display = 'block';
  models = await api.getModels().catch(() => null);
  outdirVal = proj.settings.merge_outdir || (workspaceRoot ? `${workspaceRoot}/projects/${pid}/merged` : '');
  renderProject(v);
  // 稳定模式不因打开页面就白占 17-19GB：只在用户开启性能优先后才预热热引擎。
  api.getStatus().then((st) => {
    const perfMode = st.recycle_engine_after_render === false;
    if (perfMode && !st.running) {
      toast('引擎预热中（首次约 3~5 分钟）——可先填写提示词，不必干等', '', 8000);
      api.engineStart().then(() => pollEngine()).catch(() => { /* queue will retry */ });
    } else { pollEngine(); }
  }).catch(() => { /* */ });
}

async function backToGallery() {
  if (_pendingPatch || _saveState === 'dirty') {
    await flushSave();
    if (_saveState === 'error' && !confirm('保存失败：仍有未保存的改动，确定离开并放弃吗？')) return;
  }
  view = 'gallery'; pid = null; proj = null;
  _pendingPatch = null;
  document.getElementById('view-project').style.display = 'none';
  const g = document.getElementById('view-gallery');
  g.style.display = 'block';
  renderGallery();
}

// ============================================================ project page
// ⚙️ 引擎与输出设置：放在左下角设置弹窗的“模型来源”下方。
// 每项显示当前生效值；应用后重启引擎并回读确认
async function engineSettingsPanel(cfg = null, modelData = null) {
  cfg ||= await (await fetch('/api/config')).json();
  modelData ||= await (await fetch('/api/models')).json();
  const d = cfg.defaults ||= {};
  const rb = cfg.ram_budget || '20G';
  const modal = el(`<section class="ui-pref-extra-section ui-pref-engine">
    <div class="ui-pref-section ui-pref-major">引擎设置</div>
    <div class="ui-pref-box">
      <div class="ui-pref-hint" style="padding:12px 0 0">引擎与输出设置：serve 级参数，修改后需要重启引擎才会生效；每项下方“生效”为当前运行值。</div>
      <div class="ui-pref-engine-grid grid3" style="gap:10px"></div>
      <div class="ui-pref-engine-apply"></div>
    </div>
  </section>`);
  const grid = el(`<div class="ui-pref-engine-grid grid3" style="gap:10px"></div>`);
  modal.querySelector('.ui-pref-engine-grid').replaceWith(grid);
  // tip：标题悬停说明的键（见 tooltip.js 的 TIPS），可省略
  const tipAttr = (tip) => tip ? ` data-tip="${tip}"` : '';
  const mkSel = (label, id, cur, opts, curLabel, tip) => {
    const wrap = el(`<div><label${tipAttr(tip)}>${label}</label><select id="${id}" style="width:100%"></select>
      <div class="muted" style="font-size: calc(11px * var(--ui-scale, 1));margin-top:2px">生效: ${curLabel}</div></div>`);
    const s = wrap.querySelector('select');
    for (const o of opts) {
      const val = o[0], lab = o[1] || o[0];
      s.appendChild(el(`<option value="${val}" ${(cur || '') === val ? 'selected' : ''}>${lab}</option>`));
    }
    grid.appendChild(wrap);
    return s;
  };
  const mkInput = (label, id, cur, curLabel, tip) => {
    const wrap = el(`<div><label${tipAttr(tip)}>${label}</label><input id="${id}" style="width:100%" value="${cur || ''}"></div>`);
    grid.appendChild(wrap);
    return wrap.querySelector('input');
  };
  // 文本编码器
  const encCur = (d.text_encoder || '').split('/').pop();
  const encSel = mkSel('文本编码器', 'es-text-enc', encCur,
    [['', '默认搜索']], encCur || '默认搜索');
  const encs = [...((modelData.bundled || {}).text_encoders || []), ...(modelData.h3_text_encoders || [])];
  const seen = new Set();
  for (const t of encs) {
    const n = t.name || t.rel || '';
    if (!n || seen.has(n)) continue;
    seen.add(n);
    encSel.appendChild(el(`<option value="${n}" ${encCur === n ? 'selected' : ''}>${n.includes('/') ? n.split('/').pop() : n}</option>`));
  }
  // 底模量化 / 编码器量化
  const QUANT_OPTS = [['auto', 'auto'], ['int8', 'int8'], ['int4', 'int4'], ['w4a8', 'w4a8'], ['w4a16', 'w4a16'], ['nvfp4', 'nvfp4'], ['nvfp4a8', 'nvfp4a8'], ['bf16', 'bf16']];
  mkSel('底模量化', 'es-dit-q', d.dit_quant || 'auto', QUANT_OPTS, d.dit_quant || 'auto');
  mkSel('编码器量化', 'es-text-q', d.text_quant || 'nvfp4', QUANT_OPTS, d.text_quant || 'nvfp4');
  // Spark 加速 + topk
  mkSel('Spark 加速', 'es-spark', d.spark === 'off' ? 'off' : 'on',
    [['on', 'on'], ['off', 'off']], d.spark || 'on', 'spark');
  mkInput('spark-topk（如 0.2）', 'es-topk', d.spark_topk || '', null, 'spark_topk');
  // 步缓存
  mkSel('步缓存 step-cache', 'es-sc', d.step_cache || '',
    [['', '默认 off'], ['reuse', 'reuse'], ['tea', 'tea'], ['taylor', 'taylor'], ['reuse+tea', 'reuse+tea'], ['reuse+taylor', 'reuse+taylor'], ['liteca', 'liteca']], d.step_cache || '默认 off', 'step_cache');
  // Spectral
  mkSel('Spectral Tracing', 'es-spectral', d.spectral || '',
    [['', '默认'], ['off', 'off'], ['on', 'on'], ['speed', 'speed']], d.spectral || '默认', 'spectral');
  // ref-tokens / ref-cache
  mkSel('ref-tokens', 'es-rt', d.ref_tokens || '',
    [['', '默认'], ['full', 'full'], ['codec', 'codec'], ['pcrg', 'pcrg']], d.ref_tokens || '默认', 'ref_tokens');
  mkSel('ref-cache', 'es-rc', d.ref_cache || '',
    [['', '默认'], ['auto', 'auto'], ['dna', 'dna']], d.ref_cache || '默认', 'ref_cache');
  // CRF / 像素格式 / 内存预算
  mkInput('CRF（输出质量，默认 16）', 'es-crf', d.crf || '');
  mkSel('像素格式', 'es-pix', d.pix_fmt || 'yuv420p',
    [['yuv420p', '默认 yuv420p'], ['yuv444p', 'yuv444p']], '默认 yuv420p');
  mkInput('主机内存预算 (G)', 'es-ram', rb || '20G', '20G');
  // 应用
  const apply = el(`<button class="btn warn" style="margin:14px 0 16px;width:100%">⚙️ 应用引擎设置并重启引擎</button>`);
  apply.onclick = async () => {
    apply.disabled = true;
    apply.textContent = '保存并重启引擎中…';
    const patch = { defaults: {
      text_encoder: document.getElementById('es-text-enc').value || undefined,
      dit_quant: document.getElementById('es-dit-q').value || undefined,
      text_quant: document.getElementById('es-text-q').value || undefined,
      spark: document.getElementById('es-spark').value || undefined,
      spark_topk: document.getElementById('es-topk').value.trim() || undefined,
      step_cache: document.getElementById('es-sc').value || undefined,
      spectral: document.getElementById('es-spectral').value || undefined,
      ref_tokens: document.getElementById('es-rt').value || undefined,
      ref_cache: document.getElementById('es-rc').value || undefined,
      crf: document.getElementById('es-crf').value.trim() || undefined,
      pix_fmt: document.getElementById('es-pix').value || undefined,
    }, ram_budget: document.getElementById('es-ram').value.trim() || undefined };
    await api.setConfig(patch);
    await api.engineRestart({});
    toast('引擎设置已应用并重启', 'ok', 5000);
    setTimeout(() => location.reload(), 1500);
  };
  modal.querySelector('.ui-pref-engine-apply').appendChild(apply);
  return modal;
}

function buildModelSourceSection(cfg, modelData) {
  const b = modelData?.bundled || {};
  const bundledReady = !!b.exists;
  const catCount = Object.keys(modelData?.categories || {}).length;
  const extraStatus = modelData?.exists
    ? `✓ 已连上 · ${catCount} 类额外模型可在下拉中选择（标📦的来自内置库）`
    : '未连接（可选 — 没有它平台也能完整运行）';
  const sec = el(`<section class="ui-pref-extra-section ui-pref-modelsource">
    <div class="ui-pref-section ui-pref-major">模型来源</div>
    <div class="ui-pref-box">
      <div class="ui-pref-source-grid">
        <div class="ui-pref-k">📦 内置模型库</div>
        <div><b>models/</b>（本平台文件夹内）— 引擎首选，内置，解压即用${bundledReady ? ` · ✓ 就绪（主模型×${(b.diffusion_models || []).length} · LoRA×${(b.loras || []).length}）` : ' · ✗ 缺失'}</div>
        <div class="ui-pref-k">查找顺序</div><div>内置 models/ → 下方 ComfyUI 目录（可选回退）→ HF 缓存</div>
      </div>
      <div class="ui-pref-sep"></div>
      <div class="ui-pref-block">
        <label class="ui-pref-label" for="ui-pref-models-dir">ComfyUI 模型目录 <span class="ui-pref-label-sub">可选回退：零拷贝复用你已有的其他模型，不影响内置库</span></label>
        <div class="ui-pref-model-row">
          <input id="ui-pref-models-dir" type="text" value="${escHtml(cfg.comfyui_models_dir || '')}" placeholder="留空 = 只用内置模型库">
          <button class="btn small" id="ui-pref-models-save" type="button">保存</button>
        </div>
        <div class="ui-pref-hint" id="ui-pref-models-status">${escHtml(extraStatus)}</div>
      </div>
      <div class="ui-pref-sep"></div>
      <div class="ui-pref-hint ui-pref-runtime-line">引擎: engine\\bin\\tela.exe（官方预编译包） · ffmpeg: tools\\ffmpeg · 运行时: runtime（嵌入式 Python，免安装）</div>
    </div>
  </section>`);
  const inp = sec.querySelector('#ui-pref-models-dir');
  const saveBtn = sec.querySelector('#ui-pref-models-save');
  const statusEl = sec.querySelector('#ui-pref-models-status');
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    const oldText = saveBtn.textContent;
    saveBtn.textContent = '保存中…';
    try {
      await api.setConfig({ comfyui_models_dir: inp.value.trim() });
      const fresh = await api.getModels();
      models = fresh;
      const n = Object.keys(fresh.categories || {}).length;
      const ok = !!fresh.exists;
      statusEl.textContent = ok
        ? `✓ 已保存并重新扫描 · ${n} 类额外模型可在下拉中选择（标📦的来自内置库）`
        : '✓ 已保存 · 未连接（可选 — 没有它平台也能完整运行）';
      statusEl.style.color = ok ? 'var(--ok)' : 'var(--warn)';
      toast('模型来源已保存并重新扫描；刷新项目页面后模型下拉同步', 'ok', 5000);
    } catch (e) {
      toast(`保存模型来源失败: ${e.message}`, 'err', 5500);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = oldText;
    }
  };
  return sec;
}

async function renderProjectPrefsExtra(host) {
  host.innerHTML = '<div class="ui-pref-hint">正在读取模型来源与引擎设置…</div>';
  let cfg, modelData;
  try {
    [cfg, modelData] = await Promise.all([api.getConfig(), api.getModels()]);
  } catch (e) {
    host.innerHTML = `<div class="ui-pref-error">读取设置失败：${escHtml(e.message)}</div>`;
    return;
  }
  if (!host.isConnected) return;
  host.innerHTML = '';
  host.appendChild(buildModelSourceSection(cfg, modelData));
  try {
    const eng = await engineSettingsPanel(cfg, modelData);
    if (host.isConnected) host.appendChild(eng);
  } catch (e) {
    host.appendChild(el(`<div class="ui-pref-error">读取引擎设置失败：${escHtml(e.message)}</div>`));
  }
}

async function renderProject(box) {
  box.innerHTML = '';
  const s = st();
  const shell = el('<div class="project-shell"></div>');
  box.appendChild(shell);

  const head = el(`<header class="project-topbar">
    <button class="btn small ghost p-back" id="p-back">← 项目列表</button>
    <div class="project-title">
<div class="project-kicker">CCC STUDIO · 视频项目</div>
      <h2>${proj.name}</h2>
    </div>
    <div class="save-cluster">
      <button class="btn small ghost" id="p-reset-layout" title="一键恢复默认：模型设置为左栏，视频生成组、剪辑台、合并成片依次在右栏；清除自定义宽度并解除固定锁定">↺ 一键还原布局</button>
      <span class="save-state saved" data-save-state><span class="save-label">已保存</span></span>
      <button class="btn save-btn" id="p-save">💾 保存当前设置</button>
    </div>
  </header>`);
  head.querySelector('#p-back').onclick = backToGallery;
    head.querySelector('#p-save').onclick = () => saveNow();
    head.querySelector('#p-reset-layout').onclick = async () => {
      const s = st();
      s.module_layout = null;
      for (const k of _MODULE_KEYS) moduleState(k).pinned = false;
      saveProject({ settings: s });
      await flushSave();
      await renderProject(box);
      toast('已一键还原默认布局：模块回到默认位置，自定义宽度已清除，固定锁定已解除', 'ok', 3600);
    };
  shell.appendChild(head);
  setSaveUI('saved');

  const layout = el('<div class="project-layout"></div>');

  // ---------------- left: model module
  const mcard = el(`<div class="card col module-shell" data-module="model">
    <div class="module-head row"><button class="mod-fold" type="button">▾</button>
      <h3 class="grow">模型与采样设置</h3><button class="mod-pin" type="button">📍</button></div></div>`);
  const ckSel = el('<select id="pj-ckpt" title="默认使用列表第一个模型；选择其他模型后会记住到当前项目"></select>');
  const accelSel = el('<select id="pj-accel"><option value="">不使用加速 LoRA</option></select>');
  const otherSel = el('<select id="pj-other" multiple></select>');
  let otherChoices = [];
  if (models) {
    const b = models.bundled || {};
    const ckChoices = [];
    (b.diffusion_models || []).forEach(f => {
      let label = `📦 ${f.name}`;
      if (/Cobijada.*_tela\.safetensors$/i.test(f.name)) label += '（Tela 兼容）';
      else if (/^Cobijada.*\.safetensors$/i.test(f.name)) label += '（原始，Tela 0.5.26 不兼容）';
      ckChoices.push({ path: f.path, name: f.name, label });
    });
    (models.h3_diffusion || []).filter(f => !(b.diffusion_models || []).some(x => x.name === f.name))
      .forEach(f => ckChoices.push({ path: f.path, name: f.name, label: f.rel }));
    const normCk = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
    const savedCk = normCk(s.checkpoint_path);
    let chosenCk = ckChoices.find(f => normCk(f.path) === savedCk || savedCk.endsWith('/' + normCk(f.name)) || savedCk === normCk(f.name));
    if (!chosenCk && ckChoices.length) chosenCk = ckChoices[0];
    if (chosenCk) {
      if (s.checkpoint_path !== chosenCk.path) {
        const oldCk = s.checkpoint_path;
        s.checkpoint_path = chosenCk.path;
        saveProject({ settings: s });
        if (oldCk && normCk(oldCk) !== normCk(chosenCk.path)) {
          toast(`原主模型文件不可用，已自动改用列表第一项：${chosenCk.name}`, 'warn', 7000);
        }
      }
      for (const ch of ckChoices) ckSel.appendChild(el(`<option value="${ch.path}" ${ch === chosenCk ? 'selected' : ''}>${ch.label}</option>`));
    } else {
      ckSel.appendChild(el('<option value="">未发现可用主模型</option>'));
    }
    const isAccelFolder = (f) => {
      const relDir = String(f.rel || f.name || '').replace(/\\/g, '/').split('/').slice(0, -1);
      return relDir.some(p => /^(accel|加速)$/i.test(p));
    };
    const isAccelName = (f) => /accel|turbo|dmad|lightx2v|hyperflow|taomate|pika|pdmd/i.test(f.name || '');
    const isAccel = (f) => isAccelFolder(f) || isAccelName(f);
    const accelLocal = (b.loras || []).filter(f => isAccel(f));
    const accelPaths = new Set(accelLocal.map(f => String(f.path).toLowerCase()));
    const accelNames = new Set(accelLocal.map(f => String(f.name).toLowerCase()));
    accelLocal.forEach(f =>
      accelSel.appendChild(el(`<option value="${f.path}" ${s.accel_lora?.path === f.path ? 'selected' : ''}>📦 ${f.name}</option>`)));
    const accelExternalPool = [...(models.h3_loras || []), ...(models.all_loras || []).filter(isAccelFolder)];
    const accelExternal = [...new Map(accelExternalPool.map(f => [String(f.path).toLowerCase(), f])).values()]
      .filter(f => isAccel(f) && !accelPaths.has(String(f.path).toLowerCase()) && !accelNames.has(String(f.name).toLowerCase()));
    accelExternal.forEach(f => {
      accelNames.add(String(f.name).toLowerCase());
      accelSel.appendChild(el(`<option value="${f.path}" ${s.accel_lora?.path === f.path ? 'selected' : ''}>${f.rel}</option>`));
    });
    const otherLocal = (b.loras || []).filter(f => !isAccel(f)).map(f => ({ ...f, label: `📦 ${f.name}`, local: true }));
    const seenOther = new Set(otherLocal.map(f => String(f.path).toLowerCase()));
    const otherExternal = (models.all_loras || []).filter(f => !isAccel(f) && !seenOther.has(String(f.path).toLowerCase()) && !accelNames.has(String(f.name).toLowerCase()))
      .map(f => ({ ...f, label: `${f.ascii === false ? '⚠ ' : ''}${f.rel}`, local: false }));
    otherChoices = [...otherLocal, ...otherExternal];
  }
  const ckCombo = makeSearchSelect(ckSel, { name: '主模型', searchPlaceholder: '搜索主模型…' });
  mcard.appendChild(el('<label>主模型</label>')); mcard.appendChild(ckCombo.el);

  mcard.appendChild(el('<label style="margin-top:8px">加速 LoRA（单选）+ 强度</label>'));
  accelSel.onchange = () => {
    if (!accelSel.value) { s.accel_lora = null; saveProject({ settings: s }); return; }
    const keep = parseFloat(document.getElementById('pj-accelstr')?.value) || 1.0;
    s.accel_lora = { path: accelSel.value, strength: keep, mode: 'branch' };
    saveProject({ settings: s });
  };
  const accelRow = el('<div class="row"><div class="grow"></div><input type="number" id="pj-accelstr" step="0.05" min="0" max="3" title="强度 0~3" style="width:70px"></div>');
  const accelCombo = makeSearchSelect(accelSel, { name: '加速 LoRA', searchPlaceholder: '搜索加速 LoRA…' });
  accelCombo.el.classList.add('grow');
  accelRow.querySelector('.grow').replaceWith(accelCombo.el);
  mcard.appendChild(accelRow);
  const accelStr = accelRow.querySelector('#pj-accelstr');
  accelStr.value = s.accel_lora?.strength ?? 1.0;
  accelStr.onchange = () => {
    if (s.accel_lora) s.accel_lora.strength = Math.max(0, parseFloat(accelStr.value) || 1.0);
    saveProject({ settings: s });
  };

  mcard.appendChild(el('<label style="margin-top:10px">其它 LoRA（选择后点添加，可逐条调强度）</label>'));
  const otherSearch = el('<input type="search" id="pj-other-search" placeholder="搜索其它 LoRA（名称 / 文件夹）…" autocomplete="off" spellcheck="false" aria-label="搜索其它 LoRA">');
  mcard.appendChild(otherSearch);
  const otherRow = el('<div class="row lora-add-row"><div class="grow"></div><button class="btn small ghost" id="pj-otheradd">＋ 添加</button></div>');
  const otherPick = el('<div class="grow" style="min-width:0"></div>');
  otherPick.appendChild(otherSel);
  otherRow.querySelector('.grow').replaceWith(otherPick);
  mcard.appendChild(otherRow);
  const otherMetaRow = el('<div class="row pj-other-meta"><span class="muted grow" id="pj-other-count"></span><span class="pj-other-resizer" id="pj-other-resizer" role="separator" aria-orientation="horizontal" tabindex="0" title="按住上下拖动，调整 LoRA 列表高度">↕ 拖动调整高度</span></div>');
  mcard.appendChild(otherMetaRow);
  const otherCount = otherMetaRow.querySelector('#pj-other-count');
  const otherResizer = otherMetaRow.querySelector('#pj-other-resizer');
  const otherStrList = el('<div class="col" style="gap:4px;margin-top:6px"></div>');
  mcard.appendChild(otherStrList);

  const otherSelected = new Set((s.other_loras || []).map(l => l.path));
  let otherQuery = '';
  function renderOtherOptions() {
    const terms = otherQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const visible = otherChoices.filter(f => {
      if (!terms.length) return true;
      const hay = `${f.label || ''} ${f.name || ''} ${f.rel || ''} ${f.path || ''}`.toLowerCase();
      return terms.every(t => hay.includes(t));
    });
    otherSel.replaceChildren();
    for (const f of visible) {
      const o = document.createElement('option');
      o.value = f.path;
      o.textContent = f.label;
      o.title = f.path || f.label;
      o.selected = otherSelected.has(f.path);
      otherSel.appendChild(o);
    }
    otherCount.textContent = terms.length
      ? (visible.length ? `显示 ${visible.length} / ${otherChoices.length} 项` : `没有匹配的其它 LoRA（共 ${otherChoices.length} 项）`)
      : `本项目 ${otherChoices.filter(f => f.local).length} 项优先 · 共 ${otherChoices.length} 项`;
  }
  function syncOtherSelection() {
    for (const o of otherSel.options) {
      if (o.selected) otherSelected.add(o.value); else otherSelected.delete(o.value);
    }
  }
  otherSel.onchange = syncOtherSelection;
  otherSearch.oninput = () => {
    syncOtherSelection();
    otherQuery = otherSearch.value;
    renderOtherOptions();
  };
  let otherH = Number(localStorage.getItem('cccOtherLoraHeight')) || 84;
  const setOtherHeight = (h) => {
    otherH = Math.max(56, Math.min(520, Math.round(h)));
    otherSel.style.height = `${otherH}px`;
  };
  setOtherHeight(otherH);
  otherResizer.onpointerdown = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = otherSel.getBoundingClientRect().height;
    const move = (ev) => setOtherHeight(startH + ev.clientY - startY);
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      try { localStorage.setItem('cccOtherLoraHeight', String(otherH)); } catch { /* */ }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  otherResizer.onkeydown = (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    setOtherHeight(otherH + (e.key === 'ArrowDown' ? 16 : -16));
    try { localStorage.setItem('cccOtherLoraHeight', String(otherH)); } catch { /* */ }
  };
  renderOtherOptions();

  function renderOtherLoras() {
    otherStrList.innerHTML = '';
    (s.other_loras || []).forEach((l, i) => {
      const row = el(`<div class="row ref-chip" style="width:100%;gap:6px">
        <span class="muted grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${l.path.split('/').pop()}</span>
        <input type="number" step="0.05" min="0" max="3" value="${l.strength ?? 1.0}" data-i="${i}" title="强度" style="width:64px">
        <span class="rm" title="移除" style="cursor:pointer;color:var(--err)">✕</span>
      </div>`);
      row.querySelector('input').onchange = (e) => {
        l.strength = Math.max(0, parseFloat(e.target.value) || 1.0);
        saveProject({ settings: s });
      };
      row.querySelector('.rm').onclick = () => {
        s.other_loras.splice(i, 1);
        otherSelected.delete(l.path);
        const opt = [...otherSel.options].find(o => o.value === l.path);
        if (opt) opt.selected = false;
        saveProject({ settings: s });
        renderOtherLoras();
      };
      otherStrList.appendChild(row);
    });
    if (!(s.other_loras || []).length)
      otherStrList.appendChild(el('<div class="muted">未添加 — 上方选择后点"＋ 添加"（可多批添加）</div>'));
  }
  otherRow.querySelector('#pj-otheradd').onclick = () => {
    const chosen = otherChoices.filter(f => otherSelected.has(f.path)).map(f => f.path);
    if (!chosen.length) { toast('请先在列表中选中要添加的 LoRA（可 Ctrl 多选）', 'warn'); return; }
    s.other_loras ||= [];
    for (const path of chosen) {
      if (s.other_loras.some(l => l.path === path)) continue;
      s.other_loras.push({ path, strength: 1.0, mode: 'branch' });
    }
    saveProject({ settings: s });
    renderOtherLoras();
  };
  renderOtherLoras();

  // 调度器预设：tela 无命名调度器，预设会换算成等效 knots sigma 序列提交
  const schedPreset = el(`<div><label>调度器预设（ComfyUI 式预设按当前 Shift 换算；Shift6/V2 固定）</label><select id="pj-schedp">
    <option value="">默认（shift 曲线）</option>
    <option value="simple" ${s.scheduler_preset === 'simple' ? 'selected' : ''}>simple（均匀衰减）</option>
    <option value="simple_shift6" ${s.scheduler_preset === 'simple_shift6' ? 'selected' : ''}>Simple Shift6 (shift=6; steps=8)</option>
    <option value="karras" ${s.scheduler_preset === 'karras' ? 'selected' : ''}>karras（ρ=7）</option>
    <option value="exponential" ${s.scheduler_preset === 'exponential' ? 'selected' : ''}>exponential（指数）</option>
    <option value="beta57" ${s.scheduler_preset === 'beta57' ? 'selected' : ''}>beta57（ComfyUI：α0.5 / β0.7）</option>
    <option value="beta" ${s.scheduler_preset === 'beta' ? 'selected' : ''}>beta（β 0.6/0.6）</option>
    <option value="h3_progressive_v2" ${s.scheduler_preset === 'h3_progressive_v2' ? 'selected' : ''}>H3 渐进 V2（Cobijada：er_sde / 15 步 / CFG 1）</option>
  </select></div>`);
  schedPreset.querySelector('select').onchange = async (e) => {
    s.scheduler_preset = e.target.value;
    if (e.target.value === 'simple_shift6') s.steps = 8;
    if (e.target.value === 'h3_progressive_v2') {
      // 这是 Cobijada 精炼 INT8 经 TelaCanvas 实测的配套采样；普通 H3 模型仍使用各自原设置。
      s.sampler = 'er_sde';
      s.steps = 15;
      s.cfg = 1;
      s.accel_lora = null;
      s.other_loras = [];
      // 常见误选：原始 Cobijada 没有 Tela 需要的 200 个 .comfy_quant 标记。
      // 只在这个明确选择 V2 预设且当前正是原始 Cobijada 时，自动改到兼容副本。
      if (/Cobijada/i.test(ckSel.value || '') && !/_tela\.safetensors$/i.test(ckSel.value || '')) {
        const compat = [...ckSel.options].find(o => /Cobijada.*_tela\.safetensors$/i.test(o.value));
        if (compat) { ckSel.value = compat.value; s.checkpoint_path = compat.value; ckCombo.sync(); }
      }
    }
    saveProject({ settings: s });
    if (e.target.value === 'h3_progressive_v2') {
      toast('已套用 H3 渐进 V2：er_sde / 15 步 / CFG 1，并移除加速与风格 LoRA；主模型请选 Cobijada 的 _tela 兼容副本', 'ok', 8000);
      await flushSave();
      await renderProject(document.getElementById('view-project'));
    }
    if (e.target.value === 'simple_shift6') {
      toast('已套用 Simple Shift6 (shift=6; steps=8)：steps 已设为 8；采样器、CFG 和 LoRA 未改动。改 steps 后曲线会按 shift=6 重新计算。', 'ok', 9000);
      await flushSave();
      await renderProject(document.getElementById('view-project'));
    }
  };
  mcard.appendChild(schedPreset);
  const schedModeNote = el('<div class="muted" style="margin-top:4px"></div>');
  mcard.appendChild(schedModeNote);
  const customKnotsWrap = el(`<div style="margin-top:10px">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;flex:1 1 auto">
        <input type="checkbox" id="pj-knots-en" ${s.custom_knots_enabled ? 'checked' : ''}>
        <span><b>自定义采样曲线</b>（Sigma / knots；勾选后覆盖上方调度器预设）</span>
      </label>
      <select id="pj-knots-preset" title="选择 Sigma 预设，自动填入下面的 knots" aria-label="Sigma 预设" style="max-width:220px;margin-left:auto">
        ${SIGMA_PRESETS.map(p => `<option value="${p.id}">${p.t}</option>`).join('')}
        <option value="__custom">7 · 自定义</option>
      </select>
    </div>
    <input type="text" id="pj-knots" style="width:100%;margin-top:4px" value="${escHtml(s.custom_knots || '')}" placeholder="例如 1.0,0.976744,0.947368,0.909091,0.857143,0.782609,0.666667,0.461538,0.0">
    <div class="muted" id="pj-knots-help" style="margin-top:4px"></div>
  </div>`);
  mcard.appendChild(customKnotsWrap);
  const knotsEn = customKnotsWrap.querySelector('#pj-knots-en');
  const knotsPresetSel = customKnotsWrap.querySelector('#pj-knots-preset');
  const knotsInput = customKnotsWrap.querySelector('#pj-knots');
  const knotsHelp = customKnotsWrap.querySelector('#pj-knots-help');
  knotsPresetSel.value = _sigmaPresetIdFor(s.custom_knots);
  const KNOTS_HELP = '逗号分隔的 sigma 序列（就是 Tela 的 knots）；值域 0–1、严格递减、末尾为 0，点数−1 就是步数。可从上方选 6 个 Sigma 预设，选「自定义」会清空后手填。';
  function updateSchedModeNote() {
    const preset = schedPreset.querySelector('select').value;
    const customOn = !!s.custom_knots_enabled;
    const fixedV2 = !customOn && preset === 'h3_progressive_v2';
    const shift = shiftInput.value.trim() || '12/3';
    const shiftText = SCHED_OPTS.find(o => o.v === shift)?.t || shift;
    const presetUsesShift = ['simple', 'karras', 'exponential', 'beta57', 'beta'].includes(preset);
    schedPreset.querySelector('select').disabled = customOn;
    shiftInput.disabled = false;
    shiftCommon.disabled = false;
    shiftField.style.opacity = (!customOn && preset && !presetUsesShift) ? '.55' : '';
    shiftField.title = customOn ? '自定义 Sigma 决定视频 sigma；Shift 的视频/音频仍用于音频映射（与 ComfyUI MiniMaxH3SigmaShift 一致）。'
      : presetUsesShift ? '当前调度器预设按 Shift 的视频值换算 ComfyUI 等价 sigma 曲线。'
      : preset ? '当前被调度器预设覆盖，不参与采样。把调度器预设改回「默认（shift 曲线）」后此选项才生效。' : '';
    schedModeNote.style.color = (preset || customOn) ? 'var(--warn)' : '';
    // mcard is not attached to document yet while renderProject builds it.
    // Use the element reference so V2 also locks Steps on initial render.
    const stepInput = steps.querySelector('input');
    if (stepInput) {
      stepInput.disabled = customOn || fixedV2;
      stepInput.title = customOn ? '已勾选自定义采样曲线：步数 = sigma 值个数 − 1，这里不参与提交。'
        : fixedV2 ? 'H3 渐进 V2 是固定 15 步曲线，Steps 这里不参与提交。' : '';
    }
    if (customOn) {
      const ck = _parseCustomKnots(s.custom_knots);
      if (stepInput) stepInput.value = ck.ok ? ck.steps : '';
      schedModeNote.textContent = ck.ok
        ? `当前生效：自定义采样曲线（${ck.steps} 步）→ 视频 sigma 用 knots；Shift「${shiftText}」仍用于音频映射（与 ComfyUI 一致），不会重算你的视频 sigma。`
        : `已勾选自定义采样曲线，但当前无效：${ck.error}。修正前无法提交；取消勾选则使用上面的调度器预设。`;
      knotsHelp.textContent = `已启用：${KNOTS_HELP}`;
      return;
    }
    if (fixedV2 && stepInput) stepInput.value = 15;
    schedModeNote.textContent = preset
      ? (presetUsesShift
          ? `当前生效：调度器预设 ${_schedPresetLabel(preset)} → 按 Shift「${shiftText}」的视频 shift 值生成 knots sigma 序列；改 Shift 后需点「应用模型设置」。`
          : `当前生效：调度器预设 ${_schedPresetLabel(preset)} → 生成 knots sigma 序列；Shift「${shiftText}」被覆盖，本次不生效。`)
        + (fixedV2 ? ' Steps 已锁定为 15（手动修改无效）。' : '')
      : `当前生效：shift 预设「${shiftText}」→ 提交 shift=${shift}。`;
    knotsHelp.textContent = `未启用：留空且不勾选时使用上方调度器预设。${KNOTS_HELP}`;
  }
  knotsEn.onchange = () => {
    s.custom_knots_enabled = knotsEn.checked;
    if (knotsEn.checked && !String(s.custom_knots || '').trim()) {
      // Convenience: start editing from the currently selected preset's curve.
      const auto = computeKnots(s.scheduler_preset, s.steps || 6, shiftInput.value.trim() || '12/3');
      if (auto) { s.custom_knots = auto; knotsInput.value = auto; }
    }
    knotsPresetSel.value = _sigmaPresetIdFor(s.custom_knots);
    if (!knotsEn.checked) {
      const si = steps.querySelector('input');
      if (si) si.value = s.steps || 4;
    }
    saveProject({ settings: s });
    updateSchedModeNote();
  };
  knotsInput.onchange = () => {
    s.custom_knots = knotsInput.value.trim();
    knotsPresetSel.value = _sigmaPresetIdFor(s.custom_knots);
    saveProject({ settings: s });
    updateSchedModeNote();
  };
  knotsPresetSel.onchange = () => {
    const chosen = SIGMA_PRESETS.find(p => p.id === knotsPresetSel.value);
    s.custom_knots = chosen ? chosen.csv : '';
    knotsInput.value = s.custom_knots;
    knotsEn.checked = true;
    s.custom_knots_enabled = true;
    saveProject({ settings: s });
    updateSchedModeNote();
  };
  schedPreset.querySelector('select').addEventListener('change', updateSchedModeNote);
  const samp = el(`<div><label>K采样器</label><select id="pj-sampler">
    ${SAMPLERS.map(v => `<option ${s.sampler === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>`);
  const cfgField = el(`<div><label>CFG</label><input type="number" step="0.1" min="0" id="pj-cfg" value="${Number.isFinite(Number(s.cfg)) ? Number(s.cfg) : 1}" title="提示词引导强度；1.0 常用，&gt;1 需要负向词，数值过高可能过饱和/损坏画面"></div>`);
  const shiftField = el(`<div style="grid-column:1/-1"><label>Shift（视/音）</label>
    <div class="pj-shift-row">
      <select id="pj-shift-common" title="选择常用 Shift 预设" aria-label="Shift 常用预设">
        <option value="">常用预设…</option>
        ${SCHED_OPTS.map(o => `<option value="${o.v}">${o.t}</option>`).join('')}
      </select>
      <input id="pj-shift" value="${escHtml(s.scheduler || '12/3')}" placeholder="自定义，例如 8/2" autocomplete="off" aria-label="Shift 自定义值" title="视频/音频双时钟；仅在调度器预设为默认且未勾选自定义曲线时生效">
    </div>
  </div>`);
  const shiftInput = shiftField.querySelector('#pj-shift');
  const shiftCommon = shiftField.querySelector('#pj-shift-common');
  shiftCommon.value = SCHED_OPTS.some(o => o.v === shiftInput.value.trim()) ? shiftInput.value.trim() : '';
  const g2 = el('<div class="pj-param-grid" style="margin-top:8px"></div>');
  g2.appendChild(samp);
  const steps = el('<div><label>steps</label><input type="number" id="pj-steps" value="' + (s.steps || 4) + '"></div>');
  g2.appendChild(steps);
  g2.appendChild(cfgField);
  g2.appendChild(shiftField);
  mcard.appendChild(g2);
  shiftInput.addEventListener('change', updateSchedModeNote);
  shiftInput.addEventListener('input', () => {
    const v = shiftInput.value.trim();
    shiftCommon.value = SCHED_OPTS.some(o => o.v === v) ? v : '';
  });
  shiftCommon.addEventListener('change', () => {
    if (!shiftCommon.value) return;
    shiftInput.value = shiftCommon.value;
    shiftInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  updateSchedModeNote();
  const help = el(`<details class="pj-help" open>
    <summary>怎么设置？</summary>
    <div class="pj-help-body">
      <div class="pj-help-lead">按模型 / 加速 LoRA 选一套，别混用两套加速 LoRA；改完点「应用模型设置」。</div>
      <div class="pj-recipes">
        <div class="pj-recipe">
          <div class="pj-recipe-name">Tela 默认 · Pika H3 Flex</div>
          <div>K采样器 <b>lcm</b> · steps <b>6</b> · CFG <b>1.0</b></div>
          <div>调度：Pika 专用曲线（不用 Shift）</div>
        </div>
        <div class="pj-recipe">
          <div class="pj-recipe-name">DMAD 8-step</div>
          <div>K采样器 <b>lcm</b> · steps <b>8</b> · CFG <b>1.0</b></div>
          <div>Shift <b>12/2</b> · 调度 <b>simple</b></div>
        </div>
        <div class="pj-recipe">
          <div class="pj-recipe-name">LightX2V Turbo · Ref2VA v1.0 768p</div>
          <div>K采样器 <b>euler</b> · steps <b>8</b> · CFG <b>1.0</b></div>
          <div>Shift <b>6/3</b> · 调度 <b>simple</b></div>
        </div>
      </div>
      <div class="pj-help-params"><b>参数：</b>采样器 = 每步去噪走法；步数 = 迭代次数；CFG = 提示词引导强度（1.0 常用，&gt;1 需要负向词）；Shift = 视频/音频的时间分配。</div>
      <div class="pj-help-note">ComfyUI 式预设（simple / karras / exponential / beta57 / beta）按当前 Shift 视频值换算（与 ComfyUI 的 MiniMaxH3SigmaShift 一致）；Simple Shift6 固定 shift=6，H3 渐进 V2 为固定 15 步曲线；自定义 Sigma 决定视频 sigma，但 Shift 仍用于音频映射（与 ComfyUI 一致）。</div>
    </div>
  </details>`);
  mcard.appendChild(help);
  if (localStorage.getItem('cccPjHelpClosed') === '1') help.open = false;
  help.addEventListener('toggle', () => localStorage.setItem('cccPjHelpClosed', help.open ? '0' : '1'));
  const applyM = el('<button class="btn warn" style="margin-top:8px">应用模型设置</button>');
  applyM.onclick = async () => {
    s.scheduler = shiftInput.value.trim() || '12/3';
    s.sampler = samp.querySelector('select').value;
    s.steps = parseInt(steps.querySelector('input').value) || 4;
    const cfgVal = parseFloat(cfgField.querySelector('input').value);
    s.cfg = Number.isFinite(cfgVal) ? Math.max(0, cfgVal) : 1;
    s.custom_shift = s.scheduler;
    s.checkpoint_path = ckSel.value;
    // 强度保留：加速读输入框；其它 LoRA 按路径保留已调数值（新选中的默认 1.0）
    const accelStrength = Math.max(0, parseFloat(accelStr.value) || 1.0);
    const prevStr = Object.fromEntries((s.other_loras || []).map(l => [l.path, l.strength]));
    s.accel_lora = accelSel.value ? { path: accelSel.value, strength: accelStrength, mode: 'branch' } : null;
    s.other_loras = otherChoices.filter(f => otherSelected.has(f.path)).map(f => ({
      path: f.path,
      strength: prevStr[f.path] ?? 1.0,
      mode: 'branch',
    })).filter(l => !accelSel.value || l.path !== accelSel.value);
    saveProject({ settings: s });
    await flushSave();
    if (_saveState === 'error') {
      toast('模型设置保存失败，已取消重启引擎，请重试保存', 'err', 7000);
      return;
    }
    const launchLoras = [];
    if (s.accel_lora) launchLoras.push(s.accel_lora);
    for (const l of s.other_loras) launchLoras.push(l);
    const summary = launchLoras.map(l => `${l.path.split('/').pop()}@${l.strength}`).join(', ');
    // 采样器/steps/调度器等是每个 job 的请求参数，不需要重启引擎；只有
    // checkpoint/LoRA 组合变化才值得预加载。已有任务运行时绝不重启，否则会
    // 打断正在生成的片段；下一任务开始前 _ensure_profile 会自动切换。
    const normPath = (p) => String(p || '').replace(/\\/g, '/');
    const targetSig = normPath(s.checkpoint_path) + '|' + launchLoras.map(l =>
      `${normPath(l.path)}:${l.strength ?? 1}`).join('|');
    let active = false;
    try {
      active = (await api.jobs()).some(j => ['queued', 'running', 'postprocess'].includes(j.status));
    } catch { /* best effort: an uncertain state falls through to the active guard below */ }
    let curProfile = null;
    try { curProfile = await api.engineProfile(); } catch { /* engine may be offline */ }
    if (curProfile?.sig && curProfile.sig === targetSig) {
      toast('模型设置已保存。模型/LoRA 组合未变，无需重启引擎；采样器、steps、调度器等会随下次生成生效。', 'ok', 7000);
      return;
    }
    if (active) {
      toast('模型设置已保存；当前有任务正在运行/排队，暂不重启引擎。任务结束后下一次生成会自动切换到新模型组合。', 'warn', 10000);
      return;
    }
    toast(`模型设置已保存（${launchLoras.length} 个 LoRA 将启用：${summary}），重启引擎中…`, 'ok', 8000);
    try {
      await api.engineRestart({ launch_overrides: { checkpoint_path: s.checkpoint_path, loras: launchLoras } });
      toast('引擎已按本项目模型组合就绪', 'ok', 5000);
      pollEngine();
    } catch (e) { toast(`重启: ${e.message}`, 'warn', 6000); }
  };
  mcard.appendChild(applyM);
  wireModule(mcard);
  // 布局槽位：默认保持左栏模型设置 + 右栏生成/剪辑/合并；
  // 未固定的模块可拖到任意位置磁吸重排，也可拖右边界调宽。
  const left = el('<div class="col project-side" style="gap:14px"></div>');
  const mid = el('<div class="col project-main"></div>');
  const genCard = genGroupsCard();
  const ccard = el(`<div class="card col clips-card"><div id="pj-clips" class="col"></div></div>`);
  const mergedHolder = el('<div id="pj-merged" class="col"></div>');
  const slots = { model: mcard, gen: genCard, clips: ccard, merged: mergedHolder };
  for (const k of _MODULE_KEYS) {
    slots[k].classList.add('project-module-slot');
    slots[k].dataset.boardKey = k;
  }
  layout.appendChild(left);
  layout.appendChild(mid);
  shell.appendChild(layout);
  applyModuleBoardLayout(layout, left, mid, slots);
  wireModuleBoard(layout, left, mid, slots);
  renderGroups();
  renderGroupRefsAll();
  renderClips(document.getElementById('pj-clips'));
  refreshMergedResults(true);
}

// ------------------------------------------------------ generation groups
function genGroupsCard() {
  const s = st();
  const card = el(`<div class="card col module-shell" data-module="gen">
    <div class="module-head row"><button class="mod-fold" type="button">▾</button>
    <h3 class="grow">视频生成组</h3>
    <button class="btn ok" id="gp-all" title="按顺序自动生成所有已填好的组；无缝组自动接力上一组，无需等待">⚡ 一键生成</button>
    <button class="btn small ghost" id="gp-add">＋ 添加生成组</button>
    <button class="mod-pin" type="button">📍</button></div>
    <div class="muted">每组是一套独立的提示词/参考/参数，各自提交队列；组可折叠、可删除（至少保留一组）。点击组头展开/收起。「⚡ 一键生成」把所有已填好的组按顺序排入一个链式任务，无缝组等上一组完成自动接力（可关页面）。</div>
    <div id="pj-groups" class="col" style="gap:10px;margin-top:10px"></div></div>`);
  card.querySelector('#gp-all').onclick = () => generateAll();
  card.querySelector('#gp-add').onclick = () => {
    groupSeq += 1;
    s.gen_groups.push({ id: 'g' + Date.now().toString(36) + groupSeq, name: `生成组 ${s.gen_groups.length + 1}`,
      open: true, prompt: '', refs: { image: [], video: [], audio: [] },
      ratio: s.gen_groups[0]?.ratio || '9:16', size: s.gen_groups[0]?.size || '480x832',
      frames: s.gen_groups[0]?.frames || 73, seed: -1 });
    saveProject({ settings: s });
    renderGroups();
  };
  wireModule(card);
  return card;
}

function renderGroups() {
  const holder = document.getElementById('pj-groups');
  if (!holder) return;
  const s = st();
  holder.innerHTML = '';
  s.gen_groups.forEach((g, i) => holder.appendChild(groupCard(g, i)));
  renderGroupRefsAll();
  refreshGroupPreviews();
}

function groupCard(g, idx) {
  if (normalizeGroupDimension(g)) saveProject({ settings: st() });
  // Old seamless groups stored the pre-trim target (17k+5). Normalize once to
  // the real post-trim effective frame count (a multiple of 17) so "时长"
  // means the same thing for normal groups and relay groups.
  if (g.seamless && idx > 0) {
    const effective = relayEffectiveFramesForNet(g.frames || 73);
    if (effective !== g.frames) {
      g.frames = effective;
      saveProject({ settings: st() });
    }
  }
  if (g.pinned) g.open = true;   // pinned groups always stay expanded
  const card = el(`<div class="card col group-card${g.open ? '' : ' group-collapsed'}" style="${g.open ? '' : 'padding-bottom:10px'}">
    <div class="row ghead" style="cursor:pointer">
      <span class="arrow" style="color:var(--txt2)">${g.open ? '▼' : '▶'}</span>
      <b class="grow">${g.name}</b>
      <button class="btn small ghost gprompt-refresh" type="button" title="重新关联提示词里的素材标签与已上传素材，并显示对应预览">↻ 刷新提示词</button>
      <button class="mod-pin gpin${g.pinned ? ' pinned' : ''}" type="button" aria-pressed="${g.pinned ? 'true' : 'false'}"
        title="${g.pinned ? '已固定展开：点击取消固定后，再点标题才能收缩' : '点击固定本组展开，防止误触收缩'}">${g.pinned ? '📌' : '📍'}</button>
      <span class="muted">${framesToSeconds(g.frames || 73).toFixed(1)}s · ${g.size || ''}</span>
      ${idx > 0 ? '<button class="btn small ghost danger gdel" title="删除该组">删除组</button>' : ''}
    </div>
    <div class="gbody col" style="gap:8px;margin-top:10px"></div>
  </div>`);
  card.querySelector('.ghead').onclick = (e) => {
    if (e.target.closest('button')) return;
    if (g.pinned) {
      toast('本组已固定展开。请先点击图钉解锁，再收缩分组。', 'warn', 3500);
      return;
    }
    g.open = !g.open;
    saveProject({ settings: st() });
    renderGroups();
  };
  card.querySelector('.gpin').onclick = (e) => {
    e.stopPropagation();
    g.pinned = !g.pinned;
    if (g.pinned) g.open = true;
    saveProject({ settings: st() });
    renderGroups();
    toast(g.pinned ? '本组已固定展开：之后点击组标题不会收缩' : '已取消固定展开', 'ok', 2600);
  };
  if (idx > 0) card.querySelector('.gdel').onclick = () => {
    if (s_gen_count() <= 1) { toast('至少保留一组', 'warn'); return; }
    if (!confirm(`删除「${g.name}」？其提示词与参考设置将被清除。`)) return;
    st().gen_groups = st().gen_groups.filter(x => x !== g);
    saveProject({ settings: st() });
    renderGroups();
  };
  card.querySelector('.gprompt-refresh').onclick = (e) => {
    e.stopPropagation();
    const n = refreshPromptEditor(g);
    toast(n ? `提示词已刷新：${n} 个素材标签已显示预览` : '提示词已刷新：没有可匹配的已上传素材（请检查标签编号）',
      n ? 'ok' : 'warn', 4000);
  };
  const body = card.querySelector('.gbody');

  const promptBox = createPromptEditor(g, {
    placeholder: '在这里写提示词；输入 <Picture 1> / <Video 1> / <Audio 1>，或点击下方素材标签插入。复制时自动还原为真实标签文本。',
    onChange: () => saveProject({ settings: st() }),
  });
  body.appendChild(promptBox);

  const refsWrap = el(`<div class="col" style="gap:8px"></div>`);
  body.appendChild(refsWrap);
  g._refsWrap = refsWrap;

  // 只展示与当前画面比例一致的 H3 预设；例如 16:9 下不再出现 1088x1088。
  // 某个比例没有预设（4:3、21:9 等）时，仍可走末尾的“按比例与 MP 自适应”。
  const sizeArea = (v) => { const p = String(v).split('x').map(Number); return (p[0] || 0) * (p[1] || 0); };
  const matchingSizes = ALL_H3_SIZES.filter(v => nearestRatioKey(v) === g.ratio)
    .sort((a, b) => sizeArea(a) - sizeArea(b));
  const sizeOptions = matchingSizes.map(v => `<option value="${v}" ${!g.auto_size && g.size === v ? 'selected' : ''}>${v} · ${mpLabelForSize(v)}</option>`).join('') +
    (!g.auto_size && !ALL_H3_SIZES.includes(g.size)
      ? `<option value="${g.size}" selected>${g.size} · ${mpLabelForSize(g.size)}（自定义）</option>` : '') +
    `<option value="__mp__" ${g.auto_size ? 'selected' : ''}>按比例与 MP 自适应${g.auto_size ? ` · ${g.size} · ${Number(g.mp)} MP` : ''}…</option>`;
  const initialSeedMode = seedModeOf(g);
  const initialSeedMeta = SEED_MODE_META[initialSeedMode];
  const grid = el(`<div class="g-quicksettings"><div class="grid2" style="margin-top:8px">
    <div><label>画面比例</label><select data-f="ratio">${Object.keys(RATIOS).map(k => `<option ${g.ratio === k ? 'selected' : ''}>${k}</option>`).join('')}</select></div>
    <div><label>分辨率（H3 常用）</label><select data-f="size">${sizeOptions}</select></div>
  </div>
  <div class="g-mpwrap" style="margin-top:8px;display:${g.auto_size ? 'block' : 'none'}">
    <label>MP 档位（按上面画面比例换算成实际像素）</label><select data-f="mp">${MP_LADDER.map(m => `<option value="${m}" ${Number(g.mp) === m ? 'selected' : ''}>${m} MP</option>`).join('')}</select>
  </div>
  <div class="grid2" style="margin-top:8px">
    <div><label>有效成片时长（秒，建议 ≤15）</label><input type="number" data-f="sec" step="0.1" min="0.5" value="${((g.frames || 73) / 24).toFixed(2)}">
      <div class="muted g-sec-hint"></div></div>
    <div class="seed-field"><label>Seed（随机种子）</label>
      <div class="seed-row">
        <input type="number" data-f="seed" step="1" value="${g.seed ?? -1}">
        <div class="seed-mode-wrap">
          <button type="button" class="seed-mode-btn" data-f="seed-mode" aria-haspopup="listbox" aria-expanded="false" title="切换 Seed 模式">
            <span data-f="seed-mode-text">${initialSeedMeta.icon} ${initialSeedMeta.label}</span><span class="seed-caret">▾</span>
          </button>
          <div class="seed-mode-menu" data-f="seed-menu" role="listbox" aria-label="Seed 模式" hidden>
            ${Object.entries(SEED_MODE_META).map(([mode, meta]) => `<button type="button" role="option" data-seed-mode="${mode}" aria-selected="${mode === initialSeedMode}" title="${escHtml(meta.hint)}">${meta.icon} ${meta.label}</button>`).join('')}
          </div>
        </div>
      </div>
      <div class="muted seed-hint" data-f="seed-hint"></div>
    </div>
  </div></div>`);
  body.appendChild(grid);
  const quickMain = el('<div class="g-quick-main"></div>');
  while (grid.firstChild) quickMain.appendChild(grid.firstChild);
  const previewPane = el(`<aside class="g-live-preview" data-live-gid="${escHtml(g.id)}">
    <button type="button" class="glp-shot" aria-label="实时预览，生成中点击放大，再点缩回" aria-expanded="false" title="生成中的实时预览；点击放大，再点缩回">
      <img class="glp-img" alt="生成中的实时预览" hidden>
      <span class="glp-empty">未在生成</span>
      <span class="glp-badge">LIVE</span>
    </button>
    <div class="glp-status">未在生成</div>
    <button type="button" class="btn small ghost glp-force">强制开启预览</button>
  </aside>`);
  grid.appendChild(quickMain);
  grid.appendChild(previewPane);
  const glpShot = previewPane.querySelector('.glp-shot');
  glpShot.onclick = (e) => {
    e.stopPropagation();
    const img = previewPane.querySelector('.glp-img');
    if (img.hidden || !img.getAttribute('src')) return;
    glpShot.classList.toggle('expanded');
    glpShot.setAttribute('aria-expanded', glpShot.classList.contains('expanded') ? 'true' : 'false');
  };
  previewPane.querySelector('.glp-force').onclick = (e) => {
    e.stopPropagation();
    toggleGroupPreviewForce(g, idx);
  };
  const secIn = grid.querySelector('[data-f=sec]');
  const secHint = grid.querySelector('.g-sec-hint');
  const seedIn = grid.querySelector('[data-f=seed]');
  const seedModeBtn = grid.querySelector('[data-f=seed-mode]');
  const seedModeText = grid.querySelector('[data-f=seed-mode-text]');
  const seedModeMenu = grid.querySelector('[data-f=seed-menu]');
  const seedModeWrap = seedModeBtn.closest('.seed-mode-wrap');
  const seedHint = grid.querySelector('[data-f=seed-hint]');
  const closeSeedMenu = () => {
    seedModeMenu.hidden = true;
    seedModeBtn.setAttribute('aria-expanded', 'false');
  };
  const updateSeedUi = () => {
    const mode = seedModeOf(g);
    const meta = SEED_MODE_META[mode];
    seedModeText.textContent = `${meta.icon} ${meta.label}`;
    seedHint.textContent = meta.hint;
    seedModeMenu.querySelectorAll('[data-seed-mode]').forEach(item => {
      item.setAttribute('aria-selected', item.dataset.seedMode === mode ? 'true' : 'false');
    });
  };
  const applySeedMode = async (mode) => {
    if (mode === 'random') {
      g.seed = -1;
      g.seed_mode = 'random';
      toast('Seed：每次生成都会重新随机（显示 -1）', 'ok', 2800);
    } else if (mode === 'fixed') {
      g.seed = freshFixedSeed();
      g.seed_mode = 'fixed';
      toast(`Seed：已生成新的固定随机种子 ${g.seed}`, 'ok', 3200);
    } else if (mode === 'last') {
      const all = await api.jobs().catch(() => jobs || []);
      const latest = (Array.isArray(all) ? all : [])
        .filter(j => j.type === 'render' && j.status === 'done' && j.params?.project_id === pid)
        .sort((a, b) => Number(b.ended_at || b.created_at || 0) - Number(a.ended_at || a.created_at || 0))[0];
      if (!latest) { toast('还没有已完成的视频可复用种子，先生成一段视频。', 'warn', 4500); return; }
      const actual = Number(latest.seed_used) > 0 ? Number(latest.seed_used)
        : (Number(latest.params?.seed) > 0 ? Number(latest.params.seed) : null);
      if (!actual) {
        toast('最近一段是旧版本随机生成的，当时没有记录实际种子，无法复用。更新后再生成一段就会记录。', 'warn', 7000);
        return;
      }
      g.seed = actual;
      g.seed_mode = 'last';
      toast(`Seed：已使用上一段生成的真实种子 ${actual} 并固定`, 'ok', 3600);
    } else {
      return;
    }
    seedIn.value = g.seed;
    saveProject({ settings: st() });
    updateSeedUi();
  };
  seedModeBtn.onclick = (e) => {
    e.stopPropagation();
    const willOpen = seedModeMenu.hidden;
    document.querySelectorAll('.seed-mode-menu').forEach(menu => {
      if (menu === seedModeMenu) return;
      menu.hidden = true;
      menu.closest('.seed-mode-wrap')?.querySelector('.seed-mode-btn')?.setAttribute('aria-expanded', 'false');
    });
    seedModeMenu.hidden = !willOpen;
    seedModeBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  };
  seedModeMenu.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-seed-mode]');
    if (!item) return;
    e.preventDefault(); e.stopPropagation();
    closeSeedMenu();
    await applySeedMode(item.dataset.seedMode);
  });
  seedModeWrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeSeedMenu(); seedModeBtn.focus(); }
  });
  seedModeWrap.addEventListener('focusout', () => {
    setTimeout(() => { if (!seedModeWrap.contains(document.activeElement)) closeSeedMenu(); }, 80);
  });
  card.addEventListener('click', (e) => { if (!e.target.closest('.seed-mode-wrap')) closeSeedMenu(); });
  seedIn.onchange = () => {
    const n = parseInt(seedIn.value, 10);
    g.seed = Number.isFinite(n) && n > 0 ? n : -1;
    g.seed_mode = g.seed > 0 ? 'fixed' : 'random';
    seedIn.value = g.seed;
    saveProject({ settings: st() });
    updateSeedUi();
  };
  updateSeedUi();
  const headDur = card.querySelector('.ghead .muted');
  const updSec = () => {
    const wanted = secondsToFrames(parseFloat(secIn.value) || 3);
    const f = g.seamless ? relayEffectiveFramesForNet(wanted) : wanted;
    g.frames = f;
    secIn.value = framesToSeconds(f).toFixed(2);
    if (headDur) headDur.textContent = `${framesToSeconds(f).toFixed(1)}s · ${g.size || ''}`;
    const genFrames = g.seamless ? f + RELAY_OVERLAP_DEFAULT : f;
    secHint.innerHTML = `= 有效成片 <b>${f}</b> 帧 · <b>${framesToSeconds(f).toFixed(2)}s</b>` +
      (g.seamless ? `<br>自动接力：生成 <b>${genFrames}</b> 帧（含39帧重叠）→ 裁前39帧 → 有效 <b>${f}</b> 帧` +
        `<br><span class="muted">无缝组裁后有效帧按17帧一档：${Math.max(17, f - 17)}帧/${framesToSeconds(Math.max(17, f - 17)).toFixed(2)}s · <b>${f}帧/${framesToSeconds(f).toFixed(2)}s（最近档）</b> · ${f + 17}帧/${framesToSeconds(f + 17).toFixed(2)}s</span>` : '') +
      (framesToSeconds(f) > 15 ? ' · <span style="color:var(--warn)">⚠ 建议单段 ≤15 秒，长内容分段后合并</span>' : '');
    saveProject({ settings: st() });
    refreshGroupPreviews();
  };
  secIn.onchange = updSec;
  updSec();
  grid.querySelectorAll('select').forEach(sel => {
    sel.onchange = () => {
      const f = sel.dataset.f;
      if (f === 'ratio') {
        g.ratio = sel.value;
        if (g.auto_size) {
          g.size = computeH3Size(g.ratio, g.mp || 0.8);
        } else {
          // Keep ratio and concrete preset consistent. Pick the preset with
          // this ratio whose MP is nearest to the current size; if H3 has no
          // such preset (e.g. 4:3 / 21:9), switch to the calculated MP mode.
          const same = ALL_H3_SIZES.filter(v => nearestRatioKey(v) === g.ratio);
          if (same.length) {
            const target = Number(g.mp) || nominalMpForSize(g.size);
            const best = same.reduce((a, b) =>
              Math.abs(nominalMpForSize(b) - target) < Math.abs(nominalMpForSize(a) - target) ? b : a);
            g.size = best; g.mp = nominalMpForSize(best); g.auto_size = false;
          } else {
            g.auto_size = true;
            g.size = computeH3Size(g.ratio, g.mp || 0.8);
          }
        }
      } else if (f === 'size') {
        if (sel.value === '__mp__') {
          g.auto_size = true;
          g.size = computeH3Size(g.ratio || '16:9', g.mp || 0.8);
        } else {
          g.auto_size = false; g.size = sel.value;
          g.ratio = nearestRatioKey(sel.value) || g.ratio;
          g.mp = nominalMpForSize(sel.value) || g.mp || 0.8;
        }
      } else if (f === 'mp') {
        g.mp = parseFloat(sel.value) || 0.8;
        g.auto_size = true;
        g.size = computeH3Size(g.ratio || '16:9', g.mp);
      }
      saveProject({ settings: st() });
      renderGroups();
    };
  });

  // 🔗 无缝衔接（第 2 组起可选）：后端先把接力源最后39帧画面+音轨裁成独立锚片，
  // 再把这个锚片交给 extend 做音视频同锁；上传接力视频优先于上一组视频。
  if (idx > 0) {
    const seam = el(`<div class="relay-box" data-relay-gid="${g.id}">
      <label class="relay-toggle"><input type="checkbox" ${g.seamless ? 'checked' : ''}>
        <span>🔗 无缝衔接 — 取接力源末尾39帧（画面+音轨）生成独立锚片并音视频同锁接力；生成结果开头自带39帧重叠，稍后可在「剪辑台」逐段选择裁前/裁后</span></label>
      <div class="relay-tools row" style="display:${g.seamless ? 'flex' : 'none'}">
        <button class="btn small ghost relay-up" type="button" title="优先使用此视频的末尾39帧（画面+音轨），而不是上一组最近视频">📎 上传接力视频</button>
        <button class="btn small ghost relay-clear" type="button" title="取消自选视频，恢复使用上一组最近完成的视频">取消自选</button>
        <input class="relay-file" type="file" accept="video/*" style="display:none">
        <span class="muted relay-source grow"></span>
      </div></div>`);
    const tools = seam.querySelector('.relay-tools');
    const srcSpan = seam.querySelector('.relay-source');
    const clearBtn = seam.querySelector('.relay-clear');
    const fileIn = seam.querySelector('.relay-file');
    const upBtn = seam.querySelector('.relay-up');
    const basename = (p) => String(p || '').split(/[\\/]/).pop();
    if (g.relay_video?.path) {
      srcSpan.textContent = `当前优先：用户上传 · ${g.relay_video.name || basename(g.relay_video.path)}`;
      srcSpan.title = g.relay_video.path;
      clearBtn.disabled = false;
    } else {
      const prevPath = prevGroupOutput(g.seamless ? st().gen_groups[idx - 1] : null);
      srcSpan.textContent = prevPath
        ? `当前默认：上一组最近视频 · ${basename(prevPath)}（生成时取最后39帧画面+音轨）`
        : '当前默认：上一组最近生成视频（尚未生成；可先上传接力视频）';
      srcSpan.title = prevPath || '';
      clearBtn.disabled = true;
    }
    seam.querySelector('.relay-toggle input').onchange = (e) => {
      g.seamless = e.target.checked;
      g.frames = g.seamless ? relayEffectiveFramesForNet(g.frames || 73) : snapFrames(g.frames || 73);
      saveProject({ settings: st() });
      renderGroups();
    };
    upBtn.onclick = () => fileIn.click();
    fileIn.onchange = async () => {
      const f = fileIn.files[0];
      if (!f) return;
      upBtn.disabled = true;
      upBtn.textContent = '上传中…';
      try {
        const up = await api.upload(f, pid, 'relay');
        g.relay_video = { path: up.path, url: up.url, name: f.name };
        saveProject({ settings: st() });
        toast('接力视频已上传；本组生成时将优先取它的最后39帧（画面+音轨）', 'ok', 5000);
        renderGroups();
      } catch (e) {
        toast(`接力视频上传失败: ${e.message}`, 'err');
        upBtn.disabled = false;
        upBtn.textContent = '📎 上传接力视频';
      }
    };
    clearBtn.onclick = () => {
      g.relay_video = null;
      saveProject({ settings: st() });
      toast('已取消自选接力视频，恢复使用上一组最近生成的视频', 'ok', 4000);
      renderGroups();
    };
    body.appendChild(seam);
  }

  // 📌 中间帧锚定（AddGuide 式，作用同 ComfyUI minimaxh3 AddGuide 节点）
  body.appendChild(groupPinsSection(g));

  const go = el('<button class="btn ok" style="padding:11px;margin-top:10px">🎬 生成本组视频（加入队列）</button>');
  go.onclick = () => submitGroup(g, idx);
  body.appendChild(go);
  return card;
}

function groupPinsSection(g) {
  g.pins ||= [];
  const box = el(`<div class="col" style="gap:6px;margin-top:8px">
    <label>📌 中间帧锚定（可选 · 点图设出现帧位，锚定图在指定帧硬性出现并引导画面走向）</label>
    <div class="row" style="flex-wrap:wrap;gap:6px"></div></div>`);
  const row = box.querySelector('.row');
  g.pins.forEach((p, i) => {
    const chip = el(`<div class="ref-chip" style="border-color:var(--warn)">
      <img src="${p.url || mediaUrl(p.path)}">
      <span class="pin">@帧${p.pin ?? 0}</span>
      <span class="rm" title="移除">✕</span></div>`);
    chip.querySelector('img').onclick = () => {
      const v = prompt('指定出现帧号（0=第一帧）:', p.pin ?? 0);
      if (v === null) return;
      p.pin = Math.max(0, parseInt(v) || 0);
      saveProject({ settings: st() });
      renderGroups();
    };
    chip.querySelector('.rm').onclick = () => {
      g.pins.splice(i, 1);
      saveProject({ settings: st() });
      renderGroups();
    };
    row.appendChild(chip);
  });
  const dz = el('<div class="dropzone" style="padding:6px 12px;border-color:var(--warn)">＋ 上传锚定图（≤8张）</div>');
  const input = el('<input type="file" accept="image/*">');
  input.onchange = async () => {
    if (!input.files[0]) return;
    if ((g.pins || []).length >= 8) { toast('锚定图最多 8 张（帧位不可重复）', 'warn'); return; }
    try {
      const up = await api.upload(input.files[0], pid, 'ref');
      g.pins.push({ path: up.path, url: up.url, pin: 0 });
      if (up.deduped) toast('相同素材已存在于本项目，直接复用', 'ok', 4000);
      saveProject({ settings: st() });
    } catch (e) { toast(`上传失败: ${e.message}`, 'err'); }
    renderGroups();
  };
  dz.onclick = () => input.click();
  dz.appendChild(input);
  row.appendChild(dz);
  return box;
}

function s_gen_count() { return (st().gen_groups || []).length; }

function refreshRelaySourceLabels() {
  const s = st();
  document.querySelectorAll('.relay-box[data-relay-gid]').forEach(box => {
    const g = (s.gen_groups || []).find(x => x.id === box.dataset.relayGid);
    if (!g || g.relay_video?.path) return;
    const span = box.querySelector('.relay-source');
    if (!span) return;
    const i = s.gen_groups.indexOf(g);
    const p = i > 0 ? prevGroupOutput(s.gen_groups[i - 1]) : null;
    const base = (x) => String(x || '').split(/[\\/]/).pop();
    span.textContent = p
      ? `当前默认：上一组最近视频 · ${base(p)}（生成时取最后39帧画面+音轨）`
      : '当前默认：上一组最近生成视频（尚未生成；可先上传接力视频）';
    span.title = p || '';
  });
}

function _refFileKind(file) {
  const mime = String(file?.type || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  const name = String(file?.name || '');
  if (/\.(png|jpe?g|webp|bmp|gif|tiff?|avif)$/i.test(name)) return 'image';
  if (/\.(mp4|mov|m4v|mkv|webm|avi|mpg|mpeg|ts|flv|wmv)$/i.test(name)) return 'video';
  if (/\.(mp3|wav|flac|m4a|aac|ogg|opus|wma|aiff?)$/i.test(name)) return 'audio';
  return '';
}

function renderGroupRefsAll() {
  const s = st();
  s.gen_groups.forEach(g => {
    const wrap = g._refsWrap;
    if (!wrap || !document.body.contains(wrap)) return;
    renderGroupRefs(g, wrap);
  });
}

function renderGroupRefs(g, wrap) {
  g.refs ||= { image: [], video: [], audio: [] };
  wrap.innerHTML = '';
  for (const kind of ['image', 'video', 'audio']) {
    const label = { image: '图片参考', video: '视频参考', audio: '音频参考' }[kind];
    const arr = g.refs[kind] ||= [];
    const acc = kind === 'image' ? '语义引导' : kind === 'video' ? '内容/动作' : '音色/音轨';
    const sec = el(`<div class="ref-drop-sec" data-ref-kind="${kind}"><label>${label} (${arr.length}/${LIMITS[kind]}) · ${acc} &lt;${tagOf(kind)} n&gt;</label>
      <div class="row" style="flex-wrap:wrap;gap:6px"></div></div>`);
    const list = sec.querySelector('.row');
    arr.forEach((r, i) => {
      if (r.uploading) {
        list.appendChild(el(`<div class="ref-chip" data-idx="${i}" style="opacity:.55"><span class="spin"></span>
          <span class="muted">上传中…</span></div>`));
        return;
      }
      const thumb = kind === 'audio' ? '🎵'
        : kind === 'video' ? `<video src="${r.prep_url || r.url}#t=0.5" preload="metadata" muted style="width:52px;height:30px;object-fit:cover;border-radius:4px;background:#000"></video>`
        : `<img src="${r.url}">`;
      const badges = [r.mp, r.trim_start != null ? `${r.trim_start}s~${r.trim_end ?? '末'}s` : '', r.fps ? r.fps + 'fps' : '',
        kind === 'video' && r.include_audio === false ? '仅画面' : ''].filter(Boolean);
      const chip = el(`<div class="ref-chip" data-idx="${i}" title="拖动可调整顺序，影响 <${tagOf(kind)} n> 编号">${thumb}
        <button type="button" class="ref-insert" title="点击把 &lt;${tagOf(kind)} ${i + 1}&gt; 插入到提示词当前光标位置">&lt;${tagOf(kind)} ${i + 1}&gt;</button>
        ${badges.length ? `<span class="pin" style="color:var(--acc)">${badges.join(' · ')}</span>` : ''}
        <span class="cfgbtn" style="cursor:pointer;padding:0 2px" title="截取/分辨率设置">⚙</span>
        <span class="rm" title="移除">✕</span></div>`);
      const ins = chip.querySelector('.ref-insert');
      ins.onmousedown = (e) => e.preventDefault();   // keep the caret in the prompt editor
      ins.onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!insertPromptAsset(g, kind, i + 1))
          toast('这个素材还没有上传完成，暂时不能插入提示词', 'warn', 4000);
      };
      chip.querySelector('.rm').onclick = () => {
        arr.splice(i, 1); saveProject({ settings: st() }); renderGroupRefs(g, wrap); refreshPromptEditor(g);
      };
      chip.querySelector('.cfgbtn').onclick = () => refSettings(r, kind, () => {
        renderGroupRefs(g, wrap); refreshPromptEditor(g);
      });
      list.appendChild(chip);
    });
    wireRefDrag(list, arr, () => {
      saveProject({ settings: st() }); renderGroupRefs(g, wrap); refreshPromptEditor(g);
    });
    const dz = el(`<div class="dropzone ref-dropzone" style="padding:6px 12px" title="点击选择文件，或把${label}素材拖到这里释放">＋ 上传<span class="dz-hint"> 或拖入</span></div>`);
    const dzIdle = dz.innerHTML;
    const input = el(`<input type="file" data-ref-upload="${kind}" accept="${kind === 'image' ? 'image/*' : kind === 'video' ? 'video/*' : 'audio/*'}">`);
    input.multiple = true;
    async function uploadRefFiles(files) {
      const chosenFiles = [...files].filter(Boolean);
      if (!chosenFiles.length) return;
      const matching = chosenFiles.filter(f => _refFileKind(f) === kind);
      const wrongCount = chosenFiles.length - matching.length;
      if (wrongCount) toast(`${label}只能上传${kind === 'image' ? '图片' : kind === 'video' ? '视频' : '音频'}文件，已忽略 ${wrongCount} 个类型不匹配的文件`, 'warn', 5200);
      if (!matching.length) return;
      if (arr.length >= LIMITS[kind]) { toast(`${label}最多 ${LIMITS[kind]} 个`, 'warn', 4000); return; }
      const total = g.refs.image.length + g.refs.video.length + g.refs.audio.length;
      if (total >= 12) { toast('图片/视频/音频参考合计最多 12 个', 'warn', 4000); return; }
      const accepted = matching.slice(0, Math.min(LIMITS[kind] - arr.length, 12 - total));
      if (accepted.length < matching.length) toast(`容量不足：本次只上传前 ${accepted.length} 个（${label}上限 ${LIMITS[kind]}，三类合计上限 12）`, 'warn', 5600);
      const pending = accepted.map(file => ({ file, ph: pushUploadingRef(arr, file) }));
      renderGroupRefs(g, wrap);
      let ok = 0, dupes = 0, failed = 0;
      for (const { file, ph } of pending) {
        try {
          const up = await api.upload(file, pid, 'ref');
          finishUploadingRef(arr, ph._tok, { path: up.path, url: up.url, name: up.name });
          ok += 1;
          if (up.deduped) dupes += 1;
        } catch (e) {
          finishUploadingRef(arr, ph._tok, null);
          failed += 1;
          toast(`上传失败（${file.name}）: ${e.message}`, 'err', 6000);
        }
        saveProject({ settings: st() });
        renderGroupRefs(g, wrap);
      }
      saveProject({ settings: st() });
      renderGroupRefs(g, wrap);
      refreshPromptEditor(g);
      if (ok) toast(`已上传 ${ok} 个${label}素材${dupes ? `（${dupes} 个复用相同素材）` : ''}${failed ? `，${failed} 个失败` : ''}`, 'ok', 4500);
    }
    input.onchange = () => {
      const files = [...input.files];
      input.value = '';
      uploadRefFiles(files);
    };
    let dragDepth = 0;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    sec.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      sec.classList.add('is-file-over');
      dz.innerHTML = `松开即可上传${label}`;
    });
    sec.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      sec.classList.add('is-file-over');
    });
    sec.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) { sec.classList.remove('is-file-over'); dz.innerHTML = dzIdle; }
    });
    sec.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepth = 0;
      sec.classList.remove('is-file-over');
      dz.innerHTML = dzIdle;
      const files = [...(e.dataTransfer?.files || [])];
      if (files.length) uploadRefFiles(files);
      else toast('没有检测到可上传的文件（暂不支持拖入文件夹）', 'warn', 4200);
    });
    dz.onclick = () => input.click();
    dz.appendChild(input);
    list.appendChild(dz);
    wrap.appendChild(sec);
  }
}

// 组校验：返回错误文案或 null
function _parseCustomKnots(raw) {
  const text = String(raw ?? '').trim().replace(/[，\s]+/g, ',');
  if (!text) return { ok: false, error: '请输入 sigma 序列' };
  const parts = text.split(',').filter(x => x !== '');
  if (parts.length < 2) return { ok: false, error: '至少要有两个值（首值到 0）' };
  if (parts.length > 91) return { ok: false, error: '最多 90 步（91 个值）' };
  const vals = [];
  for (let i = 0; i < parts.length; i++) {
    const v = Number(parts[i]);
    if (!Number.isFinite(v)) return { ok: false, error: `第 ${i + 1} 个值不是数字` };
    if (v < 0 || v > 1) return { ok: false, error: `第 ${i + 1} 个值不在 0–1 范围内` };
    vals.push(v);
  }
  for (let i = 0; i < vals.length - 1; i++) {
    if (vals[i] <= vals[i + 1]) return { ok: false, error: 'sigma 必须严格递减' };
  }
  if (vals[vals.length - 1] !== 0) return { ok: false, error: '最后一个 sigma 必须是 0' };
  return { ok: true, vals, csv: vals.join(','), steps: vals.length - 1 };
}

function groupParamError(g) {
  if (!g.prompt || !g.prompt.trim()) return '请先写提示词';
  const s = st();
  if (s.custom_knots_enabled) {
    const ck = _parseCustomKnots(s.custom_knots);
    if (!ck.ok) return `自定义采样曲线无效：${ck.error}`;
  }
  const pinsUsed = (g.pins || []).filter(p => p.path);
  if (pinsUsed.length) {
    if ((g.frames || 73) < 5) return '使用锚定图需帧数 ≥ 5';
    const pins = pinsUsed.map(p => p.pin ?? 0);
    if (pins.length !== new Set(pins).size) return '锚定帧号不能重复（点锚定图可修改帧位）';
  }
  return null;
}

// 组 → 引擎任务参数快照（不含无缝绑定；无缝在提交/链式运行时按上一组视频绑定）
function buildGroupParams(g) {
  normalizeGroupDimension(g);
  syncPromptEditor(g);
  const refs = [];
  (g.refs?.image || []).forEach(r => refs.push({ path: r.prep_path || r.path, size_mod: r.mp || undefined }));
  (g.refs?.video || []).forEach(r => refs.push({ path: r.prep_path || r.path, size_mod: r.mp || undefined }));
  (g.refs?.audio || []).forEach(r => refs.push({ path: r.prep_path || r.path }));
  // 中间帧锚定（AddGuide pins）：锚定图带 pin 帧号，随 refs 一起提交
  (g.pins || []).forEach(p => { if (p.path) refs.push({ path: p.path, pin: p.pin ?? 0 }); });
  const s = st();
  const gidx = (s.gen_groups || []).indexOf(g);
  const previewEst = groupPreviewEstimate(g, gidx);
  const previewHeavy = !!previewEst?.heavy;
  const cfgNum = Number(s.cfg);
  const cfg = s.cfg !== null && s.cfg !== undefined && s.cfg !== '' && Number.isFinite(cfgNum) ? cfgNum : 1;
  let previewMode = 'auto';
  if (g.preview_force) previewMode = previewHeavy ? 'linear' : 'auto';
  else if (previewHeavy) previewMode = 'off';
  // Beyond the legacy 32GB guard but within the RAM-scaled allowance: bypass
  // the backend's old auto->off rule with an explicit lightweight linear preview.
  else if (previewEst && previewEst.mb >= PREVIEW_AUTO_LIMIT_MB) previewMode = 'linear';
  const params = {
    prompt: g.prompt, prompt_neg: s.prompt_neg || '',
    frames: g.frames || 73, size: g.size || '480x832', seed: g.seed ?? -1,
    audio: (g.refs?.audio?.length) ? undefined : 'generate',
    sampler: s.sampler || 'lcm', steps: s.steps || 4, shift: s.scheduler || '12/3', cfg,
    project_id: pid, group_id: g.id,
    preview: previewMode,
    preview_force: !!g.preview_force,
    checkpoint_path: s.checkpoint_path || undefined,
  };
  // 无缝来源只在生成时由后端解析并裁出尾锚：上传视频优先；未上传则取上一组
  // 最近完成的视频。前端不再把完整视频直接塞进 extend。
  if (gidx > 0 && g.seamless) {
    params.seamless = true;
    params.relay_source = g.relay_video?.path || '';
  }
  if (refs.length) params.refs = refs;
  // 调度来源：自定义曲线固定视频 sigma；Shift 仍用于音频映射（与 ComfyUI SigmaShift 一致）。
  const useCustomKnots = !!s.custom_knots_enabled;
  let knots = null;
  if (useCustomKnots) {
    const ck = _parseCustomKnots(s.custom_knots);
    if (!ck.ok) throw new Error(`自定义采样曲线无效：${ck.error}`);
    knots = ck.csv;
  } else {
    knots = computeKnots(s.scheduler_preset, s.steps || 6, s.scheduler || '12/3');
  }
  if (knots) {
    params.knots = knots;
    params.steps = knots.split(',').length - 1;
    // ComfyUI 式预设用 video Shift 换算 knots；custom sigma 不被 Shift 重算。
    // 两者都继续发送 Shift 给 Tela 做 audio 映射；fixed-curve presets（simple_shift6 / H3 V2）覆盖 Shift。
    const shiftAwarePreset = useCustomKnots || ['simple', 'karras', 'exponential', 'beta57', 'beta'].includes(s.scheduler_preset);
    if (!shiftAwarePreset) delete params.shift;
  }
  // Snapshot fields that are otherwise only ambient project settings. They
  // are ignored by the Tela payload builder but make old work params readable.
  params.generation_meta = {
    ratio: g.ratio || '',
    fps: 24,
    scheduler: s.scheduler || '',
    scheduler_preset: useCustomKnots ? 'custom_knots' : (s.scheduler_preset || ''),
    custom_knots: useCustomKnots,
    cfg: s.cfg ?? null,
    accel_lora: s.accel_lora || null,
    other_loras: s.other_loras || [],
    seed_mode: seedModeOf(g),
  };
  return params;
}

// 查某组最近的已完成视频（供无缝接力定位上一组）
function prevGroupOutput(prevG) {
  if (!prevG) return null;
  const linked = prevG.last_job_id ? jobs.find(j => j.id === prevG.last_job_id) : null;
  if (linked && linked.status === 'done' && linked.output_path) return linked.output_path;
  // 任务记录可能已被清理，项目片段/上次成功路径仍然有效
  if (prevG.last_job_id) {
    const pc = clipsArr().find(c => c.job_id === prevG.last_job_id);
    if (pc?.output_path) return pc.output_path;
  }
  if (prevG.last_output_path) return prevG.last_output_path;
  const done = jobs.filter(j => j.type === 'render' && j.status === 'done' &&
    j.output_path && j.params?.project_id === pid && j.params?.group_id === prevG.id);
  done.sort((a, b) => (b.ended_at || b.updated_at || 0) - (a.ended_at || a.updated_at || 0));
  if (done.length) return done[0].output_path;
  const ownClips = clipsArr().filter(c => c.group_id === prevG.id && c.output_path);
  return ownClips[ownClips.length - 1]?.output_path || null;
}

async function submitGroup(g, idx) {
  syncPromptEditor(g);
  const err = groupParamError(g);
  if (err) { toast(err, 'warn'); return; }
  await flushSave();
  if (_saveState === 'error') { toast('当前设置尚未保存，请先重试保存', 'warn', 7000); return; }
  const params = buildGroupParams(g);
  // 无缝接力由后端在真正提交给引擎前，把接力源最后39帧画面+音轨裁成
  // 独立锚片再 extend；完成后会分别验证画面与音频开头确实复现锚片。
  if (g.seamless && idx > 0 && !g.relay_video?.path &&
      !prevGroupOutput(st().gen_groups[idx - 1])) {
    toast('无缝接力需要上一组已完成视频，或请先上传接力视频', 'warn', 8000);
    return;
  }
  try {
    const j = await api.createJob({ type: 'render',
      title: `${(g.name || '组')} · ${g.prompt.slice(0, 16)}`, params });
    g.last_job_id = j.id;   // 供下一组接力定位上一组视频
    saveProject({ settings: st() });
    jobs = await api.jobs().catch(() => jobs);
    refreshGroupPreviews();
    toast(`已加入队列：${j.id}${g.seamless && idx > 0 ? '（🔗 音视频接力 · 生成结果含39帧重叠）' : ''} — 点顶栏「队列」查看进度`, 'ok', 6000);
  } catch (e) { toast(`提交失败: ${e.message}`, 'err', 8000); }
}

// ⚡ 一键生成：全部已填好的组按顺序进入一个链式任务；无缝组在服务端
// 等上一组渲染完成自动接力（关掉浏览器也会继续跑完）
async function generateAll() {
  await flushSave();
  if (_saveState === 'error') { toast('当前设置尚未保存，请先重试保存', 'warn', 7000); return; }
  const groups = st().gen_groups;
  const steps = [];
  const skipped = [];
  const seamDropped = [];
  let prevVideo = null;   // 链外起点：第一个无缝组可接力最近的历史视频
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    syncPromptEditor(g);
    const err = groupParamError(g);
    if (err) { skipped.push(`${g.name}（${err}）`); continue; }
    let seamless = !!(g.seamless && i > 0);
    if (seamless && steps.length === 0 && !g.relay_video?.path) {
      // 链里第一组没上传接力视频时，尝试接它前一组的历史成片
      prevVideo = prevGroupOutput(groups[i - 1]);
      if (!prevVideo) { seamless = false; seamDropped.push(g.name); }
    }
    const gp = buildGroupParams(g);
    if (!seamless) {
      delete gp.seamless;
      delete gp.relay_source;
    }
    steps.push({
      group_id: g.id, name: g.name, seamless,
      title: `${g.name} · ${g.prompt.slice(0, 16)}`,
      params: gp,
    });
  }
  if (!steps.length) { toast('没有可生成的组 — 每组都需要先写提示词', 'warn'); return; }
  const notes = [];
  if (skipped.length) notes.push(`跳过 ${skipped.length} 组（未填写完整）`);
  if (seamDropped.length) notes.push(`${seamDropped.join('、')} 无历史视频可接力，已按独立生成`);
  try {
    const j = await api.createJob({
      type: 'chain', title: `⚡ 一键生成 ${steps.length} 组`,
      params: { project_id: pid, steps, prev_video: prevVideo || undefined },
    });
    toast(`⚡ 已排队：按顺序自动生成 ${steps.length} 组${seamlessCount(steps) ? '（无缝组自动接力上一组）' : ''}` +
      (notes.length ? `；${notes.join('；')}` : '') + ' — 关掉页面也会继续跑', 'ok', 9000);
  } catch (e) { toast(`提交失败: ${e.message}`, 'err', 8000); }
}
function seamlessCount(steps) { return steps.filter(x => x.seamless).length; }

function _rvPreviewDims(info, mp) {
  const w0 = Math.max(1, Number(info.width) || 0);
  const h0 = Math.max(1, Number(info.height) || 0);
  if (!Number.isFinite(w0) || !Number.isFinite(h0) || w0 < 2 || h0 < 2) return null;
  let scale = 1;
  const mpValue = parseFloat(mp);
  if (Number.isFinite(mpValue) && mpValue > 0) {
    scale = Math.min(1, Math.sqrt((mpValue * 1000000) / (w0 * h0)));
  } else if (mp === 'max') {
    scale = Math.min(1, 2048 / Math.max(w0, h0));
  } else {
    return { w: w0, h: h0, original: true, mp: '' };
  }
  const even = (v) => Math.max(2, Math.round(v / 2) * 2);
  return { w: even(w0 * scale), h: even(h0 * scale), original: false, mp: mp };
}

function refVideoSettings(r, onDone) {
  const modal = el(`<div class="ref-video-modal col">
    <div class="rv-head row"><div class="grow"><h3>视频参考设置</h3>
      <div class="muted rv-sub">正在读取视频信息…</div></div>
      <button class="btn small ghost rv-close" type="button">关闭</button></div>
    <div class="rv-loading">正在读取视频时长与帧数…</div></div>`);
  openModal(modal);
  modal.querySelector('.rv-close').onclick = () => { modal.querySelector('video')?.pause(); closeModal(); };

  (async () => {
    let info;
    try { info = await api.probeVideo(r.path); }
    catch (e) {
      if (!document.body.contains(modal)) return;
      modal.innerHTML = `<div class="rv-head row"><div class="grow"><h3>视频参考设置</h3></div>
        <button class="btn small ghost rv-close" type="button">关闭</button></div>
        <div class="rv-loading">无法读取视频信息：${escHtml(e.message)}</div>`;
      modal.querySelector('.rv-close').onclick = closeModal;
      return;
    }
    if (!document.body.contains(modal)) return;
    const srcFps = Number(info.fps) || 24;
    const totalFrames = Math.max(1, Math.round(Number(info.frames) || Math.round((Number(info.duration) || 0) * srcFps)));
    const totalSec = totalFrames / srcFps;
    let startF = Number.isFinite(Number(r.trim_start)) && Number(r.trim_start) > 0
      ? Math.round(Number(r.trim_start) * srcFps) : 0;
    let endF = Number.isFinite(Number(r.trim_end)) && Number(r.trim_end) > 0
      ? Math.round(Number(r.trim_end) * srcFps) : totalFrames;
    startF = Math.max(0, Math.min(totalFrames - 1, startF));
    endF = Math.max(startF + 1, Math.min(totalFrames, endF));
    const mpChoices = REF_MP_CHOICES;
    const currentMp = r.mp || '';
    const includeAudioDefault = r.include_audio !== false;
    const videoUrl = r.url || mediaUrl(r.path);
    modal.innerHTML = `<div class="rv-head row"><div class="grow"><h3>视频参考设置</h3>
      <div class="muted rv-sub">${escHtml(r.name || _fileNameOf(r.path))}</div></div>
      <button class="btn small ghost rv-close" type="button">关闭</button></div>
      <div class="rv-top-grid">
        <div><label for="rs-mp">参考分辨率上限</label><select id="rs-mp">${mpChoices.map(([v, l]) => `<option value="${v}" ${v === currentMp ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <div class="muted rv-dims" id="rs-dims"></div></div>
        <div><label for="rs-start">起始秒</label><input id="rs-start" type="number" min="0" max="${totalSec.toFixed(3)}" step="0.01"></div>
        <div><label for="rs-end">结束秒</label><input id="rs-end" type="number" min="0" max="${totalSec.toFixed(3)}" step="0.01"></div>
        <div><label for="rs-fps">输出帧率（空=24）</label><input id="rs-fps" type="number" min="1" max="120" step="1" placeholder="24" value="${r.fps ?? ''}"></div>
      </div>
      <div class="rv-stage" id="rv-stage">
        <video id="rs-video" src="${escHtml(videoUrl)}" muted playsinline preload="metadata"></video>
      </div>
      <div class="rv-range" id="rs-range" role="group" aria-label="视频截取范围">
        <div class="rv-track"><div class="rv-fill" id="rs-fill"></div></div>
        <button class="rv-handle rv-hs" id="rs-hs" type="button" aria-label="截取起点" title="拖动设置起始时间"></button>
        <button class="rv-handle rv-he" id="rs-he" type="button" aria-label="截取终点" title="拖动设置结束时间"></button>
      </div>
      <div class="rv-readout">
        <button class="btn small ok rv-play" id="rs-play" type="button">▶ 播放选区</button>
        <span>总时长 <b id="rs-total">${totalSec.toFixed(2)}s</b> · 总帧数 <b>${totalFrames}帧</b></span>
        <span>截取：<b id="rs-sel">${(endF - startF).toFixed(0)}帧 · ${((endF - startF) / srcFps).toFixed(2)}s</b></span>
        <span class="muted" id="rs-sourcetag">源 ${info.width}×${info.height} @${srcFps.toFixed(2)}fps</span>
        <label class="rv-audio-opt" for="rs-audio" title="勾选：视频音轨一起作为参考；取消勾选：剥离音轨，只把画面送入参考">
          <input id="rs-audio" type="checkbox" ${includeAudioDefault ? 'checked' : ''} ${info.has_audio ? '' : 'disabled'}>
          <span>是否参考视频音频${info.has_audio ? '' : '（原片无音轨）'}</span></label>
      </div>
      <div class="rv-note">拖动两个滑块快速框选，或直接输入起始/结束秒；预览会跳到所选范围并播放。正式生成时只使用这里的裁剪段与该分辨率上限，不使用原片的完整时长和原始分辨率。取消勾选「是否参考视频音频」后，会在生成前剥离参考视频的音轨，只参考画面。</div>
      <div class="row rv-foot"><span class="muted grow" id="rs-msg"></span><button class="btn ok" id="rs-apply" type="button">应用</button></div>`;

    const video = modal.querySelector('#rs-video');
    const mpSel = modal.querySelector('#rs-mp');
    const dimEl = modal.querySelector('#rs-dims');
    const startIn = modal.querySelector('#rs-start');
    const endIn = modal.querySelector('#rs-end');
    const fpsIn = modal.querySelector('#rs-fps');
    const audioOpt = modal.querySelector('#rs-audio');
    const range = modal.querySelector('#rs-range');
    const fill = modal.querySelector('#rs-fill');
    const hs = modal.querySelector('#rs-hs');
    const he = modal.querySelector('#rs-he');
    const playBtn = modal.querySelector('#rs-play');
    const selEl = modal.querySelector('#rs-sel');
    const msgEl = modal.querySelector('#rs-msg');
    const applyBtn = modal.querySelector('#rs-apply');
    modal.querySelector('.rv-close').onclick = () => { video.pause(); closeModal(); };

    let currentDims = null;
    const fmtSec = (n) => (Math.round(n * 100) / 100).toFixed(2);
    function applyPreviewDims() {
      currentDims = _rvPreviewDims(info, mpSel.value);
      if (!currentDims) return;
      if (currentDims.original) {
        const cap = parseFloat(mpSel.value);
        if (mpSel.value === 'max') dimEl.textContent = 'max 不放大：当前原片无需缩小';
        else if (Number.isFinite(cap) && cap > 0) dimEl.textContent = `${currentDims.w}×${currentDims.h} · 原片已低于 ${cap} MP 上限，不放大`;
        else dimEl.textContent = '自适应上限：预览按原片显示';
      } else {
        const area = (currentDims.w * currentDims.h / 1000000).toFixed(2);
        dimEl.textContent = `预览输入约 ${currentDims.w}×${currentDims.h} · ${area} MP`;
      }
      video.style.width = `${currentDims.w}px`;
      video.style.height = 'auto';
    }
    function setHandlePositions() {
      const startPct = startF / totalFrames * 100;
      const endPct = endF / totalFrames * 100;
      fill.style.left = `${startPct}%`;
      fill.style.width = `${endPct - startPct}%`;
      hs.style.left = `${startPct}%`;
      he.style.left = `${endPct}%`;
      hs.title = `起始 ${fmtSec(startF / srcFps)}s`;
      he.title = `结束 ${fmtSec(endF / srcFps)}s`;
    }
    function paintRange(rewriteInputs = true) {
      setHandlePositions();
      if (rewriteInputs) {
        startIn.value = fmtSec(startF / srcFps);
        endIn.value = fmtSec(endF / srcFps);
      }
      selEl.textContent = `${endF - startF}帧 · ${fmtSec((endF - startF) / srcFps)}s`;
    }
    function seekPreview(autoplay) {
      if (video.readyState >= 1) {
        try { video.currentTime = Math.max(0, startF / srcFps + 0.001); } catch { /* metadata not ready */ }
      }
      if (autoplay) {
        const p = video.play();
        if (p && p.catch) p.catch(() => {});
      }
    }
    function playSelection() {
      video.pause();
      seekPreview(true);
    }
    function updatePlayButton() {
      playBtn.textContent = video.paused ? '▶ 播放选区' : '⏸ 暂停预览';
    }
    function setStartFromPixels(f) {
      startF = Math.max(0, Math.min(endF - 1, f));
    }
    function setEndFromPixels(f) {
      endF = Math.max(startF + 1, Math.min(totalFrames, f));
    }
    function commitInputs(which, rewrite) {
      const sv = startIn.value.trim() === '' ? 0 : parseFloat(startIn.value);
      const ev = endIn.value.trim() === '' ? totalSec : parseFloat(endIn.value);
      if (!Number.isFinite(sv) || !Number.isFinite(ev)) {
        if (rewrite) msgEl.textContent = '请输入有效的秒数';
        return false;
      }
      let sf = Math.max(0, Math.min(totalFrames - 1, Math.round(sv * srcFps)));
      let ef = Math.max(1, Math.min(totalFrames, Math.round(ev * srcFps)));
      if (ef <= sf) {
        if (which === 'start') sf = Math.max(0, ef - 1);
        else ef = Math.min(totalFrames, sf + 1);
        if (rewrite) msgEl.textContent = '起点必须早于终点，已自动调整到至少相差 1 帧';
      } else if (rewrite) msgEl.textContent = '';
      startF = sf; endF = ef;
      paintRange(rewrite);
      if (rewrite) playSelection(); else seekPreview(false);
      return true;
    }
    function startRangeDrag(which, e) {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const rect = range.getBoundingClientRect();
      const move = (ev) => {
        const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
        const f = Math.round(frac * totalFrames);
        if (which === 'start') setStartFromPixels(f); else setEndFromPixels(f);
        paintRange(true);
        seekPreview(false);
        msgEl.textContent = '';
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        playSelection();
      };
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      // Move once immediately so clicking the track jumps the chosen handle.
      move(e);
      msgEl.textContent = '';
    }
    hs.addEventListener('pointerdown', (e) => startRangeDrag('start', e));
    he.addEventListener('pointerdown', (e) => startRangeDrag('end', e));
    for (const [el, which] of [[hs, 'start'], [he, 'end']]) {
      el.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const dir = (e.key === 'ArrowRight' || e.key === 'ArrowUp') ? 1 : -1;
        if (which === 'start') setStartFromPixels(startF + dir); else setEndFromPixels(endF + dir);
        paintRange(true); seekPreview(true);
      });
    }
    startIn.oninput = () => commitInputs('start', false);
    endIn.oninput = () => commitInputs('end', false);
    startIn.onchange = () => commitInputs('start', true);
    endIn.onchange = () => commitInputs('end', true);
    [startIn, endIn].forEach(inp => inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
    }));
    mpSel.onchange = applyPreviewDims;
    playBtn.onclick = () => {
      if (video.paused) playSelection();
      else video.pause();
    };
    video.addEventListener('loadedmetadata', () => seekPreview(false));
    video.addEventListener('play', updatePlayButton);
    video.addEventListener('pause', updatePlayButton);
    video.addEventListener('ended', () => { if (!video.paused) return; });
    let looping = false;
    video.addEventListener('timeupdate', () => {
      if (video.paused || looping) return;
      if (video.currentTime >= endF / srcFps - 0.012) {
        looping = true;
        try { video.currentTime = startF / srcFps + 0.001; } catch { /* */ }
        if (video.paused) { const p = video.play(); if (p && p.catch) p.catch(() => {}); }
        looping = false;
      }
    });

    applyPreviewDims();
    paintRange(true);
    video.addEventListener('loadedmetadata', () => seekPreview(false), { once: true });
    applyBtn.onclick = async () => {
      const fpsOut = fpsIn.value.trim() === '' ? null : parseFloat(fpsIn.value);
      if (fpsOut !== null && (!Number.isFinite(fpsOut) || fpsOut <= 0 || fpsOut > 120)) {
        msgEl.textContent = '输出帧率请输入 1～120 的数字'; return;
      }
      const trimmed = startF > 0 || endF < totalFrames;
      const startSec = trimmed ? Number((startF / srcFps).toFixed(3)) : null;
      const endSec = (trimmed && endF < totalFrames) ? Number((endF / srcFps).toFixed(3)) : null;
      const fpsValue = fpsOut !== null && Math.abs(fpsOut - 24) > 0.01 ? fpsOut : null;
      const includeAudio = info.has_audio ? !!audioOpt.checked : true;
      const needs = trimmed || !!fpsValue || !includeAudio;
      const mpValue = mpSel.value;
      applyBtn.disabled = true;
      msgEl.textContent = needs ? '处理中：正在裁剪 / 重采样 / 处理参考音频…' : '正在保存设置…';
      try {
        let prep_path = null, prep_url = null;
        if (needs) {
          const up = await api.prepareRef({ path: r.path, kind: 'video', start: startSec, end: endSec,
            fps: fpsValue, include_audio: includeAudio });
          prep_path = up.path; prep_url = up.url;
        }
        r.prep_path = prep_path;
        r.prep_url = prep_url;
        r.trim_start = startSec;
        r.trim_end = endSec;
        r.fps = fpsValue;
        r.mp = mpValue;
        r.include_audio = includeAudio;
        saveProject({ settings: st() });
        video.pause();
        closeModal();
        onDone?.();
        toast(includeAudio
          ? '视频参考已应用：生成时只使用裁剪段及分辨率上限，并参考视频音频'
          : '视频参考已应用：已剥离视频音轨，生成时只参考画面、裁剪段及分辨率上限', 'ok', 4200);
      } catch (e) {
        msgEl.textContent = `应用失败：${e.message}`;
      } finally { applyBtn.disabled = false; }
    };
    // The user may close via backdrop while this async UI is alive.
    modal.addEventListener('pointerdown', (e) => { if (e.target === modal) video.pause(); });
  })();
}


function refSettings(r, kind, onDone) {
  if (kind === 'video') { refVideoSettings(r, onDone); return; }
  const box = el(`<div class="col"><h3>参考设置</h3><div class="col" style="gap:10px"></div>
    <div class="row" style="margin-top:12px"><span class="muted grow" id="rs-msg"></span><button class="btn ok save">应用</button></div></div>`);
  const col = box.querySelector('.col');
  if (kind !== 'audio') {
    const mp = el(`<div><label>参考分辨率上限</label><select>
      ${REF_MP_CHOICES.map(([v, label]) => `<option value="${v}" ${(r.mp || '') === v ? 'selected' : ''}>${label}</option>`).join('')}</select></div>`);
    mp.querySelector('select').onchange = (e) => { r.mp = e.target.value; };
    col.appendChild(mp);
  }
  if (kind !== 'image') {
    col.appendChild(el(`<div class="grid2">
      <div><label>起始秒</label><input type="number" step="0.1" min="0" id="rs-start" value="${r.trim_start ?? ''}"></div>
      <div><label>结束秒（空=结尾）</label><input type="number" step="0.1" min="0" id="rs-end" value="${r.trim_end ?? ''}"></div></div>`));
    if (kind === 'video')
      col.appendChild(el(`<div><label>帧率（建议 24）</label><input type="number" id="rs-fps" placeholder="24" value="${r.fps ?? ''}"></div>`));
  }
  box.querySelector('.save').onclick = async () => {
    const start = box.querySelector('#rs-start')?.value;
    const end = box.querySelector('#rs-end')?.value;
    const fps = box.querySelector('#rs-fps')?.value;
    r.trim_start = start ? Math.max(0, parseFloat(start)) : null;
    r.trim_end = end ? parseFloat(end) : null;
    if (kind === 'video') r.fps = fps ? parseFloat(fps) : null;
    const needs = (kind !== 'image') && ((r.trim_start && r.trim_start > 0) || r.trim_end ||
      (kind === 'video' && r.fps && r.fps !== 24));
    if (needs) {
      box.querySelector('#rs-msg').textContent = '处理中…';
      try {
        const up = await api.prepareRef({ path: r.path, kind, start: r.trim_start, end: r.trim_end, fps: kind === 'video' ? r.fps : null });
        r.prep_path = up.path; r.prep_url = up.url;
      } catch (e) { box.querySelector('#rs-msg').textContent = `失败: ${e.message}`; return; }
    } else { r.prep_path = null; r.prep_url = null; }
    closeModal(); onDone?.();
  };
  openModal(box);
}

// ------------------------------------------------------ queue panel
function queueBtnText(st0) {
  const n = (st0?.queue?.queued || 0) + (st0?.queue?.running || 0);
  const paused = st0?.queue_paused ? ' ⏸' : '';
  return `队列${n ? ` (${n})` : ''}${paused}`;
}

function _namingPreview(prefix, fallback, seq, ext) {
  const clean = String(prefix || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '') || fallback;
  return `${clean}${outputNaming.date || 'YYYY-MM-DD'}-${seq || '01'}${ext}`;
}

function renderNamingPanel(host) {
  if (!host) return;
  host.innerHTML = '';
  const n = outputNaming || {};
  const card = el(`<div class="oname-card">
    <div class="oname-head">
      <div class="oname-title">🏷️ 输出命名 <span class="oname-sub">新任务按“前缀 + 日期 + 当日编号”自动保存</span></div>
      <label class="oname-check"><input type="checkbox" id="oname-on" ${n.enabled !== false ? 'checked' : ''}> 启用自动命名</label>
    </div>
    <div class="oname-fields">
      <label>🎬 视频前缀<input id="oname-video" maxlength="40" spellcheck="false" autocomplete="off" value="${escHtml(n.video_prefix || 'H3CSVideo')}"></label>
      <label>🖼️ 图片前缀<input id="oname-image" maxlength="40" spellcheck="false" autocomplete="off" value="${escHtml(n.image_prefix || 'H3CSImage')}"></label>
    </div>
    <div class="oname-foot">
      <span class="oname-pv">下一个文件：<code id="oname-pv-v"></code><span id="oname-sep" class="oname-sep"> · </span><code id="oname-pv-i"></code></span>
      <button class="btn small ok" id="oname-save">保存命名</button>
    </div>
    <div class="oname-tip">日期和当日编号自动追加，每天从 01 开始、跨任务不重名；不合法文件名字符会被清理。</div>
  </div>`);
  host.appendChild(card);
  const on = card.querySelector('#oname-on');
  const vin = card.querySelector('#oname-video');
  const iin = card.querySelector('#oname-image');
  const vpv = card.querySelector('#oname-pv-v');
  const ipv = card.querySelector('#oname-pv-i');
  const sep = card.querySelector('#oname-sep');
  const sync = () => {
    vin.disabled = iin.disabled = !on.checked;
    if (!on.checked) {
      vpv.textContent = '未启用（沿用原任务编号）'; ipv.textContent = ''; sep.style.display = 'none';
      return;
    }
    sep.style.display = '';
    vpv.textContent = _namingPreview(vin.value, 'H3CSVideo', n.next?.video, '.mp4');
    ipv.textContent = _namingPreview(iin.value, 'H3CSImage', n.next?.image, '.png');
  };
  on.onchange = sync;
  vin.oninput = sync;
  iin.oninput = sync;
  const save = async () => {
    const btn = card.querySelector('#oname-save');
    btn.disabled = true;
    try {
      outputNaming = await api.setOutputNaming({
        enabled: on.checked, video_prefix: vin.value, image_prefix: iin.value,
      });
      renderNamingPanel(host);
      toast(`输出命名已保存：${outputNaming.examples?.video || ''} · ${outputNaming.examples?.image || ''}`, 'ok', 5000);
    } catch (e) {
      btn.disabled = false;
      toast(`保存命名失败: ${e.message}`, 'err', 6000);
    }
  };
  card.querySelector('#oname-save').onclick = save;
  [vin, iin].forEach(input => input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
  }));
  sync();
}

function _hideJobTip() {
  _jobTipId = '';
  _jobTipAnchor = null;
  if (_jobTipBox) _jobTipBox.hidden = true;
}

function _placeJobTip() {
  if (!_jobTipBox || !_jobTipAnchor) return;
  const r = _jobTipAnchor.getBoundingClientRect();
  const w = _jobTipBox.offsetWidth, h = _jobTipBox.offsetHeight;
  let left = Math.min(r.left, innerWidth - w - 8);
  let top = r.bottom + 8;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 8);
  _jobTipBox.style.left = `${Math.max(8, left)}px`;
  _jobTipBox.style.top = `${Math.max(8, Math.min(top, innerHeight - h - 8))}px`;
}

function _jobParamTip(j) {
  if (!j || j.type !== 'render') return '';
  const p = j.params || {}, gm = p.generation_meta || {};
  const size = p.size || '';
  const ratio = gm.ratio || (size ? nearestRatioKey(size) : '') || '未记录';
  const fps = Number(gm.fps) || 24;
  const seconds = p.seconds != null ? Number(p.seconds)
    : (Number.isFinite(Number(p.frames)) ? Number(p.frames) / fps : null);
  const duration = Number.isFinite(seconds) ? `${seconds.toFixed(2)} 秒${p.frames ? `（${p.frames} 帧）` : ''}` : '未记录';
  const model = p.checkpoint_path ? _fileNameOf(p.checkpoint_path) : '未记录';
  const sampler = p.sampler || '未记录';
  let preset = gm.scheduler_preset || '';
  if (!preset && p.knots) preset = _inferKnotsPreset(p.knots, p.steps, gm.scheduler);
  const isCustom = !!gm.custom_knots || preset === 'custom_knots' || (!preset && !!p.knots);
  let scheduler = preset ? _schedPresetLabel(preset) : (p.shift ? '默认 shift' : '未记录');
  if (gm.scheduler) scheduler += ` · Shift ${gm.scheduler}`;
  const steps = p.steps ?? (p.knots ? String(p.knots).split(',').length - 1 : '未记录');
  const row = (k, v) => `<div class="job-tip-row"><span class="job-tip-k">${k}</span><span class="job-tip-v">${escHtml(v)}</span></div>`;
  return `<div class="tip-title">已提交生成参数</div><div class="job-tip-grid">
    ${row('分辨率', size ? size.replace(/x/i, '×') : '未记录')}
    ${row('时长', duration)}
    ${row('画面比例', ratio)}
    ${row('模型', model)}
    ${row('采样器', sampler)}
    ${row('调度器', scheduler)}
    ${row('步数', String(steps))}
    ${isCustom && p.knots ? `<div class="job-tip-row job-tip-sig"><span class="job-tip-k">自定义 sigmas</span><code class="job-tip-v">${escHtml(p.knots)}</code></div>` : ''}
  </div>`;
}

function _showJobTip(anchor, job) {
  if (!_jobTipBox) {
    _jobTipBox = document.createElement('div');
    _jobTipBox.id = 'job-tip-box';
    _jobTipBox.className = 'no-ui-i18n';
    _jobTipBox.hidden = true;
    document.body.appendChild(_jobTipBox);
  }
  _jobTipId = job.id;
  _jobTipAnchor = anchor;
  _jobTipBox.innerHTML = _jobParamTip(job);
  _jobTipBox.hidden = false;
  _placeJobTip();
}

function renderQueuePanel(box) {
  const pjJobs = jobs.filter(j => !pid || j.params?.project_id === pid);
  const shown = pjJobs.slice(0, 30);
  // 数据没变就跳过重建（轮询每 4 秒触发一次；面板开着时按钮会被换掉，
  // 用户正要点击时可能落空）
  const sig = JSON.stringify([queuePaused, queueAutoFree,
    shown.map(j => [j.id, j.status, j.stage, j.progress])]);
  if (sig === _queueSig && box.children.length) return;
  if (_jobTipId && _jobTipAnchor && _jobTipAnchor.isConnected) return;
  _queueSig = sig;
  _hideJobTip();
  box.innerHTML = '';
  box.appendChild(el(`<div class="row"><h3 class="grow">任务队列（本项目）</h3></div>`));
  const deletable = pjJobs.filter(j => ['done', 'failed', 'cancelled'].includes(j.status)).length;
  const bar = el(`<div class="row" style="margin-bottom:10px;gap:8px;flex-wrap:wrap">
    <button class="btn small ${queuePaused ? 'warn okp' : 'ghost'}" id="qp-pause">${queuePaused ? '▶ 恢复队列' : '⏸ 暂停队列'}</button>
    <button class="btn small ghost danger" id="qp-clearwait">🗑 删除等待中任务</button>
    ${deletable ? '<button class="btn small ghost" id="qp-clearfin">🧹 清空已结束记录</button>' : ''}
    <span class="muted grow">进行中的任务无法暂停，只能取消；暂停=不再开始下一个</span>
  </div>`);
  bar.querySelector('#qp-clearfin')?.addEventListener('click', async () => {
    if (!confirm(`清空 ${deletable} 条已完成/失败/取消记录？（不会删除已生成的视频文件）`)) return;
    try {
      const r = await api.clearFinished();
      toast(`已清除 ${r.removed} 条记录`, 'ok');
      jobs = await api.jobs().catch(() => []);
      renderQueuePanel(box);
    } catch (e) { toast(e.message, 'err'); }
  });
  box.appendChild(bar);
  bar.querySelector('#qp-pause').onclick = async () => {
    try { await reqPost('/api/queue/pause', { paused: !queuePaused }); queuePaused = !queuePaused; renderQueuePanel(box); }
    catch (e) { toast(e.message, 'err'); }
  };
  const af = el(`<button class="btn small ${queueAutoFree ? 'ok' : 'ghost'}" id="qp-af">⏏ 任务间自动释放显存: ${queueAutoFree ? '开' : '关'}</button>`);
  af.onclick = async () => {
    try {
      await reqPost('/api/queue/autofree', { enabled: !queueAutoFree });
      queueAutoFree = !queueAutoFree;
      renderQueuePanel(box);
    } catch (e) { toast(e.message, 'err'); }
  };
  bar.querySelector('#qp-pause').before(af);
  bar.querySelector('#qp-clearwait').onclick = async () => {
    const waiting = pjJobs.filter(j => j.status === 'queued');
    if (!waiting.length) { toast('没有等待中的任务', 'warn'); return; }
    if (!confirm(`删除 ${waiting.length} 个等待中的任务？`)) return;
    for (const j of waiting) { try { await api.cancelJob(j.id); } catch { /* */ } }
    jobs = await api.jobs().catch(() => []);
    renderQueuePanel(box);
  };

  if (!shown.length) box.appendChild(el('<div class="card muted">暂无任务</div>'));
  shown.forEach(j => {
    const dur = durTextLocal(j);
    const tipAttr = j.type === 'render' ? ` data-jobtip="${escHtml(j.id)}"` : '';
    const row = el(`<div class="row card qjob"${tipAttr} style="margin-bottom:8px;padding:10px;gap:10px">
      <span class="status-chip st-${j.status}">${{ queued: '等待中', running: '生成中', done: '完成', failed: '失败', cancelled: '已取消' }[j.status] || j.status}</span>
      <div class="grow" style="min-width:0">
        <div style="font-size: calc(13px * var(--ui-scale, 1));overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${j.title || j.id}</div>
        ${j.status === 'running' ? `<div class="progress" style="margin-top:4px"><div style="width:${Math.round((j.progress || 0) * 100)}%"></div></div>` : ''}
        <div class="muted">${j.stage || ''}${j.error ? ' · ⚠ ' + j.error.slice(0, 100) : ''} ${dur ? '· ⏱ ' + dur : ''}</div>
      </div>
      ${['queued', 'running'].includes(j.status) ? '<button class="btn small warn jcancel">取消</button>' : ''}
      ${j.status === 'failed' ? '<button class="btn small retry">重试</button>' : ''}
      ${['done', 'failed', 'cancelled'].includes(j.status) ? '<button class="btn small ghost danger jdel" title="删除记录">🗑</button>' : ''}
    </div>`);
    row.querySelector('.jcancel')?.addEventListener('click', async () => {
      try { await api.cancelJob(j.id); } catch (e) { toast(e.message, 'err'); }
      jobs = await api.jobs().catch(() => []); renderQueuePanel(box);
    });
    row.querySelector('.retry')?.addEventListener('click', async () => {
      try { await api.retryJob(j.id); } catch (e) { toast(e.message, 'err'); }
      jobs = await api.jobs().catch(() => []); renderQueuePanel(box);
    });
    row.querySelector('.jdel')?.addEventListener('click', () => confirmDeleteJob(j, box));
    box.appendChild(row);
  });
  box.onmousemove = (e) => {
    const row = e.target.closest?.('.qjob[data-jobtip]');
    if (!row) { _hideJobTip(); return; }
    const id = row.dataset.jobtip;
    if (!id || id === _jobTipId) return;
    const job = jobs.find(x => x.id === id);
    if (job) _showJobTip(row, job);
  };
  box.onmouseleave = _hideJobTip;
}

document.addEventListener('scroll', _hideJobTip, true);
window.addEventListener('resize', _hideJobTip);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') _hideJobTip(); });
document.addEventListener('pointerdown', _hideJobTip, true);

// 删除已结束任务的记录（有视频文件时二选一：仅删记录 / 连文件一起删）
function confirmDeleteJob(j, box) {
  const doDel = async (alsoFile) => {
    try {
      const r = await api.deleteRecord(j.id, alsoFile);
      if (!r.ok) { toast(r.error || '删除失败', 'err'); return; }
      toast(alsoFile ? '记录和文件已删除' : '记录已删除（项目片段列表不受影响）', 'ok', 5000);
      jobs = await api.jobs().catch(() => []);
      renderQueuePanel(box);
      if (view === 'project' && pid) renderClips(document.getElementById('pj-clips'));
    } catch (e) { toast(`删除失败: ${e.message}`, 'err'); }
  };
  if (!j.output_path) {
    if (confirm(`删除记录「${j.title || j.id}」？`)) doDel(false);
    return;
  }
  const box2 = el(`<div class="col"><h3>删除「${j.title || j.id}」</h3>
    <div class="col" style="gap:8px;margin-top:10px">
      <button class="btn ghost dm-rec">仅删除记录（保留视频文件）</button>
      <button class="btn danger dm-both">删除记录并删除视频文件</button>
      <button class="btn ghost dm-cancel">取消</button>
    </div></div>`);
  box2.querySelector('.dm-cancel').onclick = () => closeModal();
  box2.querySelector('.dm-rec').onclick = () => { closeModal(); doDel(false); };
  box2.querySelector('.dm-both').onclick = () => { closeModal(); doDel(true); };
  openModal(box2);
}

function durTextLocal(job) {
  const now = Date.now() / 1000;
  const s = (job.ended_at && job.started_at) ? (job.ended_at - job.started_at)
    : (job.started_at && job.status === 'running') ? (now - job.started_at) : null;
  if (s === null || s < 0) return '';
  const total = Math.max(0, Math.round(s));
  return total >= 60 ? `${Math.floor(total / 60)}分${String(total % 60).padStart(2, '0')}秒` : `${s.toFixed(1)}秒`;
}

async function reqPost(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

function overlapFramesOf(c) {
  const n = Number(c?.overlap_frames);
  return Number.isFinite(n) && n > 0 ? n : RELAY_OVERLAP_DEFAULT;
}
function overlapHint(c) {
  const n = overlapFramesOf(c);
  const t = c.overlap_trim || 'none';
  const warn = c.relay_audio_warning ? '⚠ 音频锁定未确认：请试听接缝，必要时重新生成。 ' : '';
  if (t === 'head') return warn + `合并时裁掉前 ${n} 帧（画面+音频）`;
  if (t === 'tail') return warn + `合并时裁掉后 ${n} 帧（画面+音频）`;
  return warn + (c.seamless ? `未选择裁切：将完整保留自带的 ${n} 帧重叠` : '未选择裁切：完整参与合并');
}

// ------------------------------------------------------ clips
function renderClips(holder) {
  if (!holder) return;
  // don't clobber user typing
  if (holder.contains(document.activeElement) &&
      ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
  const pj = jobs.filter(j => j.params?.project_id === pid && j.type === 'render' && j.status === 'done');
  const order = clipsArr();
  const seen = st().seen_jobs ||= [];
  for (const j of pj) {
    if (seen.includes(j.id)) continue;   // 手动移出过的不再自动回来
    if (!order.some(c => c.job_id === j.id)) {
      order.push({ job_id: j.id, output_path: j.output_path, title: j.title, isNew: true,
        trim_start: 0, trim_end: null, transition_in: 'none', transition_seconds: 0.4,
        color_match: true,
        seamless: !!j.params?.seamless,
        overlap_frames: Number(j.params?.overlap_frames) || RELAY_OVERLAP_DEFAULT,
        overlap_trim: j.params?.seamless ? 'head' : 'none',
        overlap_verified: !!j.overlap_verified,
        anchor_audio_locked: !!j.anchor_audio_locked,
        audio_overlap_verified: !!j.audio_overlap_verified,
        audio_overlap_check: j.audio_overlap_check || null,
        relay_audio_warning: j.relay_audio_warning || '',
        group_id: j.params?.group_id || '',
        relay_source_kind: j.relay_source_kind || '',
        relay_source_path: j.relay_source_path || '',
        gen_seconds: (j.ended_at && j.started_at) ? +(j.ended_at - j.started_at).toFixed(1) : null });
      seen.push(j.id);
      saveProject({ clips: order, settings: st() });
    }
  }
  // clips PERSIST across restarts and even if the job record is deleted —
  // only manual 移除 removes them (files stay until user deletes)

  // 数据没变就跳过重建：4 秒轮询会反复调用本函数，无条件 innerHTML=''
  // 会把每个 <video> 缩略图销毁重造、重新加载海报帧 → 缩略图每 4 秒闪一次
  const fmtSecs = (s) => s >= 60
    ? `${Math.floor(s / 60)}分${String(Math.round(s % 60)).padStart(2, '0')}秒`
    : `${s.toFixed(1)}秒`;
  // 生成耗时：优先读片段上持久化的 gen_seconds（任务记录可能已被清理），
  // 旧条目回退查任务记录
  const genDurOf = (c) => {
    if (c.gen_seconds) return fmtSecs(c.gen_seconds);
    const jr = jobs.find(j => j.id === c.job_id);
    return (jr && jr.ended_at && jr.started_at) ? fmtSecs(jr.ended_at - jr.started_at) : '';
  };
  const sig = JSON.stringify(order.map(c =>
    [c.job_id, c.trim_start, c.trim_end, c.transition_in, c.transition_seconds,
     c.overlap_frames, c.overlap_trim || 'none', c.color_match !== false,
     !!c.isNew, !!c.seamless, !!c.overlap_verified, !!c.anchor_audio_locked,
     !!c.audio_overlap_verified, !!c.external, c.title, genDurOf(c)]));
  if (sig === _clipsSig && holder.children.length) return;
  _clipsSig = sig;

  holder.innerHTML = '';
  const moduleRoot = el(`<div class="col module-shell" data-module="clips"><div class="row module-head clips-module-head" style="flex-wrap:wrap">
    <button class="mod-fold" type="button">▾</button><h3 class="grow">剪辑台（${order.length}）— 拖拽/箭头排序</h3>
    <span class="muted" style="align-self:center">合并输出到：</span><div class="col" style="gap:4px">
      <input id="cl-outdir" value="${outdirVal}" style="width:250px">
      <div class="row" style="gap:6px;justify-content:flex-end">
        <button class="btn small ghost" id="cl-openout" title="在资源管理器中打开合并输出的文件夹（不存在会自动创建）">📂 打开合并输出文件夹</button>
        <button class="btn small ghost" id="cl-opengroups" title="在资源管理器中打开本项目各组视频所在文件夹">📂 打开各组视频文件夹</button>
      </div>
    </div><button class="mod-pin" type="button">📍</button></div>
    <div class="row clips-toolbar" style="flex-wrap:wrap;gap:8px;margin-top:6px">
    <div class="muted grow">🔗 新接力片段自带39帧画面+音轨重叠（旧22帧片段保留原值；自动加入时默认裁掉前39帧）。⚠ 若提示音频锁定未确认：视频仍已保留可合并，请试听接缝或重新生成。</div>
      <button class="btn ghost" id="cl-libbtn" type="button" title="从本项目生成/合并的作品视频中选择添加">＋ 从作品库添加</button>
    </div>`);
  holder.appendChild(moduleRoot);
  const outIn = holder.querySelector('#cl-outdir');
  outIn.onchange = () => {
    outdirVal = outIn.value.trim();
    st().merge_outdir = outdirVal;
    saveProject({ settings: st() });
  };
  // 📂 打开合并输出 / 各组视频 所在文件夹
  holder.querySelector('#cl-openout').onclick = async () => {
    const dir = (document.getElementById('cl-outdir').value || '').trim();
    if (!dir) { toast('请先填写合并输出目录', 'warn'); return; }
    try {
      await api.openFolder(dir, true);
      toast('已在资源管理器打开合并输出文件夹', 'ok', 3000);
    } catch (e) { toast(`打开失败: ${e.message}`, 'err'); }
  };
  holder.querySelector('#cl-opengroups').onclick = async () => {
    try {
      await api.openProjectFolder(pid, 'videos');
      toast('已在资源管理器打开各组视频文件夹', 'ok', 3000);
    } catch (e) { toast(`打开失败: ${e.message}`, 'err'); }
  };
  holder.querySelector('#cl-libbtn').onclick = () => openProjectLibraryPicker(order, holder);


  if (!order.length) moduleRoot.appendChild(el('<div class="card muted">还没有生成的视频 — 上方写提示词点「生成视频」，完成后自动出现在这里</div>'));

  const list = el('<div class="col"></div>');
  order.forEach((c, i) => {
    const url = `${mediaUrl(c.output_path)}`;
    // 该片段的生成耗时（来自任务记录的 started_at/ended_at；外部视频无记录不显示）
    const genDur = genDurOf(c);
    const isExternal = !!c.external || /^ext_/.test(String(c.job_id || ''));
    const cTitle = isExternal && !String(c.title || '').includes('外部素材')
      ? `外部素材 · ${c.title || ''}` : (c.title || '');
    const ovn = overlapFramesOf(c);
    const relayLegacy = !!c.seamless && ovn !== RELAY_OVERLAP_DEFAULT;
    const relayAudioWarn = !!c.seamless && !!c.overlap_verified && !!c.anchor_audio_locked && !c.audio_overlap_verified && !relayLegacy;
    const relayBadge = c.audio_overlap_verified ? '音画接力'
      : (relayLegacy ? `旧${ovn}帧尾帧接力` : (relayAudioWarn ? '⚠ 视频锁定·音频待确认' : '尾帧接力'));
    const card = el(`<div class="card row" draggable="true" data-cid="${c.job_id}" style="${c.isNew ? 'border-color:var(--warn)' : ''}">
      <span style="cursor:grab;color:var(--txt2);font-weight:700;min-width:36px">#${i + 1}${c.isNew ? '<span style="color:var(--warn)"> NEW</span>' : ''}</span>
      <video src="${url}#t=0.5" preload="metadata" muted style="width:130px;height:74px;object-fit:cover;border-radius:6px;background:#000;cursor:pointer"></video>
      <div class="col grow" style="gap:4px">
        <div style="font-size: calc(13px * var(--ui-scale, 1))">${escHtml(cTitle)}${isExternal ? ' <span class="external-mark" title="外部导入素材：复制到项目 inbox，可参与裁剪和合并">📥 外部素材</span>' : ''}${c.seamless ? ` <span class="pin" title="${relayLegacy ? `旧${ovn}帧接力片段（升级前生成）：本文件自带${ovn}帧头部重叠，不能按39帧裁切；要使用39帧音画锁定请重新生成。` : (c.overlap_verified ? `输出前${ovn}帧已逐帧验证复现锚片${c.audio_overlap_verified ? '，音轨也已验证锁定' : ''}；本片段自带${ovn}帧头部重叠，请在下方选择是否裁切` : '生成时选择了无缝接力；本片段可能带头部重叠，请在下方确认裁切方式')}">🔗 ${relayBadge}${c.overlap_verified ? ' ✓' : ''}</span>` : ''}${genDur ? ` <span class="muted">⏱ 生成耗时 ${genDur}</span>` : ''}</div>
        <div class="muted relay-clip-hint" style="font-size: calc(12px * var(--ui-scale, 1))">${overlapHint(c)}</div>
        <div class="grid3" style="margin-top:4px">
          <div><label>入点(s)</label><input type="number" step="0.1" min="0" value="${c.trim_start ?? 0}" data-f="trim_start"></div>
          <div><label>出点(s)</label><input type="number" step="0.1" min="0" value="${c.trim_end ?? ''}" data-f="trim_end" placeholder="结尾"></div>
          <div><label>与上段过渡</label><select data-f="transition_in" ${i === 0 ? 'disabled title="第一段前面没有片段"' : ''}>
            ${['none|硬切', 'fade|交叉淡化', 'dissolve|溶解', 'fadeblack|黑场', 'fadewhite|白场', 'wipeleft|左擦除', 'slideleft|左滑', 'smoothleft|平滑左', 'radial|径向'].map(o => {
    const [v, t] = o.split('|');
    return `<option value="${v}" ${(c.transition_in || 'none') === v ? 'selected' : ''}>${t}</option>`;
  }).join('')}</select></div>
        </div>
        <div class="row" style="margin-top:4px;align-items:flex-end;flex-wrap:wrap;gap:12px">
          <div style="width:190px"><label>重叠帧处理（${ovn}帧）</label><select data-f="overlap_trim">
            <option value="none" ${(c.overlap_trim || 'none') === 'none' ? 'selected' : ''}>不裁切（完整保留）</option>
            <option value="head" ${c.overlap_trim === 'head' ? 'selected' : ''}>裁掉前${ovn}帧</option>
            <option value="tail" ${c.overlap_trim === 'tail' ? 'selected' : ''}>裁掉后${ovn}帧</option>
          </select></div>
          <div style="width:120px"><label>过渡时长(s)</label>
            <input type="number" step="0.1" min="0" max="2" value="${c.transition_seconds ?? 0.4}" data-f="transition_seconds"></div>
          <label style="display:flex;gap:6px;align-items:center;margin-bottom:6px"
            title="${i === 0 ? '第一段是后续片段的衔接色调基准' : '取上一段保留画面的最后39帧与本段裁切后的开头39帧对齐色调；只做小幅校正，不再用首段整片均值拉扯'}">
            <input type="checkbox" data-f="color_match" ${c.color_match !== false ? 'checked' : ''} ${i === 0 ? 'disabled' : ''}>
            ${i === 0 ? '首段（衔接色调基准）' : '自动匹配上一段结尾色调（最后39帧）'}</label>
        </div>
      </div>
      <div class="col" style="gap:6px">
        <button class="btn small ghost up" title="上移">↑</button>
        <button class="btn small ghost down" title="下移">↓</button>
        <button class="btn small ghost danger rm" title="移出列表（不删文件）">移出</button>
      </div>
    </div>`);
    card.querySelectorAll('input,select').forEach(inp => {
      inp.onchange = () => {
        const f = inp.dataset.f;
        c[f] = f === 'color_match' ? inp.checked
          : (f === 'trim_start' || f === 'transition_seconds') ? (parseFloat(inp.value) || 0)
          : f === 'trim_end' ? (inp.value === '' ? null : parseFloat(inp.value))
          : inp.value;
        c.isNew = false;
        saveProject({ clips: order });
        const hint = card.querySelector('.relay-clip-hint');
        if (hint) hint.textContent = overlapHint(c);
      };
    });
    const mv = card.querySelector('video');
    mv.onclick = () => openModal(el(`<div class="col"><h3>${c.title}</h3><video class="small-vid" src="${url}" controls autoplay></video></div>`));
    card.querySelector('.up').onclick = () => { if (i > 0) { [order[i - 1], order[i]] = [order[i], order[i - 1]]; saveProject({ clips: order }); renderClips(holder); } };
    card.querySelector('.down').onclick = () => { if (i < order.length - 1) { [order[i + 1], order[i]] = [order[i], order[i + 1]]; saveProject({ clips: order }); renderClips(holder); } };
    card.querySelector('.rm').onclick = () => {
      order.splice(i, 1);
      if (c.job_id && !String(c.job_id).startsWith('ext_')) {
        const seen = st().seen_jobs ||= [];
        if (!seen.includes(c.job_id)) seen.push(c.job_id);
      }
      saveProject({ clips: order, settings: st() });
      renderClips(holder);
    };
    card.addEventListener('dragstart', () => { dragId = c.job_id; });
    card.addEventListener('dragover', (e) => e.preventDefault());
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = order.findIndex(x => x.job_id === dragId);
      if (from >= 0 && from !== i) {
        const [m] = order.splice(from, 1);
        order.splice(i, 0, m);
        saveProject({ clips: order });
        renderClips(holder);
      }
    });
    list.appendChild(card);
  });
  moduleRoot.appendChild(list);

  const btn = el('<button class="btn ok merge-cta">🎬 合并输出（MP4）</button>');
  btn.onclick = async () => {
    if (order.length < 2) { toast('至少需要两段视频', 'warn'); return; }
    const outdir = outIn.value.trim();
    if (!outdir) { toast('请填写输出目录（将自动创建）', 'warn'); return; }
    outdirVal = outdir;
    st().merge_outdir = outdir;
    saveProject({ clips: order, settings: st() });
    await flushSave();
    if (_saveState === 'error') { toast('当前设置尚未保存，已取消提交合并', 'err', 7000); return; }
    try {
      const mj = await api.createJob({
        type: 'merge', title: `${proj.name} · 合并输出`,
        params: {
          clips: order.map(c => ({
            path: c.output_path, trim_start: c.trim_start || 0, trim_end: c.trim_end ?? null,
            color_match: c.color_match !== false, transition_in: c.transition_in || 'none',
            transition_seconds: c.transition_seconds ?? 0.4,
            seamless: !!c.seamless,
            overlap_frames: overlapFramesOf(c),
            overlap_trim: c.overlap_trim || 'none',
          })),
          edit: { color_match_strength: clipStrength,
                  color_match_base: 0,
                  color_match_mode: 'seam',
                  audio_mode: clipAudio },
          output_dir: outdir, project_id: pid,
        },
      });
      jobs.unshift(mj);
      toast(`合并任务已排队 → ${outdir}`, 'ok', 6000);
      renderMergedProgress();
      setTimeout(() => refreshMergedResults(true), 800);
    } catch (e) { toast(`提交失败: ${e.message}`, 'err'); }
  };
  moduleRoot.appendChild(btn);
  moduleRoot.appendChild(el('<div class="muted" style="clear:both">重叠帧按帧号精确裁切（画面、音频同步）；未选择裁切则完整进入合并。自动色调匹配比较上段保留画面的最后39帧与本段裁切后的开头39帧。要真正无缝：上一段保留到结尾，下一段选择「裁掉前39帧」并用硬切。新接力锚片锁定39帧画面+39帧音轨；旧22帧片段仍按其原重叠帧数处理。输出固定 MP4。</div>'));
  wireModule(moduleRoot);
}

// ------------------------------------------------------ project work library
function _workSecondsLabel(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const total = Math.round(n);
  if (total >= 60) return `${Math.floor(total / 60)}分${String(total % 60).padStart(2, '0')}秒`;
  return `${n.toFixed(2)}s`;
}
function _workJobForPath(allJobs, path) {
  return (allJobs || []).find(j => j.status === 'done' && j.output_path && _samePath(j.output_path, path)) || null;
}
function _workKindLabel(item, job) {
  if (job?.type === 'merge' || item?.kind === 'merged') return '合并成片';
  if (job?.type === 'upscale') return '超分结果';
  return '生成视频';
}
function _schedPresetLabel(key) {
  return ({
    simple: 'simple（均匀衰减）',
    simple_shift6: 'Simple Shift6 (shift=6; steps=8)',
    karras: 'karras（ρ=7）',
    exponential: 'exponential（指数）',
    beta57: 'beta57（ComfyUI：α0.5 / β0.7）',
    beta: 'beta（β 0.6/0.6）',
    h3_progressive_v2: 'H3 渐进 V2（15 步 / er_sde / CFG 1）',
    custom_knots: '自定义采样曲线',
  })[key] || key || '未记录';
}
function _inferKnotsPreset(knots, steps, shift = '12/3') {
  if (!knots) return '';
  for (const key of ['simple_shift6', 'beta57', 'beta', 'h3_progressive_v2', 'simple', 'karras', 'exponential']) {
    try { if (String(computeKnots(key, steps, shift)) === String(knots).trim()) return key; } catch { /* keep checking */ }
  }
  return '';
}
function _workParamsText(item, job, info) {
  const p = job?.params || {};
  const gm = p.generation_meta || {};
  const lines = [];
  lines.push('【作品信息】');
  lines.push(`标题：${item.title || item.name}`);
  lines.push(`类型：${_workKindLabel(item, job)}`);
  lines.push(`文件名：${item.name || _fileNameOf(item.path)}`);
  lines.push(`文件路径：${item.path}`);
  lines.push(`文件大小：${_fmtBytes(item.size)}`);
  if (info) {
    lines.push(`视频时长：${_workSecondsLabel(info.duration)}（${Number(info.duration || 0).toFixed(3)} 秒）`);
    lines.push(`帧率：${(Number(info.fps) || 0).toFixed(2).replace(/\.00$/, '')} fps`);
    lines.push(`分辨率：${info.width}×${info.height}`);
    lines.push(`视频帧数：${info.frames ?? '—'}`);
    lines.push(`音频：${info.has_audio ? `有${info.audio_rate ? `（${info.audio_rate}Hz）` : ''}` : '无'}`);
  } else {
    lines.push('视频信息：未能读取'); 
  }
  if (job) {
    lines.push(`生成耗时：${durTextLocal(job) || '未记录'}`);
    lines.push(`生成时间：${job.started_at ? new Date(job.started_at * 1000).toLocaleString('zh-CN', { hour12: false }) : '未记录'}`);
    lines.push(`任务 ID：${job.id}`);
    lines.push('');
    if (job.type === 'render') {
      lines.push('【模型】');
      lines.push(`主模型：${p.checkpoint_path ? _fileNameOf(p.checkpoint_path) : '未记录'}`);
      if (p.checkpoint_path) lines.push(`主模型路径：${p.checkpoint_path}`);
      const accel = gm.accel_lora;
      lines.push(`加速 LoRA：${accel?.path ? `${_fileNameOf(accel.path)} × ${accel.strength ?? 1}（${accel.mode || 'branch'}）` : '该历史任务未保存快照'}`);
      if (Array.isArray(gm.other_loras) && gm.other_loras.length) {
        lines.push('其它 LoRA：');
        gm.other_loras.forEach((l, i) => lines.push(`  ${i + 1}. ${_fileNameOf(l.path)} × ${l.strength ?? 1}（${l.mode || 'branch'}）`));
      } else {
        lines.push(`其它 LoRA：${Array.isArray(gm.other_loras) ? '未使用' : '该历史任务未保存快照'}`);
      }
      lines.push('');
      lines.push('【采样与生成】');
      lines.push(`采样器：${p.sampler ?? '未记录'}`);
      lines.push(`步数：${p.steps ?? '未记录'}`);
      const inferredPreset = p.knots ? _inferKnotsPreset(p.knots, p.steps, gm.scheduler) : '';
      const preset = gm.scheduler_preset || inferredPreset;
      const shiftLabel = SCHED_OPTS.find(o => o.v === gm.scheduler)?.t || gm.scheduler || '';
      if (preset === 'custom_knots') {
        lines.push('调度器预设：未使用（已启用自定义采样曲线）');
        lines.push(`自定义采样曲线（sigma 序列）：${p.knots}`);
        if (gm.scheduler) lines.push(`Shift 预设：${shiftLabel}（自定义 Sigma 下用于音频映射，不重算视频 sigma）`);
      } else if (preset) {
        lines.push(`调度器预设：${_schedPresetLabel(preset)}${gm.scheduler_preset ? '' : '（由 knots 识别）'}`);
        if (['simple', 'karras', 'exponential', 'beta57', 'beta'].includes(preset)) {
          const expectedKnots = computeKnots(preset, p.steps || 0, gm.scheduler);
          if (expectedKnots && String(expectedKnots) !== String(p.knots).trim()) {
            lines.push(`Shift 预设：${shiftLabel}（已保存；这个旧任务未使用它，曲线与 ComfyUI ${preset} 不等价）`);
            lines.push('说明：这个旧任务使用的是修复前未叠加 Shift 的预设曲线，新任务已修正；需要重跑才能得到修正结果。');
          } else {
            lines.push(`Shift 预设：${shiftLabel}（${preset} 按视频 shift 值换算时使用）`);
            lines.push(`说明：${preset} 按 Shift 视频值换算；这里的 knots 是真正发给 Tela 的 sigma 序列。`);
          }
        } else {
          if (gm.scheduler) lines.push(`Shift 预设：${shiftLabel}（已被调度器预设覆盖，本次未使用）`);
          else lines.push('Shift 预设：本次已被调度器预设覆盖，未用于采样（旧任务未单独保存被覆盖的 Shift 值）');
          lines.push('说明：调度器预设会覆盖 Shift；这里的 knots 是真正发给 Tela 的 sigma 序列。');
        }
        lines.push(`等效 knots（sigma 序列）：${p.knots}`);
      } else if (p.knots) {
        lines.push('调度器预设：未识别（任务直接使用下面的自定义 knots）');
        lines.push(`等效 knots（sigma 序列）：${p.knots}`);
      } else if (p.shift) {
        lines.push(`Shift 预设（实际提交）：${shiftLabel || p.shift}`);
        lines.push(`Shift 值：${p.shift}`);
      }
      if (p.cfg !== undefined || gm.cfg !== undefined) lines.push(`CFG：${p.cfg ?? gm.cfg ?? '未指定'}`);
      lines.push(`Seed 请求：${p.seed ?? '未记录'}`);
      if (Number(job.seed_used) > 0) lines.push(`Seed 实际：${job.seed_used}`);
      else if (Number(p.seed) > 0) lines.push(`Seed 实际：${p.seed}`);
      else lines.push('Seed 实际：未记录（旧任务随机种子）');
      lines.push(`提交帧数：${p.frames ?? '未记录'}`);
      if (p.net_frames !== undefined) lines.push(`裁重叠前有效帧数：${p.net_frames}`);
      lines.push(`输出分辨率：${p.size ?? '未记录'}`);
      const ratio = gm.ratio || nearestRatioKey(p.size || `${info?.width || ''}x${info?.height || ''}`);
      lines.push(`画面比例：${ratio || '未记录'}${gm.ratio ? '' : '（按分辨率推断）'}`);
      lines.push(`音频模式：${p.audio ?? '未记录'}`);
      if (p.overlap_frames) lines.push(`无缝接力重叠：${p.overlap_frames} 帧`);
      if (p.extend) lines.push(`Extend：${Array.isArray(p.extend) ? p.extend.join(' ; ') : p.extend}`);
      lines.push('');
      lines.push('【提示词】');
      lines.push(p.prompt || '（空）');
      lines.push('');
      lines.push('【负面提示词】');
      lines.push(p.prompt_neg || '（空）');
      lines.push('');
      lines.push('【参考素材】');
      if (Array.isArray(p.refs) && p.refs.length) {
        p.refs.forEach((r, i) => {
          const extras = [];
          if (r.size_mod) extras.push(`size_mod=${r.size_mod}`);
          if (r.pin !== undefined && r.pin !== null) extras.push(`pin=${r.pin}`);
          if (r.weight !== undefined && r.weight !== null) extras.push(`weight=${r.weight}`);
          if (r.prompt_only) extras.push('prompt_only');
          lines.push(`${i + 1}. ${_fileNameOf(r.path)}${extras.length ? `  [${extras.join(', ')}]` : ''}`);
          lines.push(`   ${r.path}`);
        });
      } else {
        lines.push('（无）');
      }
    } else {
      lines.push(`【任务类型】${_workKindLabel(item, job)}`);
      lines.push('这是合并任务，没有单独的模型、采样器和提示词；完整剪辑/合并参数见下方 JSON。');
    }
    lines.push('');
    lines.push('【完整任务参数 JSON】');
    lines.push(JSON.stringify(job, null, 2));
  } else {
    lines.push('生成耗时：未记录（任务记录可能已经清理）');
    lines.push('');
    lines.push('没有找到这个作品的生成任务记录，无法还原当时的模型、提示词、种子等参数。只能显示上面的文件信息。');
  }
  return lines.join('\n');
}
async function _copyPlainText(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* try fallback */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}
function _showWorkParams(item, job, info) {
  document.querySelector('.lib-detail-overlay')?.remove();
  const text = _workParamsText(item, job, info);
  const overlay = el(`<div class="lib-detail-overlay" role="dialog" aria-modal="true" aria-label="作品参数">
    <div class="lib-detail card col">
      <div class="row lib-detail-head">
        <h3 class="grow">📋 作品参数</h3>
        <button class="btn small ghost lib-detail-copy" type="button">复制全部</button>
        <button class="lib-x lib-detail-x" type="button" title="关闭">✕</button>
      </div>
      <div class="muted">这是该作品对应的生成任务快照。下面的文字可以拖选，也可以点「复制全部」。</div>
      <pre class="lib-detail-pre" tabindex="0"></pre>
    </div>
  </div>`);
  const pre = overlay.querySelector('.lib-detail-pre');
  pre.textContent = text;
  const close = () => { document.removeEventListener('keydown', onEsc, true); overlay.remove(); };
  const onEsc = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  };
  document.addEventListener('keydown', onEsc, true);
  overlay.onclick = (e) => { if (e.target === overlay) close(); };
  overlay.querySelector('.lib-detail-x').onclick = close;
  const copyBtn = overlay.querySelector('.lib-detail-copy');
  copyBtn.onclick = async () => {
    const ok = await _copyPlainText(text);
    if (ok) {
      copyBtn.textContent = '✓ 已复制';
      toast('作品参数已复制到剪贴板', 'ok', 2600);
    } else {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(pre);
      sel.removeAllRanges(); sel.addRange(range);
      toast('已选中全部参数，请按 Ctrl+C 复制', 'warn', 4500);
    }
  };
  document.body.appendChild(overlay);
  pre.focus();
}

function _openLibraryVideoPreview(item, url, sourceVideo) {
  const prev = document.querySelector('.lib-viewer-overlay');
  if (prev) {
    if (typeof prev.__cccClose === 'function') prev.__cccClose();
    else prev.remove();
  }
  if (sourceVideo) { try { sourceVideo.pause(); } catch { /* */ } }
  const title = item?.title || item?.name || '视频预览';
  const overlay = el(`<div class="lib-viewer-overlay" role="dialog" aria-modal="true" aria-label="视频预览">
    <div class="lib-viewer">
      <div class="lib-viewer-head">
        <div class="lib-viewer-title" title="${escHtml(item?.path || title)}">${escHtml(title)}</div>
        <button class="btn small ghost lib-viewer-close" type="button" title="关闭预览，返回作品库">✕ 返回作品库</button>
      </div>
      <div class="lib-viewer-stage">
        <video class="lib-viewer-video" src="${escHtml(url)}" preload="auto" playsinline tabindex="0"></video>
        <div class="lib-viewer-state" aria-live="polite">点击视频播放 / 暂停</div>
      </div>
      <div class="lib-viewer-controls">
        <button class="btn small ghost lib-viewer-play" type="button">▶ 播放</button>
        <span class="lib-viewer-time">0:00 / 0:00</span>
        <input class="lib-viewer-range" type="range" min="0" max="1000" value="0" aria-label="播放进度">
        <button class="btn small ghost lib-viewer-fullscreen" type="button" title="全屏预览">⛶ 全屏</button>
      </div>
    </div>
  </div>`);
  const viewer = overlay.querySelector('.lib-viewer');
  const video = overlay.querySelector('.lib-viewer-video');
  const stateLabel = overlay.querySelector('.lib-viewer-state');
  const playBtn = overlay.querySelector('.lib-viewer-play');
  const timeLabel = overlay.querySelector('.lib-viewer-time');
  const range = overlay.querySelector('.lib-viewer-range');
  const fullBtn = overlay.querySelector('.lib-viewer-fullscreen');
  let closed = false;

  const fmt = (t) => Number.isFinite(t) && t >= 0 ? _fmtDuration(t) : '0:00';
  const isPlaying = () => !video.paused && !video.ended;
  const syncState = () => {
    playBtn.textContent = isPlaying() ? '⏸ 暂停' : (video.ended ? '↻ 重播' : '▶ 播放');
    stateLabel.textContent = video.ended ? '点击重播' : '点击视频播放 / 暂停';
    stateLabel.style.opacity = isPlaying() ? '0' : '1';
  };
  const syncTime = () => {
    const dur = Number.isFinite(video.duration) ? video.duration : 0;
    timeLabel.textContent = `${fmt(video.currentTime)} / ${fmt(dur)}`;
    if (dur > 0) range.value = String(Math.round((video.currentTime / dur) * 1000));
  };
  const togglePlay = async () => {
    if (video.ended) video.currentTime = 0;
    try {
      if (video.paused || video.ended) await video.play();
      else video.pause();
    } catch { /* autoplay policies: leave the play button usable */ }
    syncState();
  };
  const onFsChange = () => {
    if (!viewer.isConnected) return;
    fullBtn.textContent = document.fullscreenElement === viewer ? '⛶ 退出全屏' : '⛶ 全屏';
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === viewer) {
        await document.exitFullscreen();
      } else if (viewer.requestFullscreen) {
        await viewer.requestFullscreen();
      } else {
        toast('当前浏览器不支持全屏', 'warn', 4000);
      }
    } catch (e) { toast(`全屏失败: ${e.message || e}`, 'warn', 5000); }
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && document.fullscreenElement !== viewer) {
      e.preventDefault(); e.stopPropagation();
      close();
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('fullscreenchange', onFsChange);
    if (document.fullscreenElement === viewer) {
      try { const p = document.exitFullscreen(); if (p?.catch) p.catch(() => {}); } catch { /* */ }
    }
    try { video.pause(); } catch { /* */ }
    overlay.remove();
    if (sourceVideo) { try { sourceVideo.currentTime = 0.5; } catch { /* */ } }
  };
  overlay.__cccClose = close;
  overlay.onclick = (e) => { if (e.target === overlay) close(); };
  overlay.querySelector('.lib-viewer-close').onclick = close;
  playBtn.onclick = (e) => { e.stopPropagation(); togglePlay(); };
  video.onclick = togglePlay;
  fullBtn.onclick = (e) => { e.stopPropagation(); toggleFullscreen(); };
  range.oninput = () => {
    if (Number.isFinite(video.duration) && video.duration > 0) {
      video.currentTime = (Number(range.value) / 1000) * video.duration;
    }
  };
  for (const evName of ['play', 'pause', 'ended', 'timeupdate', 'loadedmetadata', 'durationchange']) {
    video.addEventListener(evName, () => { syncState(); syncTime(); });
  }
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('fullscreenchange', onFsChange);
  document.body.appendChild(overlay);
  video.focus();
  syncState();
  syncTime();
  const p = video.play();
  if (p?.catch) p.catch(() => { syncState(); });
}

function _samePath(a, b) {
  return String(a || '').replace(/\\/g, '/').toLowerCase() ===
         String(b || '').replace(/\\/g, '/').toLowerCase();
}

async function openProjectLibraryPicker(order, holder) {
  let items;
  try { items = (await api.projectWorks(pid)).items || []; }
  catch (e) { toast(`读取项目作品库失败: ${e.message}`, 'err', 6000); return; }
  let allJobs = [];
  try { allJobs = await api.jobs(); jobs = allJobs; }
  catch { allJobs = jobs || []; }
  const box = el(`<div class="lib-picker col">
    <div class="lib-head row">
      <div class="grow"><h3>从作品库选择</h3>
        <div class="muted">这里是本项目生成和合并的作品。悬停缩略图自动播放，移开停止；点击缩略图可放大预览，支持点击播放/暂停与右下角全屏，关闭预览会回到这里。每个作品可分别送剪辑台、超分、查看参数或打开文件夹；送剪辑台后会继续停留在这里，方便连续选择多个，最后自己点 ✕ 关闭。</div></div>
      <button class="btn small ghost lib-extbtn" type="button" title="把电脑里的其它视频复制一份导入本项目，并标记为外部素材">📎 加入外部视频</button>
      <input class="lib-extfile" type="file" accept="video/*" multiple style="display:none">
      <button class="lib-x" type="button" title="关闭">✕</button>
    </div>
    <div class="lib-count muted"></div>
    <div class="lib-grid"></div></div>`);
  const grid = box.querySelector('.lib-grid');
  const countEl = box.querySelector('.lib-count');
  const updateCount = () => {
    countEl.textContent = `${items.length} 个项目作品 · 剪辑台当前 ${order.length} 条 · 点「送剪辑台」后不会自动关窗`;
  };
  updateCount();
  if (!items.length) {
    grid.appendChild(el(`<div class="lib-empty muted">作品库还是空的。<br>先生成或合并一个视频，它会自动出现在这里；也可以点右上角「加入外部视频」。</div>`));
  }
  for (const item of items) {
    const already = order.some(c => _samePath(c.output_path, item.path));
    const url = item.url || mediaUrl(item.path);
    const kindText = item.kind === 'merged' ? '合并成片' : '生成视频';
    const job = _workJobForPath(allJobs, item.path);
    const elapsed = job ? durTextLocal(job) : '';
    const it = el(`<div class="lib-item${already ? ' in-list' : ''}">
      <div class="lib-thumb">
        <video src="${escHtml(url)}#t=0.5" preload="metadata" muted loop playsinline></video>
        <span class="lib-kind ${item.kind === 'merged' ? 'merged' : 'generated'}">${kindText}</span>
        <span class="lib-added" ${already ? '' : 'hidden'}>已在列表</span>
      </div>
      <div class="lib-info">
        <div class="lib-title" title="${escHtml(item.title || item.name)}">${escHtml(item.title || item.name)}</div>
        <div class="lib-file" title="${escHtml(item.path)}">${escHtml(item.name)}</div>
        <div class="lib-metrics"><span title="文件大小">💾 ${_fmtBytes(item.size)}</span><span data-lib-tech>正在读取时长/分辨率…</span></div>
        <div class="lib-elapsed">⏱ ${job ? `生成耗时 ${escHtml(elapsed || '未记录')}` : '生成耗时：任务记录已清理'}</div>
        <div class="lib-actions">
          <button class="btn small ghost lib-act-add" type="button" ${already ? 'disabled' : ''}>${already ? '✓ 已在剪辑台' : '送剪辑台'}</button>
          <button class="btn small ghost lib-act-up" type="button" title="把该作品带到超分对比，保留在窗口里等待选择引擎和开始超分">超分</button>
          <button class="btn small ghost lib-act-params" type="button" title="查看该作品生成时所用的模型、采样、提示词、时长、分辨率与种子；可复制">参数</button>
          <button class="btn small ghost lib-act-folder" type="button" title="打开该作品所在的文件夹">📁</button>
        </div>
      </div>
    </div>`);
    const video = it.querySelector('video');
    const play = () => {
      try {
        video.currentTime = 0;
        const p = video.play();
        if (p && p.catch) p.catch(() => { /* headless/autoplay policy */ });
      } catch { /* */ }
    };
    const stop = () => {
      try { video.pause(); video.currentTime = 0.5; } catch { /* */ }
    };
    it.onmouseenter = play; it.onmouseleave = stop;
    const thumb = it.querySelector('.lib-thumb');
    thumb.tabIndex = 0;
    thumb.setAttribute('role', 'button');
    thumb.setAttribute('aria-label', `放大预览：${item.title || item.name}`);
    thumb.title = '点击放大预览';
    const openPreview = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      stop();
      _openLibraryVideoPreview(item, url, video);
    };
    thumb.onclick = openPreview;
    thumb.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') openPreview(e);
    };

    let workInfo = null;
    let workInfoPromise = null;
    const infoPromise = api.probeVideo(item.path)
      .then(info => {
        workInfo = info;
        const tech = it.querySelector('[data-lib-tech]');
        if (tech && it.isConnected) {
          const fps = Number(info.fps) || 0;
          const fpsText = fps ? `${fps.toFixed(2).replace(/\.00$/, '')} fps` : 'fps未知';
          tech.textContent = `时长 ${_workSecondsLabel(info.duration)} · ${fpsText} · ${info.width}×${info.height} · ${info.frames ?? '—'}帧`;
          tech.title = `视频时长 ${Number(info.duration || 0).toFixed(3)} 秒 · ${fpsText} · 分辨率 ${info.width}×${info.height} · ${info.frames ?? '—'}帧`;
        }
        return info;
      })
      .catch(() => {
        const tech = it.querySelector('[data-lib-tech]');
        if (tech) tech.textContent = '时长/分辨率读取失败';
        return null;
      });
    workInfoPromise = infoPromise;

    let sent = already;
    const addBtn = it.querySelector('.lib-act-add');
    addBtn.onclick = (e) => {
      e.stopPropagation();
      if (sent) return;
      const current = jobs.find(j => j.output_path && _samePath(j.output_path, item.path));
      order.push({
        job_id: current?.id || job?.id || ('lib_' + item.name),
        output_path: item.path, title: item.title || item.name, isNew: true,
        trim_start: 0, trim_end: null, transition_in: 'none', transition_seconds: 0.4,
        color_match: true, overlap_frames: Number(current?.params?.overlap_frames || job?.params?.overlap_frames) || RELAY_OVERLAP_DEFAULT,
        overlap_trim: 'none', external: false,
      });
      sent = true;
      saveProject({ clips: order });
      renderClips(holder);
      it.classList.add('in-list');
      const added = it.querySelector('.lib-added');
      if (added) { added.hidden = false; added.textContent = '已发送'; }
      addBtn.disabled = true;
      addBtn.textContent = '✓ 已发送';
      updateCount();
      toast(`已送到剪辑台：${item.title || item.name}（窗口保持打开，可继续选其它作品）`, 'ok', 3300);
    };
    it.querySelector('.lib-act-up').onclick = async (e) => {
      e.stopPropagation();
      closeModal();
      try {
        await openUpscaleModal(item.path);
        toast(`已把「${item.title || item.name}」带入超分对比，请选择引擎后点「开始超分」`, 'ok', 4200);
      } catch (err) {
        toast(`打开超分对比失败: ${err.message}`, 'err', 6000);
      }
    };
    it.querySelector('.lib-act-params').onclick = async (e) => {
      e.stopPropagation();
      const info = workInfo || (workInfoPromise ? await workInfoPromise.catch(() => null) : null);
      _showWorkParams(item, job, info);
    };
    it.querySelector('.lib-act-folder').onclick = async (e) => {
      e.stopPropagation();
      try {
        await api.openFolder(_folderOfFile(item.path), false);
        toast('已在资源管理器打开该作品所在文件夹', 'ok', 2600);
      } catch (err) { toast(`打开文件夹失败: ${err.message}`, 'err', 5500); }
    };
    grid.appendChild(it);
  }
  box.querySelector('.lib-x').onclick = closeModal;
  const extBtn = box.querySelector('.lib-extbtn');
  const extFile = box.querySelector('.lib-extfile');
  extBtn.onclick = () => extFile.click();
  extFile.onchange = async () => {
    const files = [...extFile.files];
    if (!files.length) return;
    extBtn.disabled = true;
    extBtn.textContent = '导入中…';
    let added = 0;
    for (const f of files) {
      try {
        const up = await api.upload(f, pid, 'clip');
        if (order.some(c => _samePath(c.output_path, up.path))) continue;
        order.push({
          job_id: 'ext_' + up.name, output_path: up.path,
          title: `外部素材 · ${f.name}`, external: true, isNew: true,
          trim_start: 0, trim_end: null, transition_in: 'none', transition_seconds: 0.4,
          color_match: true, overlap_frames: RELAY_OVERLAP_DEFAULT, overlap_trim: 'none',
        });
        added += 1;
      } catch (e) { toast(`外部素材 ${f.name} 导入失败: ${e.message}`, 'err', 6000); }
    }
    extFile.value = '';
    if (added) {
      saveProject({ clips: order });
      renderClips(holder);
      closeModal();
      toast(`已导入 ${added} 个外部素材（已复制到本项目并标记「📥 外部素材」）`, 'ok', 6000);
    } else {
      extBtn.disabled = false;
      extBtn.textContent = '📎 加入外部视频';
    }
  };
  openModal(box);
}

// ------------------------------------------------------ merged results / player
function _fmtBytes(n) {
  n = Number(n) || 0;
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
function _fmtDateTime(sec) {
  if (!sec) return '—';
  return new Date(sec * 1000).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}
function _fmtDuration(sec) {
  if (!Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
function _activeMergeJob() {
  return jobs.find(j => j.type === 'merge' && j.params?.project_id === pid &&
    ['queued', 'running', 'postprocess'].includes(j.status));
}
function renderMergedProgress() {
  const box = document.getElementById('merged-progress');
  if (!box) return;
  const j = _activeMergeJob();
  if (!j) { box.style.display = 'none'; box.innerHTML = ''; return; }
  const pct = Math.max(0, Math.min(100, Math.round((Number(j.progress) || 0) * 100)));
  box.style.display = 'block';
  box.innerHTML = `<div class="merged-progress-head"><span class="spin"></span>
    <b>${j.status === 'queued' ? '合并任务排队中…' : '正在合并成片…'}</b>
    <span class="merged-progress-pct">${pct}%</span>
    <span class="muted grow">${j.stage || ''}</span></div>
    <div class="progress merged-progress-bar"><div style="width:${j.status === 'queued' ? 2 : pct}%"></div></div>`;
}
function renderMergedResults(holder) {
  if (!holder) return;
  const sel = mergedItems.find(x => x.name === mergedSelected) || mergedItems[0] || null;
  const total = mergedItems.length;
  let body = '';
  if (!sel) {
    body = `<div class="merged-empty">
      <div class="merged-empty-icon">🎞️</div>
      <b>还没有合并成片</b>
      <div class="muted">设置好片段顺序与「重叠帧处理」后，点击上方的「合并输出（MP4）」。<br>合并完成后会自动在这里出现播放器，不用再打开文件夹。</div>
    </div>`;
  } else {
    const playable = !!(sel.playable && sel.url);
    const player = playable
      ? `<video class="merged-video" controls preload="metadata" playsinline src="${sel.url}"></video>`
      : `<div class="merged-unplayable"><div>🎬</div><b>该成片位于自定义目录，浏览器无法直接播放</b>
          <span class="muted">请使用上方「打开合并输出文件夹」播放，或把输出目录设回项目内的 merged。</span></div>`;
    const history = total > 1 ? `<div class="merged-history-wrap">
      <div class="merged-history-head"><span>历史成片</span><span class="muted">共 ${total} 个 · 点击切换</span></div>
      <div class="merged-history">
        ${mergedItems.map((x, i) => `<button class="mhi ${x.name === sel.name ? 'active' : ''}" data-name="${x.name}">
          <div class="mhi-top"><span class="mhi-no">${i === 0 ? '最新' : `#${total - i}`}</span><span class="mhi-size">${_fmtBytes(x.size)}</span></div>
          <div class="mhi-name" title="${x.name}">${x.name.replace(/^merge_\d+_/, '').replace(/\.mp4$/i, '')}</div>
          <div class="mhi-time">${_fmtDateTime(x.mtime)}</div>
        </button>`).join('')}
      </div></div>` : '';
    body = `<div class="merged-hero">
      <div class="merged-stage">${player}</div>
      <aside class="merged-side">
        <div class="merged-now-label">当前展示</div>
        <div class="merged-now-name" title="${sel.name}">${sel.name}</div>
        <div class="merged-facts">
          <div><span>生成时间</span><b>${_fmtDateTime(sel.mtime)}</b></div>
          <div><span>文件大小</span><b>${_fmtBytes(sel.size)}</b></div>
          <div><span>视频时长</span><b data-merged-duration>—</b></div>
        </div>
        <div class="merged-actions">
          ${playable ? `<a class="btn ok small" href="${sel.url}" download="${sel.name}">⬇ 下载 MP4</a>` : ''}
          <button class="btn small ghost merged-copy">复制路径</button>
        </div>
        <div class="muted merged-tip">切换左侧「重叠帧处理」后重新合并，完成后会自动切到最新成片。</div>
      </aside>
    </div>${history}`;
  }
  const panel = el(`<section class="merged-panel module-shell" data-module="merged">
    <div class="merged-head module-head">
      <button class="mod-fold" type="button">▾</button>
      <div><div class="merged-eyebrow">FINAL OUTPUT</div>
        <h3>🎬 合并成片（${total}）</h3>
        <div class="muted">在这里直接预览、切换历史成片和下载；无需再打开输出文件夹。</div></div>
      <div class="row" style="margin-left:auto;gap:6px">
        <button class="btn small ghost merged-refresh">↻ 刷新成片</button>
        <button class="mod-pin" type="button">📍</button></div>
    </div>
    <div id="merged-progress" class="merged-progress" style="display:none"></div>
    ${body}
  </section>`);
  holder.innerHTML = '';
  holder.appendChild(panel);
  wireModule(panel);
  panel.querySelector('.merged-refresh').onclick = async () => {
    await refreshMergedResults(true);
    toast('合并成片列表已刷新', 'ok', 2200);
  };
  panel.querySelectorAll('.mhi').forEach(btn => {
    btn.onclick = () => {
      mergedSelected = btn.dataset.name || '';
      renderMergedResults(holder);
    };
  });
  const cp = panel.querySelector('.merged-copy');
  if (cp && sel) {
    cp.onclick = async () => {
      try {
        await navigator.clipboard.writeText(sel.path || '');
        toast('成片路径已复制', 'ok', 2500);
      } catch {
        prompt('成片路径：', sel.path || '');
      }
    };
  }
  const video = panel.querySelector('.merged-video');
  if (video) {
    video.onloadedmetadata = () => {
      const dur = panel.querySelector('[data-merged-duration]');
      if (dur) dur.textContent = _fmtDuration(video.duration);
    };
  }
  renderMergedProgress();
}
async function refreshMergedResults(force = false) {
  const holder = document.getElementById('pj-merged');
  if (!holder || !pid) return;
  const wantPid = pid;
  let data;
  try { data = await api.projectMerged(wantPid); }
  catch (e) {
    if (force) toast(`读取合并成片失败: ${e.message}`, 'warn', 5000);
    return;
  }
  if (pid !== wantPid) return;
  const items = data.items || [];
  const sig = JSON.stringify(items.map(x => [x.name, x.mtime, x.size, x.url]));
  if (!force && sig === _mergedSig && holder.firstElementChild) {
    renderMergedProgress();
    return;
  }
  mergedItems = items;
  _mergedSig = sig;
  const top = items[0]?.name || '';
  if (top !== _mergedTop) {
    _mergedTop = top;
    mergedSelected = top;   // 新成片完成后自动切到最新
  }
  if (!items.some(x => x.name === mergedSelected)) mergedSelected = top;
  renderMergedResults(holder);
}

// ------------------------------------------------------ upscale compare
function _upscalePreviewUrl(path) {
  const p = String(path || '').replace(/\\/g, '/');
  if (!p) return '';
  if (p.startsWith('/pmedia/') || p.startsWith('/media/') || /^https?:\/\//i.test(p)) return p;
  if (p.includes('/projects/') || p.includes('/outputs/')) return mediaUrl(path);
  if (/\.(mp4|mov|mkv|webm|m4v|avi|mts|m2ts)$/i.test(p)) {
    return `/api/local_video_preview?path=${encodeURIComponent(path)}`;
  }
  return '';
}
function _fileNameOf(path) {
  return String(path || '').split(/[\\/]/).pop() || '';
}
function _folderOfFile(path) {
  const p = String(path || '').replace(/\\/g, '/');
  return p.slice(0, p.lastIndexOf('/'));
}
async function openUpscaleModal(initialSrc = '') {
  let modelData = { items: [], missing_variants: [] };
  let works = [];
  try { modelData = await api.upscaleModels(); }
  catch (e) { toast(`读取超分模型信息失败: ${e.message}`, 'warn', 6000); }
  try {
    if (pid) works = (await api.projectWorks(pid)).items || [];
    else {
      const lib = await api.library().catch(() => []);
      works = lib.filter(j => j.output_path && j.output_path.toLowerCase().endsWith('.mp4')).map(j => ({
        title: j.title || _fileNameOf(j.output_path), path: j.output_path,
        url: mediaUrl(j.output_path), name: _fileNameOf(j.output_path), kind: 'job',
      }));
    }
  } catch (e) { toast(`读取可超分作品失败: ${e.message}`, 'warn', 6000); }
  let upJobs = await api.jobs().catch(() => jobs || []);
  const models = modelData.items || [];
  const box = el(`<div class="upscale-modal col">
    <div class="up-head row">
      <div class="grow"><div class="up-kicker">TELA UPSCALE · AI 视频放大</div>
        <h2>🔬 超分对比 — RelayVSR / SeedVR2</h2>
        <div class="muted">选择作品 → 开始超分 → 在本窗口直接对比原片与超分结果。有当前项目时，超分输出保存在项目的 upscaled 目录；项目外的来源保存在 outputs/upscaled。</div></div>
      <button class="up-close" type="button" title="关闭">✕</button>
    </div>
    <div class="up-form card col">
      <div class="up-form-grid">
        <div><label>选择成片（作品库 / 当前项目）</label><select id="up-src"></select></div>
        <div><label>超分引擎</label><select id="up-engine"></select></div>
        <div><label for="up-mod">修饰符（可选，不确定就留空）</label><input id="up-mod" aria-describedby="up-mod-help" placeholder="选好引擎后显示可用参数"></div>
        <button class="btn ok up-run" id="up-run">🔬 开始超分</button>
      </div>
      <div class="up-mod-help" id="up-mod-help" aria-live="polite"></div>
      <div><label>或选择／输入视频完整路径（优先于上方下拉；支持任意本机视频并内嵌预览）</label>
        <div class="up-path-row"><input id="up-path" placeholder="例如 <项目目录>/projects/.../merged/xxx.mp4">
          <button id="up-browse" class="btn small ghost up-browse" type="button" title="打开 Windows 文件选择窗口，可切换大图标/详细信息，查看缩略图与修改日期">📂 浏览本机视频…</button></div></div>
      <div class="up-models" id="up-models"></div>
    </div>
    <div class="up-jobbar" id="up-jobbar" style="display:none"></div>
    <div class="up-preview-wrap" id="up-previews"></div>
    <div class="up-history" id="up-history"></div>
  </div>`);
  const srcSel = box.querySelector('#up-src');
  const pathIn = box.querySelector('#up-path');
  const browseBtn = box.querySelector('#up-browse');
  const engSel = box.querySelector('#up-engine');
  const modIn = box.querySelector('#up-mod');
  const modHelp = box.querySelector('#up-mod-help');
  const runBtn = box.querySelector('#up-run');
  const mBox = box.querySelector('#up-models');
  const state = {
    works, models, upJobs, activeJobId: '', activeJobSrc: '',
    src: '', origUrl: '', outputPath: '', historySig: null, previewSig: '',
  };
  if (!works.length) {
    const o = new Option('当前作品库为空 — 可在下方输入完整路径', '');
    o.disabled = true; srcSel.add(o);
  }
  works.forEach(w => srcSel.add(new Option(`${w.title || w.name}  (${w.name || _fileNameOf(w.path)})`, w.path)));
  let readyModels = 0;
  models.forEach(m => {
    const opt = new Option(`${m.label}${m.ready ? '' : '（模型未就绪）'}`, m.value);
    opt.disabled = !m.ready;
    if (m.ready) readyModels += 1;
    engSel.add(opt);
  });
  if (!readyModels) {
    const o = new Option('没有可用的超分模型', ''); o.disabled = true; engSel.add(o);
  }
  function updateUpscaleModHelp() {
    const model = models.find(m => m.value === engSel.value);
    const key = `${model?.value || engSel.value || ''} ${model?.label || ''}`.toLowerCase();
    if (key.includes('relayvsr')) {
      modIn.placeholder = '留空=默认；可填 :detail=0.5 或 :interval=10';
      modHelp.innerHTML = `<b>当前引擎：RelayVSR</b> · 不填则用默认：<code>detail=1.0</code>、<code>interval=15</code><br>
        • <code>detail=0～1</code>：Residual 细节增强强度。越高越锐、纹理越强；越低越柔和保守。<br>
        • <code>interval=正整数</code>：关键帧间隔。越小关键帧越密，通常更稳但更慢。<br>
        <span class="up-mod-note">多项用冒号连写，例如 <code>:detail=0.7:interval=10</code>。不要填 color-fix（SeedVR2 专用）；不确定就留空。</span>`;
      modIn.title = 'RelayVSR 可用 detail、interval 等参数；留空使用引擎默认值。';
    } else if (key.includes('seedvr2')) {
      modIn.placeholder = '留空=默认；可填 :color-fix=lab 或 :color-fix=off';
      modHelp.innerHTML = `<b>当前引擎：SeedVR2</b> · 不填则用默认：<code>color-fix=lab</code><br>
        • <code>color-fix=lab</code>：在 Lab 色彩空间校正，减轻超分后的色偏与明暗漂移（默认）。<br>
        • <code>wavelet</code> / <code>adain</code>：另外两种色彩校正算法；<code>off</code>：关闭色彩校正。<br>
        <span class="up-mod-note">进阶参数还有 overlap、tile、tile-overlap、batch、noise、seed。不要填 detail / interval（RelayVSR 专用）；不确定就留空。</span>`;
      modIn.title = 'SeedVR2 支持 color-fix 等参数；留空使用引擎默认值。';
    } else {
      modIn.placeholder = '先选择超分引擎；不确定就留空';
      modHelp.innerHTML = '<b>请先选择超分引擎。</b> 不知道填什么就留空，留空会使用引擎默认值。';
      modIn.title = '超分引擎选择后，这里会显示该引擎支持的修饰符。';
    }
  }
  engSel.addEventListener('change', updateUpscaleModHelp);
  updateUpscaleModHelp();
  if (mBox) {
    mBox.innerHTML = models.map(m => `<span class="up-mchip ${m.ready ? 'ok' : 'missing'}"
      title="${escHtml(m.ready ? `${m.model_file} · ${m.model_mb}MB · VAE ${m.vae_file}` : '模型文件或配套 VAE 未就绪')}">
      ${m.ready ? '✓' : '⚠'} ${escHtml(m.label)}${m.ready ? ' 已就绪' : ' 未就绪'}</span>`).join('') +
      (modelData.missing_variants?.length ? `<span class="up-mchip missing">未提供：RelayVSR x4 / SeedVR2 7B</span>` : '');
  }
  const key = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
  const workKeys = new Set(works.map(w => key(w.path)));
  const currentSrc = () => pathIn.value.trim() || srcSel.value || '';
  const workFor = (p) => works.find(w => key(w.path) === key(p));
  const urlFor = (p) => workFor(p)?.url || _upscalePreviewUrl(p);
  const doneForSource = (src) => upJobs.filter(j => j.type === 'upscale' && j.status === 'done' &&
    j.output_path && j.output_exists !== false && _samePath(j.params?.src, src)).sort((a, b) => (b.ended_at || 0) - (a.ended_at || 0));
  const activeForSource = (src) => upJobs.find(j => j.type === 'upscale' &&
    ['queued', 'running'].includes(j.status) && _samePath(j.params?.src, src));

  function updateRunButton() {
    runBtn.disabled = !readyModels || !!state.activeJobId;
    runBtn.textContent = state.activeJobId ? '⏳ 超分进行中…' : '🔬 开始超分';
  }
  function renderJobbar() {
    const bar = box.querySelector('#up-jobbar');
    const j = state.activeJobId ? upJobs.find(x => x.id === state.activeJobId) : null;
    if (!j || !['queued', 'running', 'postprocess'].includes(j.status)) {
      bar.style.display = 'none'; bar.innerHTML = ''; updateRunButton(); return;
    }
    const pct = Math.max(0, Math.min(100, Math.round((Number(j.progress) || 0) * 100)));
    bar.style.display = 'block';
    bar.innerHTML = `<div class="up-job-head"><span class="spin"></span><b>${j.status === 'queued' ? '超分任务排队中…' : '正在超分…'}</b>
      <span class="up-job-pct">${pct}%</span><span class="muted grow">${escHtml(j.stage || '')}</span></div>
      <div class="progress"><div style="width:${j.status === 'queued' ? 2 : pct}%"></div></div>`;
    updateRunButton();
  }
  function renderPreviews(force = false) {
    const holder = box.querySelector('#up-previews');
    const src = state.src || '';
    const out = state.outputPath || '';
    const busy = !!state.activeJobId;
    const sig = `${src}|${state.origUrl}|${out}|${busy}`;
    if (!force && sig === state.previewSig) return;
    state.previewSig = sig;
    if (!src) {
      holder.innerHTML = `<div class="up-empty"><div class="up-empty-ico">🎞️</div><b>选择一个作品开始超分预览</b>
        <span class="muted">选中后左侧会显示原片小窗；超分完成后右侧会显示可播放的超分视频，并可在播放窗上打开输出文件夹。</span></div>`;
      return;
    }
    const ou = out ? mediaUrl(out) : '';
    const left = state.origUrl
      ? `<video id="up-va" controls muted playsinline preload="metadata" loop src="${escHtml(state.origUrl)}"></video>`
      : `<div class="up-no-video"><div>🎞️</div><b>此路径无法内嵌预览原片</b><span class="muted">请检查文件是否存在且为浏览器支持的视频格式；仍可点击「开始超分」，结果输出在当前项目的 upscaled 目录。</span></div>`;
    const right = ou
      ? `<video id="up-vb" controls muted playsinline preload="metadata" loop src="${escHtml(ou)}"></video>
         <button class="btn small ghost up-open-dir" type="button" title="在资源管理器中打开超分视频保存所在文件夹">📂 打开输出文件夹</button>`
      : `<div class="up-no-video up-waiting"><div>${busy ? '<span class="spin"></span>' : '✨'}</div>
         <b>${busy ? '超分处理中…' : '等待超分'}</b>
         <span class="muted">${busy ? '完成后会自动在这里显示可播放结果。' : '点击上方「开始超分」，完成后自动显示超分视频。'}</span></div>`;
    holder.innerHTML = `<div class="up-preview-head"><b>预览对比</b>
        <span class="muted grow">左侧原片 / 右侧超分结果</span>
        ${ou && state.origUrl ? '<button class="btn small ghost up-sync" type="button">▶ 同步播放</button>' : ''}</div>
      <div class="up-preview-grid">
        <article class="up-pcard"><div class="up-pcard-head"><span class="up-pname">A · 原片预览</span><span class="up-tag">SOURCE</span></div>
          <div class="up-player">${left}</div>
          <div class="up-meta" title="${escHtml(src)}">${escHtml(_fileNameOf(src))}</div></article>
        <article class="up-pcard result"><div class="up-pcard-head"><span class="up-pname">B · 超分结果</span>
            <span class="up-tag ${ou ? 'ok' : busy ? 'busy' : 'dim'}">${ou ? 'RESULT' : busy ? 'PROCESSING' : 'WAITING'}</span></div>
          <div class="up-player">${right}</div>
          <div class="up-meta" title="${escHtml(out)}">${out ? escHtml(_fileNameOf(out)) : '尚未生成超分视频'}</div></article>
      </div>`;
    const openDir = holder.querySelector('.up-open-dir');
    if (openDir && out) openDir.onclick = async () => {
      try {
        await api.openFolder(_folderOfFile(out), false);
        toast('已在资源管理器打开超分视频所在文件夹', 'ok', 3000);
      } catch (e) { toast(`打开文件夹失败: ${e.message}`, 'err', 5000); }
    };
    const sync = holder.querySelector('.up-sync');
    if (sync) sync.onclick = () => {
      const a = holder.querySelector('#up-va'), b = holder.querySelector('#up-vb');
      if (!a || !b) return;
      if (a.paused || b.paused) {
        try { a.currentTime = 0; b.currentTime = 0; } catch { /* */ }
        const pa = a.play(), pb = b.play();
        if (pa && pa.catch) pa.catch(() => {});
        if (pb && pb.catch) pb.catch(() => {});
        sync.textContent = '⏸ 暂停同步';
      } else {
        a.pause(); b.pause(); sync.textContent = '▶ 同步播放';
      }
    };
    holder.querySelectorAll('video').forEach(v => {
      v.addEventListener('ended', () => {});
    });
  }
  function renderHistory() {
    const holder = box.querySelector('#up-history');
    const relevant = upJobs.filter(j => j.type === 'upscale' && j.status === 'done' && j.output_path && j.output_exists !== false && j.params?.src)
      .filter(j => !pid || j.params?.project_id === pid || workKeys.has(key(j.params?.src)) || workKeys.has(key(j.output_path)))
      .sort((a, b) => (b.ended_at || 0) - (a.ended_at || 0));
    const sig = relevant.map(j => `${j.id}:${j.updated_at || ''}`).join('|');
    if (sig === state.historySig) return;
    state.historySig = sig;
    if (!relevant.length) {
      holder.innerHTML = `<div class="up-history-head">已完成的超分 <span class="muted">还没有记录</span></div>`;
      return;
    }
    holder.innerHTML = `<div class="up-history-head">已完成的超分 <span class="muted">${relevant.length} 个 · 点击载入预览</span></div>
      <div class="up-history-list">${relevant.map(j => `<div class="up-hitem" data-id="${escHtml(j.id)}">
        <button class="up-hitem-main" type="button" title="点击载入这组超分对比">
          <span class="up-hthumb"><video src="${escHtml(mediaUrl(j.output_path))}#t=0.5" preload="metadata" muted playsinline aria-hidden="true"></video></span>
          <span class="up-hmain"><b>${escHtml(_fileNameOf(j.params.src))}</b>
          <small>${escHtml(_fileNameOf(j.output_path))}</small></span>
          <span class="up-harrow">对比 →</span>
        </button>
        <button class="up-hfolder" type="button" title="打开所在文件夹并选中这个已超分文件" aria-label="打开所在文件夹并选中这个已超分文件">📁</button>
      </div>`).join('')}</div>`;
    holder.querySelectorAll('.up-hthumb video').forEach(v => {
      v.addEventListener('error', () => {
        const row = v.closest('.up-hitem');
        if (!row) return;
        row.classList.add('up-hmissing');
        row.querySelector('.up-hthumb').title = '超分文件不在磁盘上或无法预览（可能已被移动 / 删除）';
        row.querySelector('.up-hfolder').title = '超分文件不在磁盘上，无法定位';
      }, { once: true });
    });
    holder.querySelectorAll('.up-hitem').forEach(row => {
      const j = upJobs.find(x => x.id === row.dataset.id);
      if (!j) return;
      row.querySelector('.up-hitem-main').onclick = () => {
        const src = j.params.src;
        const w = workFor(src);
        if (w) { srcSel.value = w.path; pathIn.value = ''; }
        else { srcSel.selectedIndex = -1; pathIn.value = src; }
        state.src = src;
        state.origUrl = w?.url || _upscalePreviewUrl(src);
        state.outputPath = j.output_path;
        state.activeJobId = ''; state.activeJobSrc = '';
        renderPreviews(true); renderJobbar(); updateRunButton();
      };
      row.querySelector('.up-hfolder').onclick = async (e) => {
        e.stopPropagation();
        try {
          await api.openFolder(j.output_path, false);
          toast('已在资源管理器中打开并选中该超分文件', 'ok', 3000);
        } catch (err) {
          toast(`打开文件夹失败: ${err.message}`, 'err', 5000);
        }
      };
    });
  }
  function syncSource(selectLatest = true) {
    state.src = currentSrc();
    state.origUrl = urlFor(state.src);
    state.outputPath = '';
    const active = activeForSource(state.src);
    if (active) { state.activeJobId = active.id; state.activeJobSrc = active.params.src; }
    if (selectLatest) {
      const done = doneForSource(state.src)[0];
      if (done) state.outputPath = done.output_path;
    }
    renderPreviews(true); renderJobbar(); renderHistory();
  }
  srcSel.onchange = () => { pathIn.value = ''; syncSource(); };
  pathIn.onchange = () => syncSource();
  pathIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); syncSource(); } };
  browseBtn.onclick = async () => {
    const seedPath = pathIn.value.trim() || srcSel.value || works[0]?.path || '';
    const initialDir = _folderOfFile(seedPath);
    browseBtn.disabled = true;
    const oldText = browseBtn.textContent;
    browseBtn.textContent = '⏳ 等待选择…';
    try {
      const res = await api.pickVideoFile(initialDir, pid || '');
      if (!res?.path || !document.body.contains(box)) return;
      pathIn.value = res.path;
      srcSel.selectedIndex = -1;
      syncSource();
      toast(`已选择：${_fileNameOf(res.path)}`, 'ok', 2600);
    } catch (e) {
      if (document.body.contains(box)) toast(`打开文件选择窗口失败: ${e.message}`, 'err', 6500);
    } finally {
      if (document.body.contains(box)) {
        browseBtn.disabled = false;
        browseBtn.textContent = oldText;
      }
    }
  };
  runBtn.onclick = async () => {
    const src = currentSrc();
    if (!src) { toast('请选择作品或填写视频完整路径', 'warn', 4500); return; }
    if (!engSel.value || engSel.disabled) { toast('没有可用的超分模型', 'warn', 4000); return; }
    let mod = modIn.value.trim();
    if (mod && !mod.startsWith(':')) mod = ':' + mod;
    const chosen = models.find(m => m.value === engSel.value);
    runBtn.disabled = true;
    try {
      const j = await api.createJob({
        type: 'upscale', title: `超分 ${_fileNameOf(src)} · ${chosen?.label || engSel.value}`,
        params: { src, upscaler: engSel.value + mod, project_id: pid || undefined },
      });
      upJobs = await api.jobs().catch(() => [j, ...upJobs]);
      jobs = upJobs;
      state.activeJobId = j.id; state.activeJobSrc = src; state.src = src;
      state.origUrl = urlFor(src); state.outputPath = '';
      renderJobbar(); renderPreviews(true); renderHistory();
      toast('超分任务已排队；完成后会自动在下方显示结果预览', 'ok', 5500);
    } catch (e) {
      toast(`提交超分失败: ${e.message}`, 'err', 7000);
      updateRunButton();
    }
  };
  box.querySelector('.up-close').onclick = closeModal;
  if (initialSrc) {
    const initial = String(initialSrc);
    const found = works.find(w => _samePath(w.path, initial));
    if (found) { srcSel.value = found.path; pathIn.value = ''; }
    else { srcSel.selectedIndex = -1; pathIn.value = initial; }
  } else if (works.length) {
    srcSel.value = works[0].path;
  }
  syncSource();
  openModal(box);
  const poll = async () => {
    if (!document.body.contains(box)) { clearInterval(timer); return; }
    let fresh;
    try { fresh = await api.jobs(); } catch { return; }
    upJobs = fresh; jobs = fresh; state.upJobs = fresh;
    if (state.activeJobId) {
      const j = upJobs.find(x => x.id === state.activeJobId);
      if (j && j.status === 'done') {
        state.activeJobId = ''; state.activeJobSrc = '';
        if (_samePath(currentSrc(), j.params?.src)) {
          state.src = j.params.src; state.origUrl = urlFor(j.params.src) || state.origUrl;
          state.outputPath = j.output_path || '';
          renderPreviews(true);
          toast('超分完成，结果已显示，可在播放窗口直接预览或打开输出文件夹', 'ok', 6000);
        } else {
          toast('超分完成；回到对应原片即可查看结果', 'ok', 4500);
        }
        updateRunButton();
      } else if (j && ['failed', 'cancelled'].includes(j.status)) {
        state.activeJobId = ''; state.activeJobSrc = '';
        toast(`超分${j.status === 'cancelled' ? '已取消' : '失败'}: ${String(j.error || j.stage || '').slice(0, 180)}`, 'err', 7000);
        renderPreviews(true); updateRunButton();
      }
    }
    renderJobbar(); renderHistory();
  };
  const timer = setInterval(poll, 1000);
  poll();
}

// ------------------------------------------------------ boot
document.getElementById('btn-upscale').onclick = async () => {
  await openUpscaleModal();
};

const engBadge = document.getElementById('engine-badge');
const engBtn = document.getElementById('btn-engine');
const queueBtn = document.getElementById('btn-queue');
const perfModeWrap = document.getElementById('perf-mode-wrap');
const perfModeCheck = document.getElementById('perf-mode');
let queuePaused = false;
let modeBusy = false;

function updatePerfModeUI(enabled) {
  if (!perfModeWrap || !perfModeCheck) return;
  perfModeCheck.checked = !!enabled;
  perfModeWrap.classList.toggle('on', !!enabled);
  perfModeWrap.title = enabled
    ? '性能优先已开启：保留 Tela 热引擎（约17–19GB主机内存、12–15GB显存）。关闭开关会立即释放空闲引擎。'
    : '稳定模式：每段渲染后释放引擎；开启性能优先可保留热引擎，但会持续占用主机内存和显存';
}

function showPerfModeWarning() {
  const box = el(`<div class="perf-warning">
    <div class="perf-warning-icon">⚡</div>
    <h3>开启性能优先（热引擎）？</h3>
    <div class="perf-warning-lead">开启后，每段视频完成后 <b>不会停止 Tela</b>，下次生成直接复用热引擎，省去约 20～60 秒冷启动。</div>
    <div class="perf-warning-cost">代价：运行期间持续占用约 <b>17～19GB 主机内存</b>、<b>12～15GB 显存</b>；只有关闭性能优先或机器内存告急时才会释放。</div>
    <div class="perf-warning-risk">
      <b>⚠ 易 OOM 场景提醒</b>
      <div>对于 <b>16GB 显存、32GB 及以下内存</b>的机器，单段时长 <b>超过 10 秒</b>、分辨率 <b>736p 及以上</b>时，解码阶段更容易 OOM。</div>
      <div>如出现 OOM：建议 <b>关闭性能优先</b>，同时 <b>降低单段时长和分辨率</b>，并改用 <b>多段续跑</b>。</div>
    </div>
    <div class="muted">当前开关默认关闭＝稳定模式。性能优先可随时关闭，关闭后会停止空闲引擎并释放内存/显存；若正在生成，则在本段完成后自动释放。</div>
    <div class="perf-warning-actions">
      <button class="btn ghost perf-cancel">取消（保持稳定）</button>
      <button class="btn warn perf-confirm">我已知晓，开启性能优先</button>
    </div>
  </div>`);
  box.querySelector('.perf-cancel').onclick = () => closeModal();
  box.querySelector('.perf-confirm').onclick = async () => {
    closeModal();
    await applyPerfMode(true);
  };
  openModal(box);
}

async function applyPerfMode(enabled) {
  if (modeBusy) return;
  modeBusy = true;
  perfModeCheck.disabled = true;
  try {
    await api.setConfig({ recycle_engine_after_render: !enabled });
    updatePerfModeUI(enabled);
    if (enabled) {
      toast('性能优先已开启：将复用热引擎；出现 OOM 请关闭并降低时长/分辨率', 'warn', 8000);
      const st = await api.getStatus().catch(() => ({}));
      if (!st.running) {
        toast('正在预热热引擎…', '', 5000);
        api.engineStart().then(r => {
          if (perfModeCheck.checked && !r.started && r.error && !String(r.error).includes('already running'))
            toast(`引擎预热失败: ${String(r.error).slice(0, 160)}`, 'err', 8000);
          pollEngine();
        }).catch(e => toast(`引擎预热失败: ${e.message}`, 'err', 7000));
      }
    } else {
      const st = await api.getStatus().catch(() => ({}));
      const busy = (st.queue?.running || 0) > 0;
      if (st.running && !busy) {
        await api.engineStop();
        toast('已切回稳定模式，引擎内存与显存已释放', 'ok', 5000);
      } else if (busy) {
        toast('已切回稳定模式：当前任务完成后自动释放热引擎', 'ok', 6000);
      } else {
        toast('已切回稳定模式', 'ok', 3500);
      }
    }
    pollEngine();
    pollMetrics();
  } catch (e) {
    toast(`切换性能模式失败: ${e.message}`, 'err', 7000);
    pollEngine();
  } finally {
    modeBusy = false;
    perfModeCheck.disabled = false;
  }
}

perfModeCheck.onchange = async () => {
  if (perfModeCheck.checked) {
    perfModeCheck.checked = false;   // 必须先看风险提示并确认
    showPerfModeWarning();
  } else {
    await applyPerfMode(false);
  }
};

function updateEngineBadge(st) {
  if (st?.running && st.ready) {
    engBadge.textContent = '引擎就绪';
    engBadge.className = 'badge on';
    engBtn.textContent = '重启引擎';
    engBtn.disabled = false;
  } else if (st?.running) {
    engBadge.textContent = '引擎加载中…';
    engBadge.className = 'badge busy';
    engBtn.textContent = '加载中…';
    engBtn.disabled = true;
  } else {
    engBadge.textContent = '引擎待机';
    engBadge.className = 'badge dim';
    engBtn.textContent = '启动引擎';
    engBtn.disabled = false;
  }
  queuePaused = !!st?.queue_paused;
  if (st?.auto_free !== undefined) queueAutoFree = !!st.auto_free;
  if (st && st.recycle_engine_after_render !== undefined)
    updatePerfModeUI(!st.recycle_engine_after_render);
  queueBtn.textContent = queueBtnText(st);
  queueBtn.className = 'btn small ghost' + ((st?.queue?.queued || 0) + (st?.queue?.running || 0) > 0 ? '' : '');
  if (queuePanelOpen) renderQueuePanel(document.getElementById('qp-body'));
}

let engineBusy = false;
let serviceStopped = false;
engBtn.onclick = async () => {
  if (engineBusy) { toast('引擎正在启动中，请稍候…'); return; }
  try {
    const st = await api.getStatus();
    if (st.running) {
      engineBusy = true;
      await api.engineStop();
      engineBusy = false;
      toast('引擎已停止', 'ok');
    } else {
      engineBusy = true;
      engBadge.textContent = '引擎启动中…';
      engBadge.className = 'badge busy';
      toast('引擎启动中：首次需加载权重，约 3~5 分钟（编码器有缓存会更快）');
      // fire-and-forget: the request waits for weights; badge updates via polling
      api.engineStart().then((r) => {
        engineBusy = false;
        if (!r.started && r.error && !r.error.includes('already running'))
          toast(`引擎启动失败: ${String(r.error).slice(0, 160)}`, 'err', 8000);
        pollEngine();
      }).catch((e) => { engineBusy = false; toast(`启动请求失败: ${e.message}`, 'err'); });
    }
    pollEngine();
  } catch (e) { engineBusy = false; toast(`操作失败: ${e.message}`, 'err'); }
};

async function pollEngine() {
  if (serviceStopped) return;
  try { updateEngineBadge(await api.getStatus()); } catch { /* backend down */ }
}

queueBtn.onclick = async () => {
  queuePanelOpen = true;
  _queueSig = '';   // 每次打开面板强制重建
  const body = el('<div class="col" style="width:680px;max-width:calc(80vw - 2px)"><h3>任务队列</h3><div id="qp-naming-host" class="col"></div><div id="qp-body" class="col"></div></div>');
  openModal(body);
  const root = document.getElementById('modal-root');
  root.onclick = (e) => { if (e.target === root) { queuePanelOpen = false; closeModal(); } };
  try {
    outputNaming = await api.getOutputNaming();
  } catch (e) {
    toast(`读取输出命名设置失败: ${e.message}`, 'warn', 5000);
  }
  renderNamingPanel(document.getElementById('qp-naming-host'));
  renderQueuePanel(document.getElementById('qp-body'));
};
window.__closeQueuePanel = () => { queuePanelOpen = false; closeModal(); };

function updatePerfStrip(m) {
  const set = (id, v) => { const elx = document.getElementById(id); if (elx) elx.querySelector('b').textContent = v; };
  if (!m) return;
  systemMetrics = m;
  set('pf-cpu', (m.cpu_percent ?? 0) + '%');
  set('pf-ram', (m.ram_percent ?? 0) + '%');
  const vp = m.vram_total_mb ? Math.round(100 * (m.vram_used_mb || 0) / m.vram_total_mb) : 0;
  set('pf-vram', vp + '%');
  set('pf-temp', (m.gpu_temp ?? 0) + '°C');
  refreshGroupPreviews();
}

async function pollMetrics() {
  if (serviceStopped) return;
  try { updatePerfStrip(await (await fetch('/api/metrics')).json()); } catch { /* */ }
}

async function boot() {
  try {
    const bootSt = await api.getStatus();
    if (bootSt.workspace) workspaceRoot = String(bootSt.workspace).replace(/\\/g, '/').replace(/\/+$/, '');
  } catch { /* backend status will be polled again below */ }
  jobs = await api.jobs().catch(() => []);
  await renderGallery();
  pollEngine();
  pollMetrics();
  setInterval(pollMetrics, 3000);
  setInterval(async () => {
    if (serviceStopped) return;
    pollEngine();
    jobs = await api.jobs().catch(() => []);
    if (view === 'project' && pid) {
      renderClips(document.getElementById('pj-clips'));
      refreshRelaySourceLabels();
      refreshMergedResults();
      renderMergedProgress();
      refreshGroupPreviews();
    }
  }, 4000);
  setInterval(refreshGroupPreviews, 1000);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.glp-shot.expanded').forEach(el => {
        el.classList.remove('expanded');
        el.setAttribute('aria-expanded', 'false');
      });
    }
    if (view === 'project' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveNow();
    }
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('.glp-shot')) return;
    document.querySelectorAll('.glp-shot.expanded').forEach(el => {
      el.classList.remove('expanded');
      el.setAttribute('aria-expanded', 'false');
    });
  });
  const _dragHasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragover', (e) => { if (_dragHasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (!_dragHasFiles(e)) return;
    e.preventDefault();
    if (view === 'project' && !(e.target instanceof Element && e.target.closest('.ref-drop-sec'))) {
      toast('请把素材拖到对应的参考素材上传区域（图片参考 / 视频参考 / 音频参考）', 'warn', 4200);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && _pendingPatch && pid) flushSave();
  });
  window.addEventListener('pagehide', () => {
    if (!_pendingPatch || !pid) return;
    try {
      const blob = new Blob([JSON.stringify(_pendingPatch)], { type: 'application/json' });
      if (navigator.sendBeacon(`/api/projects/${pid}`, blob)) _pendingPatch = null;
    } catch { /* explicit save remains available */ }
  });
  document.getElementById('btn-stop').onclick = async () => {
    const stopBtn = document.getElementById('btn-stop');
    if (stopBtn.disabled || serviceStopped) return;
    if (!confirm('停止 Ccc Studio 后台服务与 Tela 引擎？\n\n停止后本页将无法继续操作，需要重新双击 Ccc Studio 快捷方式启动。')) return;
    stopBtn.disabled = true;
    const oldText = stopBtn.textContent;
    stopBtn.textContent = '正在停止…';
    try {
      await api.serviceStop();
      serviceStopped = true;
      engBadge.textContent = '服务已停止';
      engBadge.className = 'badge dim';
      engBtn.disabled = true;
      stopBtn.textContent = '服务已停止';
      toast('服务已停止：Tela 引擎和 WebUI 后端均已关闭。现在可以关闭此页面。', 'ok', 9000);
    } catch (e) {
      stopBtn.disabled = false;
      stopBtn.textContent = oldText;
      toast(`停止服务失败: ${e.message}`, 'err', 8000);
    }
  };
  // 释放显存 / 释放内存
  document.getElementById('btn-free').onclick = async () => {
    try {
      const r = await api.engineFree();
      toast(r.ok ? '显存已释放（引擎权重已卸载）' : '释放失败（引擎可能未运行）', r.ok ? 'ok' : 'warn');
      pollEngine();
    } catch (e) { toast(`失败: ${e.message}`, 'err'); }
  };
  document.getElementById('btn-ram').onclick = async () => {
    const btn = document.getElementById('btn-ram');
    btn.disabled = true;
    btn.textContent = '清理中…';
    try {
      const r = await api.cleanupRam();
      const parts = [];
      if (r.ram_freed_mb > 50) parts.push(`内存 -${(r.ram_freed_mb / 1024).toFixed(1)}GB`);
      if (r.vram_freed_mb > 50) parts.push(`显存 -${(r.vram_freed_mb / 1024).toFixed(1)}GB`);
      if (r.cleaned_files) parts.push(`清理 ${r.cleaned_files} 个临时文件`);
      toast(`清理完成${parts.length ? '：' + parts.join(' · ') : '（当前占用不高）'}` +
        (r.notes?.length ? ` — ${r.notes.join('；')}` : ''), 'ok', 7000);
    } catch (e) { toast(`清理失败: ${e.message}`, 'err'); }
    btn.disabled = false;
    btn.textContent = '🧹 释放内存';
  };
}

boot();
