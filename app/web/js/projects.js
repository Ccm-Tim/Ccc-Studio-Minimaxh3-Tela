// 🎬 项目视频工作台 — 项目卡片墙 → 项目内页（生成 + 排序 + 剪辑 + 合并输出）
import { api } from './api.js?v=18';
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
function isTaoMateUpsampler(name) {
  const base = String(name || '').split(/[\\/]/).pop();
  const taoUps = (models && models.taomate_upsamplers) || [];
  return taoUps.some(f => f.name === base) ||
    /(^|[^a-z])(upsampler|taomate|refvsr)([^a-z]|$)/i.test(base);
}
function currentSamplingSteps() {
  const s = st();
  if (s.custom_knots_enabled) {
    const ck = _parseCustomKnots(s.custom_knots);
    if (ck.ok) return ck.steps;
  }
  try {
    const kn = computeKnots(s.scheduler_preset, s.steps || 6, s.scheduler || '12/3');
    if (kn) return Math.max(0, String(kn).split(',').length - 1);
  } catch { /* fall through to the numeric step count */ }
  return parseInt(s.steps, 10) || 0;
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
let engineDefaults = {};
let refmods = null;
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
      frames: s.frames || 73, seed: s.seed ?? -1, audio_ref_drive: false }];
  }
  // Materialize the per-module switches once per group. Legacy projects infer
  // their previous on/off state from the old activation fields; after that the
  // explicit switch is authoritative.
  for (const g of s.gen_groups) advEnsureState(g);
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
      // Do NOT set keepalive here: Chromium caps keepalive request bodies at
      // 64 KiB. Large projects exceed that and fetch() rejects with
      // "Failed to fetch" before the request ever reaches the server. The
      // pagehide sendBeacon below is the only unload fallback.
      const r = await fetch(`/api/projects/${pid}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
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
  engineDefaults = cfg.defaults || {};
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
  refmods = await api.refmods().catch(() => null);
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
  // VAE overrides: serve-level model flags. Empty = Tela family auto.
  const vaeNames = [...new Set(((modelData && modelData.h3_vae) || []).map(x => String(x.name || '')).filter(Boolean))];
  const vaeOpts = (re, cur) => {
    const opts = [['', 'auto（引擎默认）']];
    for (const n of vaeNames) if (re.test(n) && !opts.some(o => o[0] === n)) opts.push([n, n]);
    if (cur && !opts.some(o => o[0] === cur)) opts.push([cur, cur + '（当前）']);
    return opts;
  };
  for (const [label, id, key, re] of [
    ['视频编码 VAE（--video-vae）', 'es-vvae-enc', 'video_vae_encode', /^(minimax_h3_video_vae|ostris.*video_vae)/i],
    ['视频解码 VAE（--video-vae-decode）', 'es-vvae-dec', 'video_vae_decode', /^(minimax_h3_video_vae|ostris.*video_vae)/i],
    ['图片 VAE（--image-vae）', 'es-ivae', 'image_vae', /^(minimax_h3_image_vae|ostris.*image_vae)/i],
    ['音频 VAE（--audio-vae）', 'es-avae', 'audio_vae', /^minimax_h3_audio_vae/i],
  ]) {
    const cur = d[key] || '';
    mkSel(label, id, cur, vaeOpts(re, cur), cur || 'auto');
  }
  // Remaining engine startup/run tuning flags
  mkSel('CUDA Graph（--cuda-graph）', 'es-cuda', d.cuda_graph || 'auto',
    [['auto', 'auto'], ['on', 'on'], ['off', 'off']], d.cuda_graph || 'auto');
  mkInput('qkv-chunk（auto / off / N，N 为 64 的倍数）', 'es-qkv', d.qkv_chunk || 'auto');
  mkSel('strict-fastpath', 'es-strict', d.strict_fastpath || 'off',
    [['off', 'off'], ['on', 'on']], d.strict_fastpath || 'off');
  mkSel('preload-codecs', 'es-preload', d.preload_codecs || 'on',
    [['on', 'on'], ['off', 'off']], d.preload_codecs || 'on');
  mkInput('NVMe spill 目录（可选，--spill-dir）', 'es-spill', d.spill_dir || '');
  // Spark 加速 + topk
  mkSel('Spark 加速', 'es-spark', d.spark === 'off' ? 'off' : 'on',
    [['on', 'on'], ['off', 'off']], d.spark || 'on', 'spark');
  mkInput('spark-topk（如 0.2）', 'es-topk', d.spark_topk || '', null, 'spark_topk');
  mkInput('spark-warmup（0–1，可选）', 'es-warmup', d.spark_warmup === 0 ? '0' : (d.spark_warmup ?? ''));
  mkInput('spark-min-rows（非负整数，可选）', 'es-minrows', d.spark_min_rows === 0 ? '0' : (d.spark_min_rows ?? ''));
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
  mkSel('视频编码器', 'es-vcodec', d.video_codec || '',
    [['', '默认（libx264）'], ['libx264', 'libx264'], ['h264_nvenc', 'h264_nvenc'], ['auto', 'auto']], d.video_codec || '默认');
  mkInput('视频预设（可选，如 medium / p4）', 'es-vpreset', d.video_preset || '');
  mkInput('主机内存预算 (G)', 'es-ram', rb || '20G', '20G');
  // 应用
  const apply = el(`<button class="btn warn" style="margin:14px 0 16px;width:100%">⚙️ 应用引擎设置并重启引擎</button>`);
  apply.onclick = async () => {
    const fail = (m) => {
      toast(m, 'err', 6000);
      apply.disabled = false;
      apply.textContent = '⚙️ 应用引擎设置并重启引擎';
    };
    const warmup = document.getElementById('es-warmup').value.trim();
    if (warmup !== '' && (!Number.isFinite(Number(warmup)) || Number(warmup) < 0 || Number(warmup) > 1)) {
      fail('spark-warmup 需要在 0–1 之间'); return;
    }
    const minRows = document.getElementById('es-minrows').value.trim();
    if (minRows !== '' && (!Number.isInteger(Number(minRows)) || Number(minRows) < 0)) {
      fail('spark-min-rows 需要是非负整数'); return;
    }
    const vcodec = document.getElementById('es-vcodec').value.trim();
    const vpreset = document.getElementById('es-vpreset').value.trim();
    const vErr = videoEncodeError(vcodec, vpreset);
    if (vErr) { fail(vErr); return; }
    const qkv = document.getElementById('es-qkv').value.trim().toLowerCase();
    if (qkv && qkv !== 'auto' && qkv !== 'off') {
      const n = Number(qkv);
      if (!Number.isInteger(n) || n < 64 || n % 64 !== 0) {
        fail('qkv-chunk 需要是 auto、off 或 64 的倍数（≥64）'); return;
      }
    }
    apply.disabled = true;
    apply.textContent = '保存并重启引擎中…';
    const patch = { defaults: {
      text_encoder: document.getElementById('es-text-enc').value || undefined,
      dit_quant: document.getElementById('es-dit-q').value || undefined,
      text_quant: document.getElementById('es-text-q').value || undefined,
      spark: document.getElementById('es-spark').value || undefined,
      spark_topk: document.getElementById('es-topk').value.trim() || undefined,
      spark_warmup: warmup,
      spark_min_rows: minRows,
      cuda_graph: document.getElementById('es-cuda').value,
      qkv_chunk: qkv,
      strict_fastpath: document.getElementById('es-strict').value,
      preload_codecs: document.getElementById('es-preload').value,
      spill_dir: document.getElementById('es-spill').value.trim() || undefined,
      step_cache: document.getElementById('es-sc').value || undefined,
      spectral: document.getElementById('es-spectral').value || undefined,
      ref_tokens: document.getElementById('es-rt').value || undefined,
      ref_cache: document.getElementById('es-rc').value || undefined,
      crf: document.getElementById('es-crf').value.trim() || undefined,
      pix_fmt: document.getElementById('es-pix').value || undefined,
      video_codec: vcodec,
      video_preset: vpreset,
      video_vae_encode: document.getElementById('es-vvae-enc').value,
      video_vae_decode: document.getElementById('es-vvae-dec').value,
      image_vae: document.getElementById('es-ivae').value,
      audio_vae: document.getElementById('es-avae').value,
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
  engineDefaults = cfg.defaults || {};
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
  try { engineDefaults = ((await api.getConfig()) || {}).defaults || {}; } catch { /* keep last known defaults */ }
  const s = st();
  const shell = el('<div class="project-shell"></div>');
  box.appendChild(shell);

  const head = el(`<header class="project-topbar">
    <button class="p-back" id="p-back" type="button" title="返回项目列表" aria-label="返回项目列表">
      <span class="p-back-ico" aria-hidden="true">
        <svg viewBox="0 0 48 48" fill="none" focusable="false">
          <path d="M15 8 4 19l11 11" stroke="currentColor" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M4 19h21c10 0 17 6 17 15 0 6-4 10-11 11H19" stroke="currentColor" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </span>
      <span class="p-back-label">项目列表</span>
    </button>
    <div class="project-title">
<div class="project-kicker">CCC STUDIO · 视频项目</div>
      <h2>${proj.name}</h2>
    </div>
    <button class="btn small ghost" id="p-images" title="H3-Image：图片生成与参考图编辑（euler/6步/CFG1，LoRAs none）">🖼 H3 图片</button>
    <button class="btn small ghost" id="p-ideogram" title="Ideogram 4.6：文生图与多参考图编辑（euler/12步/CFG-free，ComfyUI 模型目录优先）">🎨 Ideogram 4.6</button>
    <button class="btn small ghost" id="p-tela-from" title="从带 Tela metadata 的 CLI 视频再创作（--from）；可覆盖提示词、Seed、尺寸与帧数">📜 元数据再创作</button>
    <button class="btn small ghost" id="p-batch-guides" title="Tela 官方 --guides：同一提示词/参数分别渲染多个 guide 视频，每个 guide 生成一条输出">📚 批量 Guide</button>
    <div class="save-cluster">
      <button class="btn small ghost" id="p-reset-layout" title="一键恢复默认：模型设置为左栏，视频生成组、剪辑台、合并成片依次在右栏；清除自定义宽度并解除固定锁定">↺ 一键还原布局</button>
      <span class="save-state saved" data-save-state><span class="save-label">已保存</span></span>
      <button class="btn save-btn" id="p-save">💾 保存当前设置</button>
    </div>
  </header>`);
  head.querySelector('#p-back').onclick = backToGallery;
    head.querySelector('#p-images').onclick = () => openImageStudio();
    head.querySelector('#p-ideogram').onclick = () => openIdeogramStudio();
    head.querySelector('#p-tela-from').onclick = () => openTelaFromDialog();
    head.querySelector('#p-batch-guides').onclick = () => openBatchGuidesDialog();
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
    <div class="module-head row" style="flex-wrap:wrap"><button class="mod-fold" type="button">▾</button>
    <h3 class="grow">视频生成组</h3>
    <button class="btn ok" id="gp-all" title="按顺序自动生成所有已填好的组；无缝组自动接力上一组，无需等待">⚡ 一键生成</button>
    <button class="btn small ghost" id="gp-shots" title="把已填好的生成组作为一个 Tela --shots 原生多镜头任务一次渲染并拼接成一个视频；支持字段和限制见弹窗">🎬 原生多镜头</button>
    <button class="btn small ghost" id="gp-latent" title="Tela 原生 latent 交接：导出完整 latent、早停半程、续跑后半程、解码为视频；使用 Tela CLI 并会先释放 serve">🧬 Latent 交接</button>
    <button class="btn small ghost" id="gp-expand-all" title="一键展开全部生成组">全部展开</button>
    <button class="btn small ghost" id="gp-collapse-all" title="一键收起全部生成组；已固定展开的组会保持展开">全部收起</button>
    <button class="btn small ghost" id="gp-add">＋ 添加生成组</button>
    <button class="mod-pin" type="button">📍</button></div>
    <div class="muted">每组是一套独立的提示词/参考/参数，各自提交队列；组可折叠、可删除（至少保留一组）。点击组头展开/收起，或用「全部展开 / 全部收起」批量操作；已固定展开的组不会被批量收起。有第 2 组后，组1的图片/视频/音频参考、画面比例、分辨率、时长、Seed 和 Tela 官方高级功能旁会出现「同步」；第 2 组起的「无缝衔接」旁也有「同步」（只同步本组的开关到后续组）。总共 3 个及以上生成组时会先弹出目标组选择框（含全选 / 全部不选），只列出并同步所选组，不会复制提示词。「⚡ 一键生成」把所有已填好的组按顺序排入一个链式任务，无缝组等上一组完成自动接力（可关页面）。</div>
    <div class="muted">「🎬 原生多镜头」把已填好的组作为一个 Tela --shots 任务一次渲染成一个视频：支持提示词、帧数、Seed、参考图/视频/音频（含 :mp/:prompt/:w）、首帧/尾帧、keyframe-until、RefMod 和各组音频模式；要求所有镜头分辨率一致。不支持无缝接力（39 帧锁）、pins、ControlNet、窗口化、局部重绘/FaceFix、Remake、Latent/TaoMate、Guidance/SLG/Dial、Extend、Dub、外部音轨、prefix-noise-aug（含这些的组会被跳过）。</div>
    <div id="pj-groups" class="col" style="gap:10px;margin-top:10px"></div></div>`);
  card.querySelector('#gp-all').onclick = () => generateAll();
  card.querySelector('#gp-shots').onclick = () => openNativeShotsDialog();
  card.querySelector('#gp-latent').onclick = () => openLatentDialog();
  card.querySelector('#gp-expand-all').onclick = () => setAllGroupsOpen(true);
  card.querySelector('#gp-collapse-all').onclick = () => setAllGroupsOpen(false);
  card.querySelector('#gp-add').onclick = () => {
    groupSeq += 1;
    s.gen_groups.push({ id: 'g' + Date.now().toString(36) + groupSeq, name: `生成组 ${s.gen_groups.length + 1}`,
      open: true, prompt: '', refs: { image: [], video: [], audio: [] },
      ratio: s.gen_groups[0]?.ratio || '9:16', size: s.gen_groups[0]?.size || '480x832',
      frames: s.gen_groups[0]?.frames || 73, seed: -1, audio_ref_drive: false });
    saveProject({ settings: s });
    renderGroups();
  };
  wireModule(card);
  return card;
}

function setAllGroupsOpen(open) {
  const s = st();
  const groups = s.gen_groups || [];
  if (!groups.length) return;
  let changed = 0;
  for (const g of groups) {
    if (open) {
      if (!g.open) changed++;
      g.open = true;
    } else if (!g.pinned) {
      if (g.open) changed++;
      g.open = false;
    }
  }
  if (!changed) {
    toast(open ? '所有生成组都已展开' : '所有可收起的生成组都已收起', 'ok', 2600);
    return;
  }
  saveProject({ settings: s });
  renderGroups();
  const pinned = groups.filter(g => g.pinned).length;
  toast(open
    ? `已展开全部 ${groups.length} 个生成组`
    : (pinned ? `已收起生成组；${pinned} 个固定展开的组保持展开` : `已收起全部 ${groups.length} 个生成组`),
    'ok', 3200);
}

function renderGroups(anchorGid = null) {
  const holder = document.getElementById('pj-groups');
  if (!holder) return;
  const s = st();
  // The groups live inside #main (the page scroller). Rebuilding the list can
  // otherwise lose the reader's place, especially with many expanded groups.
  // Remember the clicked group's viewport offset (or the first visible group
  // when there is no explicit anchor), then put it back after rebuilding.
  const scroller = holder.closest('#main');
  let scrollAnchor = null;
  if (scroller) {
    const cards = [...holder.querySelectorAll(':scope > .group-card')];
    const viewportTop = scroller.getBoundingClientRect().top;
    const target = (anchorGid ? cards.find(c => c.dataset.gid === String(anchorGid)) : null)
      || cards.find(c => c.getBoundingClientRect().bottom > viewportTop + 1)
      || cards[cards.length - 1];
    scrollAnchor = {
      scroller,
      gid: target?.dataset.gid || '',
      top: target ? target.getBoundingClientRect().top - viewportTop : null,
      scrollTop: scroller.scrollTop,
    };
  }
  holder.innerHTML = '';
  s.gen_groups.forEach((g, i) => holder.appendChild(groupCard(g, i)));
  renderGroupRefsAll();
  refreshGroupPreviews();
  const restore = () => {
    if (!scrollAnchor || !scrollAnchor.scroller.isConnected) return;
    const cards = [...holder.querySelectorAll(':scope > .group-card')];
    const target = scrollAnchor.gid ? cards.find(c => c.dataset.gid === scrollAnchor.gid) : null;
    if (target && Number.isFinite(scrollAnchor.top)) {
      const current = target.getBoundingClientRect().top - scrollAnchor.scroller.getBoundingClientRect().top;
      scrollAnchor.scroller.scrollTop += current - scrollAnchor.top;
    } else {
      scrollAnchor.scroller.scrollTop = scrollAnchor.scrollTop;
    }
  };
  restore();
  if (scrollAnchor) requestAnimationFrame(restore);
}

function groupCard(g, idx) {
  const groupCount = s_gen_count();
  const canSync = idx === 0 && groupCount > 1;
  const canSyncSeamless = idx > 0 && idx < groupCount - 1;
  const hasSyncButtons = canSync || canSyncSeamless;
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
  const card = el(`<div class="card col group-card${g.open ? '' : ' group-collapsed'}" data-gid="${escHtml(g.id)}" style="${g.open ? '' : 'padding-bottom:10px'}">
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
    // Toggle in place: rebuilding the whole list here would make the page jump
    // away from the group the user just clicked when there are many groups.
    card.classList.toggle('group-collapsed', !g.open);
    card.style.paddingBottom = g.open ? '' : '10px';
    const arrow = card.querySelector('.arrow');
    if (arrow) arrow.textContent = g.open ? '▼' : '▶';
    if (g.open) refreshGroupPreviews();
  };
  card.querySelector('.gpin').onclick = (e) => {
    e.stopPropagation();
    g.pinned = !g.pinned;
    if (g.pinned) g.open = true;
    saveProject({ settings: st() });
    renderGroups(g.id);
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
    (!g.auto_size && g.size && !matchingSizes.includes(g.size)
      ? `<option value="${g.size}" selected>${g.size} · ${mpLabelForSize(g.size)}（${ALL_H3_SIZES.includes(g.size) ? '与当前比例不一致' : '自定义'}）</option>` : '') +
    `<option value="__mp__" ${g.auto_size ? 'selected' : ''}>按比例与 MP 自适应${g.auto_size ? ` · ${g.size} · ${Number(g.mp)} MP` : ''}…</option>`;
  const initialSeedMode = seedModeOf(g);
  const initialSeedMeta = SEED_MODE_META[initialSeedMode];
  const grid = el(`<div class="g-quicksettings"><div class="grid2" style="margin-top:8px">
    <div><div class="g-field-head"><label>画面比例</label>${canSync ? groupSyncButtonHtml('ratio', '把组1的画面比例同步到后续组') : ''}</div><select data-f="ratio">${Object.keys(RATIOS).map(k => `<option ${g.ratio === k ? 'selected' : ''}>${k}</option>`).join('')}</select></div>
    <div><div class="g-field-head"><label>分辨率（H3 常用）</label>${canSync ? groupSyncButtonHtml('size', '把组1的分辨率 / MP 设定同步到后续组') : ''}</div><select data-f="size">${sizeOptions}</select></div>
  </div>
  <div class="g-mpwrap" style="margin-top:8px;display:${g.auto_size ? 'block' : 'none'}">
    <label>MP 档位（按上面画面比例换算成实际像素）</label><select data-f="mp">${MP_LADDER.map(m => `<option value="${m}" ${Number(g.mp) === m ? 'selected' : ''}>${m} MP</option>`).join('')}</select>
  </div>
  <div class="grid2" style="margin-top:8px">
    <div><div class="g-field-head"><label>有效成片时长（秒，建议 ≤15）</label>${canSync ? groupSyncButtonHtml('frames', '把组1的有效成片时长同步到后续组（无缝组按可用帧档位对齐）') : ''}</div><input type="number" data-f="sec" step="0.1" min="0.5" value="${((g.frames || 73) / 24).toFixed(2)}">
      <div class="muted g-sec-hint"></div></div>
    <div class="seed-field"><div class="g-field-head"><label>Seed（随机种子）</label>${canSync ? groupSyncButtonHtml('seed', '把组1的 Seed 数值与随机方式同步到后续组') : ''}</div>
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
      renderGroups(g.id);
    };
  });

  // 🔗 无缝衔接（第 2 组起可选）：后端先把接力源最后39帧画面+音轨裁成独立锚片，
  // 再把这个锚片交给 extend 做音视频同锁；上传接力视频优先于上一组视频。
  if (idx > 0) {
    const seam = el(`<div class="relay-box" data-relay-gid="${g.id}">
      <div class="relay-head" style="display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap">
        <label class="relay-toggle grow"><input type="checkbox" ${g.seamless ? 'checked' : ''}>
          <span>🔗 无缝衔接 — 取接力源末尾39帧（画面+音轨）生成独立锚片并音视频同锁接力；生成结果开头自带39帧重叠，稍后可在「剪辑台」逐段选择裁前/裁后</span></label>
        ${canSyncSeamless ? groupSyncButtonHtml('seamless', '把本组的无缝衔接开关（开/关）同步到后续组；不复制自定义接力视频') : ''}
      </div>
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
      // Update this card in place. Re-rendering every group on this toggle used
      // to move the page away from the group being edited in long projects.
      tools.style.display = g.seamless ? 'flex' : 'none';
      refreshRelaySourceLabels();
      updSec();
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
        renderGroups(g.id);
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
      renderGroups(g.id);
    };
    body.appendChild(seam);
  }

  // 📌 中间帧锚定（AddGuide 式，作用同 ComfyUI minimaxh3 AddGuide 节点）
  body.appendChild(groupPinsSection(g));
  body.appendChild(groupAdvancedSection(g, idx));

  const go = el('<button class="btn ok" style="padding:11px;margin-top:10px">🎬 生成本组视频（加入队列）</button>');
  go.onclick = () => submitGroup(g, idx);
  body.appendChild(go);
  if (hasSyncButtons) {
    card.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-group-sync]');
      if (!btn || !card.contains(btn)) return;
      e.preventDefault();
      e.stopPropagation();
      const key = btn.dataset.groupSync;
      requestGroupSync(key, g);
    });
  }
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
      renderGroups(g.id);
    };
    chip.querySelector('.rm').onclick = () => {
      g.pins.splice(i, 1);
      saveProject({ settings: st() });
      renderGroups(g.id);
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
    renderGroups(g.id);
  };
  dz.onclick = () => input.click();
  dz.appendChild(input);
  row.appendChild(dz);
  return box;
}

// ── Tela 官方高级能力（项目工作台内）──────────────────────────────────────
// 这些都直接进入 Tela /v1/videos 的 render 选项；文件统一经 /api/upload 存到
// 当前项目 refs/，保存到生成组后由 buildGroupParams 进入任务快照。
// 每个高级模块在组对象上有一个显式启用状态（g.adv_enabled[key]）。
// 老项目没有这个字段时，按旧版的“填写即生效”规则推断一次；之后以显式开关为准。
// 关闭模块只影响校验/提交，绝不清空用户已经填好的参数。
const ADV_MODULE_DEFS = [
  { key: 'frames', label: '首帧 / 尾帧', fields: ['first_frame', 'last_frame', 'keyframe_until'],
    infer: (g) => !!(advPathOf(g.first_frame) || advPathOf(g.last_frame) ||
      (advHasValue(g.keyframe_until) && Number(g.keyframe_until) !== 0)) },
  { key: 'anyflow', label: 'AnyFlow 2.0', fields: ['anyflow_mode'],
    infer: (g) => !!String(g.anyflow_mode || '').trim() },
  { key: 'pih3_dwd', label: 'pi-H3 DWD', fields: ['pih3_dwd'],
    infer: (g) => !!String(g.pih3_dwd || '').trim() },
  { key: 'fasth3', label: 'FastH3 Omni', fields: ['fasth3_omni'],
    infer: (g) => !!String(g.fasth3_omni || '').trim() },
  { key: 'plato', label: 'Plato Keys', fields: ['plato_mode'],
    infer: (g) => !!String(g.plato_mode || '').trim() },
  { key: 'extend', label: 'Extend 续写', fields: ['extend_video', 'extend_frames', 'extend_at', 'extend_tail', 'extend_no_audio', 'extend_soft'],
    infer: (g) => !!advPathOf(g.extend_video) },
  { key: 'control', label: 'ControlNet', fields: ['control_enabled', 'control_model', 'control_guide', 'control_strength', 'control_start', 'control_end'],
    infer: (g) => !!g.control_enabled },
  { key: 'remake', label: 'Viggle Remake', fields: ['remake_enabled', 'remake_model'],
    infer: (g) => !!g.remake_enabled },
  { key: 'edit', label: '局部重绘 / FaceFix', fields: ['edit_canvas', 'edit_mask', 'edit_denoise', 'edit_diff', 'edit_facefix', 'edit_keep_audio', 'edit_mask_invert', 'edit_mask_grow', 'edit_mask_feather'],
    infer: (g) => !!(advPathOf(g.edit_canvas) || advPathOf(g.edit_mask) || g.edit_facefix) },
  { key: 'window', label: '长视频窗口化', fields: ['win_enabled', 'win_frames', 'win_overlap', 'win_blend', 'win_rope'],
    infer: (g) => !!g.win_enabled },
  { key: 'prefix', label: '前缀噪声增强', fields: ['prefix_noise_aug'],
    infer: (g) => advHasValue(g.prefix_noise_aug) && Number(g.prefix_noise_aug) !== 0 },
  { key: 'latent', label: '潜空间放大 / 二采', fields: ['lu_mode', 'lu_model', 'lu_size', 'lu_scale', 'lu_split', 'lu_denoise', 'lu_steps', 'lu_sampler', 'lu_spark_warmup', 'lu_adapter', 'lu_canvas'],
    infer: (g) => { const m = String(g.lu_mode || 'off').trim().toLowerCase(); return !!m && m !== 'off'; } },
  { key: 'audio', label: '音频模式（高级覆盖）', fields: ['audio_mode', 'audio_custom', 'audio_range', 'dub_video'],
    infer: (g) => String(g.audio_mode || 'auto') !== 'auto' || !!advPathOf(g.audio_custom) || !!advPathOf(g.dub_video) },
  { key: 'guidance', label: 'Guidance / SLG / Dial', fields: ['guidance', 'slg', 'dial'],
    infer: (g) => !!(advHasValue(g.guidance) || advHasValue(g.slg) || advHasValue(g.dial)) },
  { key: 'dials', label: 'H3 Dials', fields: ['dial_rack'],
    infer: (g) => (Array.isArray(g.dial_rack) ? g.dial_rack : []).some(d => d && String(d.name || '').trim()) },
  { key: 'refadv', label: 'Ref 高级控制', fields: ['ref_tokens', 'ref_vlm_drop', 'guide_megapixels', 'sheet_megapixels', 'ref_mask'],
    infer: (g) => !!(advHasValue(g.ref_tokens) || advHasValue(g.ref_vlm_drop) ||
      advHasValue(g.guide_megapixels) || advHasValue(g.sheet_megapixels) || advPathOf(g.ref_mask)) },
  { key: 'cache', label: '缓存 / 内核 / Spectral', fields: ['step_cache', 'step_cache_thresh', 'step_cache_alpha', 'reuse', 'reuse_blocks', 'reuse_anchor', 'reuse_schedule', 'ref_cache', 'swiglu_quant', 'spark_reblock_reuse', 'spectral'],
    infer: (g) => ['step_cache', 'step_cache_thresh', 'step_cache_alpha', 'reuse', 'reuse_blocks', 'reuse_anchor', 'reuse_schedule', 'ref_cache', 'swiglu_quant', 'spark_reblock_reuse', 'spectral'].some(k => advHasValue(g[k])) },
  { key: 'tune', label: 'Spark / 输出编码', fields: ['spark_warmup', 'spark_min_rows', 'video_codec', 'video_preset'],
    infer: (g) => ['spark_warmup', 'spark_min_rows', 'video_codec', 'video_preset'].some(k => advHasValue(g[k])) },
  { key: 'refmod', label: 'RefMod', fields: ['refmod_name', 'refmod_strength', 'refmod_copies'],
    infer: (g) => !!advHasValue(g.refmod_name) },
];
const ADV_MODULE_BY_KEY = new Map(ADV_MODULE_DEFS.map(m => [m.key, m]));

function advHasValue(v) {
  if (v === undefined || v === null || v === false) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') {
    if (v.path) return String(v.path).trim() !== '';
    return Object.keys(v).length > 0;
  }
  return true; // numbers, including 0, are explicit values
}
function advPathOf(v) {
  if (!v) return '';
  if (typeof v === 'string') return v.trim();
  return String(v.path || '').trim();
}
function advEnsureState(g) {
  if (!g || typeof g !== 'object') return g;
  const map = (g.adv_enabled && typeof g.adv_enabled === 'object' && !Array.isArray(g.adv_enabled))
    ? g.adv_enabled : {};
  for (const m of ADV_MODULE_DEFS) {
    if (typeof map[m.key] !== 'boolean') map[m.key] = !!m.infer(g);
  }
  g.adv_enabled = map;
  return g;
}
function advEnabled(g, key) {
  advEnsureState(g);
  return !!g.adv_enabled[key];
}
function advSetEnabled(g, key, on) {
  advEnsureState(g);
  g.adv_enabled[key] = !!on;
  if (!on) {
    // These three used to be the activation checkboxes. Keep the legacy
    // fields consistent with the new card switch; all other data is untouched.
    if (key === 'control') g.control_enabled = false;
    else if (key === 'remake') g.remake_enabled = false;
    else if (key === 'window') g.win_enabled = false;
    return;
  }
  if (key === 'control') {
    g.control_enabled = true;
    if (g.control_strength === undefined || g.control_strength === null) g.control_strength = 1;
    if (g.control_start === undefined || g.control_start === null) g.control_start = 0;
    if (g.control_end === undefined || g.control_end === null) g.control_end = 1;
  } else if (key === 'remake') {
    g.remake_enabled = true;
  } else if (key === 'window') {
    g.win_enabled = true;
    if (g.win_frames === undefined || g.win_frames === null) g.win_frames = 90;
    if (g.win_overlap === undefined || g.win_overlap === null) g.win_overlap = 22;
    if (!g.win_blend) g.win_blend = 'auto';
    if (!g.win_rope) g.win_rope = 'local';
  } else if (key === 'anyflow') {
    if (!String(g.anyflow_mode || '').trim() || g.anyflow_mode === 'off') g.anyflow_mode = 'ref2va';
  } else if (key === 'pih3_dwd') {
    if (!String(g.pih3_dwd || '').trim() || g.pih3_dwd === 'off') g.pih3_dwd = '4step';
  } else if (key === 'fasth3') {
    if (!String(g.fasth3_omni || '').trim() || g.fasth3_omni === 'off') g.fasth3_omni = 'on';
  } else if (key === 'plato') {
    if (!String(g.plato_mode || '').trim() || g.plato_mode === 'off') {
      const p = ((models && models.plato_profiles) || [])[0];
      g.plato_mode = p ? String(p.id || p.mode || '2b') : '2b';
    }
  } else if (key === 'latent') {
    if (!['refine', 'split', 'upscale_only', 'same_size'].includes(String(g.lu_mode || ''))) g.lu_mode = 'refine';
  }
}
function advEffectiveGroup(g) {
  if (!g || typeof g !== 'object') return g;
  advEnsureState(g);
  const eff = { ...g, adv_enabled: { ...g.adv_enabled } };
  for (const m of ADV_MODULE_DEFS) {
    if (!g.adv_enabled[m.key]) {
      for (const k of m.fields) delete eff[k];
    } else if (m.key === 'control') {
      eff.control_enabled = true;
    } else if (m.key === 'remake') {
      eff.remake_enabled = true;
    } else if (m.key === 'window') {
      eff.win_enabled = true;
    }
  }
  return eff;
}
function advModuleHasData(g, key) {
  const m = ADV_MODULE_BY_KEY.get(key);
  return !!m && m.fields.some(k => advHasValue(g[k]));
}
function advStateError(g) {
  const req = (key, field, msg) => advEnabled(g, key) && !String(g[field] || '').trim() ? msg : '';
  return req('anyflow', 'anyflow_mode', 'AnyFlow 2.0 已启用，请选择 Ref2VA 或 T2VA 模式')
    || req('pih3_dwd', 'pih3_dwd', 'pi-H3 DWD 已启用，请选择 4 步或 2 步模式')
    || req('fasth3', 'fasth3_omni', 'FastH3 Omni 已启用，请选择 FastH3 模式')
    || req('plato', 'plato_mode', 'Plato Keys 已启用，请选择小文本编码器模式')
    || (advEnabled(g, 'latent') && !['refine', 'split', 'upscale_only', 'same_size'].includes(String(g.lu_mode || ''))
      ? '潜空间放大 / 二采已启用，请选择精修、split、只放大或同尺寸精修模式' : '');
}
function advModuleWarnings(g) {
  const out = [];
  const add = (key, msg) => {
    const m = ADV_MODULE_BY_KEY.get(key);
    if (m) out.push(`${m.label}：${msg}`);
  };
  for (const m of ADV_MODULE_DEFS) {
    if (!advEnabled(g, m.key)) continue;
    if (m.key === 'frames') {
      if (!advPathOf(g.first_frame) && !advPathOf(g.last_frame) && !(Number(g.keyframe_until) > 0)) {
        add(m.key, '未上传首帧/尾帧，也未填写 keyframe-until（>0），本模块不会生效');
      }
    } else if (m.key === 'extend') {
      if (!advPathOf(g.extend_video)) add(m.key, '未上传续写源视频，本模块不会生效');
    } else if (m.key === 'edit') {
      if (!advPathOf(g.edit_canvas)) {
        add(m.key, advPathOf(g.edit_mask) ? '只有遮罩、没有画布，校验不会通过' : '未上传画布，本模块不会生效');
      }
    } else if (m.key === 'prefix') {
      if (!advHasValue(g.prefix_noise_aug)) add(m.key, '尚未填写 prefix-noise-aug（>0 才生效）');
    } else if (m.key === 'audio') {
      const mode = String(g.audio_mode || 'auto');
      const custom = advPathOf(g.audio_custom);
      const dub = advPathOf(g.dub_video);
      if (mode === 'auto' && !custom && !dub) {
        add(m.key, advHasValue(g.audio_range)
          ? '音轨区间要配合外部音轨使用，当前不会生效'
          : '当前为自动模式且未填外部音轨 / Dub，等同普通音频生成');
      }
    } else if (m.key === 'guidance') {
      if (!advHasValue(g.guidance) && !advHasValue(g.slg) && !advHasValue(g.dial)) {
        add(m.key, 'guidance / slg / dial 都为空，本模块不会生效');
      }
    } else if (m.key === 'dials') {
      if (!(Array.isArray(g.dial_rack) && g.dial_rack.some(d => d && String(d.name || '').trim()))) {
        add(m.key, 'Dial Rack 为空，本模块不会生效');
      }
    } else if (m.key === 'refadv') {
      if (!['ref_tokens', 'ref_vlm_drop', 'guide_megapixels', 'sheet_megapixels', 'ref_mask'].some(k => advHasValue(g[k]))) {
        add(m.key, '没有填写任何参考素材高级覆盖，本模块不会生效');
      }
    } else if (m.key === 'cache') {
      if (!['step_cache', 'step_cache_thresh', 'step_cache_alpha', 'reuse', 'reuse_blocks', 'reuse_anchor', 'reuse_schedule', 'ref_cache', 'swiglu_quant', 'spark_reblock_reuse', 'spectral'].some(k => advHasValue(g[k]))) {
        add(m.key, '没有填写任何缓存 / 内核 / Spectral 覆盖，本模块不会生效');
      }
    } else if (m.key === 'tune') {
      if (!['spark_warmup', 'spark_min_rows', 'video_codec', 'video_preset'].some(k => advHasValue(g[k]))) {
        add(m.key, '没有填写任何 Spark 或输出编码覆盖，本模块不会生效');
      }
    } else if (m.key === 'refmod') {
      if (!advHasValue(g.refmod_name)) add(m.key, '尚未选择 RefMod，本模块不会生效');
    }
  }
  return out;
}
function advModuleDetail(g, key) {
  const s = (v) => String(v ?? '').trim();
  if (key === 'frames') {
    const bits = [];
    if (advPathOf(g.first_frame)) bits.push('首帧');
    if (advPathOf(g.last_frame)) bits.push('尾帧');
    if (Number(g.keyframe_until) > 0) bits.push(`keyframe ${s(g.keyframe_until)}`);
    return bits.join(' + ');
  }
  if (key === 'anyflow') return s(g.anyflow_mode);
  if (key === 'pih3_dwd') return s(g.pih3_dwd);
  if (key === 'fasth3') return '8 步 PDD';
  if (key === 'plato') return s(g.plato_mode);
  if (key === 'extend') return _fileNameOf(g.extend_video?.path || '');
  if (key === 'control') return _fileNameOf(g.control_model || '');
  if (key === 'remake') return _fileNameOf(g.remake_model || '');
  if (key === 'edit') return g.edit_facefix ? 'FaceFix' : _fileNameOf(g.edit_canvas?.path || '');
  if (key === 'window') return `${s(g.win_frames) || '—'} 帧窗`;
  if (key === 'prefix') return s(g.prefix_noise_aug);
  if (key === 'latent') {
    return ({ refine: '放大+精修', split: '两阶段拆分', upscale_only: '只放大', same_size: '同尺寸精修' })[String(g.lu_mode || '')] || s(g.lu_mode);
  }
  if (key === 'audio') {
    const mode = s(g.audio_mode) || 'auto';
    if (advPathOf(g.audio_custom)) return `外部音轨 · ${mode}`;
    if (advPathOf(g.dub_video)) return `Dub · ${mode}`;
    return mode;
  }
  if (key === 'guidance') return [s(g.guidance), s(g.slg), s(g.dial)].filter(Boolean).join(' / ');
  if (key === 'dials') return `${(Array.isArray(g.dial_rack) ? g.dial_rack : []).filter(d => d && String(d.name || '').trim()).length} 个`;
  if (key === 'refadv') return [s(g.ref_tokens), s(g.ref_vlm_drop)].filter(Boolean).join(' / ');
  if (key === 'cache' || key === 'tune') {
    const m = ADV_MODULE_BY_KEY.get(key);
    return `${m.fields.filter(k => advHasValue(g[k])).length} 项覆盖`;
  }
  if (key === 'refmod') return s(g.refmod_name);
  return '';
}

function _advFileBox(g, key, label, accept, hint = '', afterUpload = null) {
  const cur = g[key];
  const wrap = el('<div class="adv-file"></div>');
  wrap.appendChild(el(`<div class="adv-file-label">${escHtml(label)}</div>`));
  const row = el('<div class="row adv-file-row"></div>');
  const name = el(`<span class="muted adv-file-name" title="${escHtml(cur?.path || '')}">${cur?.path ? escHtml(cur.name || String(cur.path).split(/[\\/]/).pop()) : '未选择'}</span>`);
  const btn = el(`<button type="button" class="btn small ghost">${cur?.path ? '更换' : '上传'}</button>`);
  const rm = el(`<button type="button" class="btn small ghost"${cur?.path ? '' : ' disabled'}>清除</button>`);
  const input = el(`<input type="file" accept="${accept}" style="display:none">`);
  row.append(btn, rm, name, input);
  wrap.appendChild(row);
  if (hint) wrap.appendChild(el(`<div class="muted adv-hint">${hint}</div>`));
  btn.onclick = () => input.click();
  input.onchange = async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    btn.disabled = true; btn.textContent = '上传中…';
    try {
      const up = await api.upload(f, pid, 'ref');
      g[key] = { path: up.path, url: up.url, name: f.name };
      if (typeof afterUpload === 'function') {
        try { await afterUpload(g[key], g); }
        catch (e) { toast(`上传后处理失败：${e.message}`, 'warn', 5000); }
      }
      saveProject({ settings: st() });
      toast(`已上传：${f.name}`, 'ok', 2500);
      renderGroups(g.id);
    } catch (e) {
      toast(`上传失败：${e.message}`, 'err', 6000);
      btn.disabled = false; btn.textContent = cur?.path ? '更换' : '上传';
    }
  };
  rm.onclick = () => {
    g[key] = null;
    saveProject({ settings: st() });
    renderGroups(g.id);
  };
  return wrap;
}

const VIDEO_PRESET_X264 = new Set(['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo']);
const VIDEO_PRESET_NVENC = new Set(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
function videoEncodeError(codec, preset) {
  const c = String(codec || '').trim().toLowerCase() || 'libx264';
  const p = String(preset || '').trim().toLowerCase();
  if (!['libx264', 'h264_nvenc', 'auto'].includes(c)) return 'video-codec 只支持 libx264、h264_nvenc 或 auto';
  if (p && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(p)) return 'video-preset 只能包含字母、数字、下划线和连字符';
  if (!p) return null;
  if (c === 'libx264' && !VIDEO_PRESET_X264.has(p)) return `video-preset '${p}' 不适用于 libx264（可用 ultrafast..placebo）`;
  if (c === 'h264_nvenc' && !VIDEO_PRESET_NVENC.has(p)) return `video-preset '${p}' 不适用于 h264_nvenc（可用 p1..p7）`;
  if (c === 'auto' && !VIDEO_PRESET_X264.has(p) && !VIDEO_PRESET_NVENC.has(p)) return `video-preset '${p}' 不是 Tela 支持的编码预设`;
  return null;
}

function _advNum(card, g, label, key, def = '', attrs = '', hint = '') {
  const cur = (g[key] !== undefined && g[key] !== null) ? g[key] : def;
  const wrap = el(`<div class="adv-field"><label>${escHtml(label)}</label><input type="number" value="${escHtml(String(cur ?? ''))}" ${attrs}></div>`);
  const input = wrap.querySelector('input');
  input.onchange = () => {
    const raw = input.value.trim();
    g[key] = raw === '' ? null : Number(raw);
    if (g[key] !== null && Number.isNaN(g[key])) g[key] = null;
    saveProject({ settings: st() });
  };
  if (hint) wrap.appendChild(el(`<div class="muted adv-hint">${hint}</div>`));
  card.appendChild(wrap);
  return input;
}

function _advText(card, g, label, key, def = '', placeholder = '', hint = '') {
  const value = (g[key] !== undefined && g[key] !== null) ? g[key] : def;
  const wrap = el(`<div class="adv-field"><label>${escHtml(label)}</label><input type="text" value="${escHtml(String(value))}" placeholder="${escHtml(placeholder)}"></div>`);
  const input = wrap.querySelector('input');
  input.onchange = () => { g[key] = input.value.trim(); saveProject({ settings: st() }); };
  if (hint) wrap.appendChild(el(`<div class="muted adv-hint">${hint}</div>`));
  card.appendChild(wrap);
  return input;
}

function _advSelect(card, g, label, key, options, def = '', hint = '') {
  const cur = (g[key] !== undefined && g[key] !== null) ? String(g[key]) : String(def ?? '');
  const wrap = el(`<div class="adv-field"><label>${escHtml(label)}</label><select></select></div>`);
  const sel = wrap.querySelector('select');
  sel.innerHTML = options.map(([v, t]) => `<option value="${escHtml(v)}">${escHtml(t)}</option>`).join('');
  if (Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
  sel.onchange = () => { g[key] = sel.value; saveProject({ settings: st() }); };
  if (hint) wrap.appendChild(el(`<div class="muted adv-hint">${hint}</div>`));
  card.appendChild(wrap);
  return sel;
}

function _advCheck(card, g, label, key, hint = '') {
  const wrap = el('<label class="adv-check"></label>');
  const cb = el('<input type="checkbox">');
  cb.checked = !!g[key];
  cb.onchange = () => {
    g[key] = cb.checked;
    if (key === 'win_enabled' && cb.checked) {
      if (g.win_frames === undefined || g.win_frames === null) g.win_frames = 90;
      if (g.win_overlap === undefined || g.win_overlap === null) g.win_overlap = 22;
      if (!g.win_blend) g.win_blend = 'auto';
      if (!g.win_rope) g.win_rope = 'local';
    }
    if (key === 'control_enabled' && cb.checked) {
      if (g.control_strength === undefined || g.control_strength === null) g.control_strength = 1;
      if (g.control_start === undefined || g.control_start === null) g.control_start = 0;
      if (g.control_end === undefined || g.control_end === null) g.control_end = 1;
    }
    saveProject({ settings: st() });
  };
  wrap.append(cb, el(`<span>${escHtml(label)}</span>`));
  if (hint) wrap.title = hint;
  card.appendChild(wrap);
  return cb;
}

function advAudioValue(g) {
  g = advEffectiveGroup(g);
  const mode = String(g.audio_mode || 'auto');
  if (mode === 'none') return 'none';
  if (g.dub_video?.path && mode === 'auto' && !g.audio_custom?.path && !g.edit_keep_audio) return undefined;
  if (g.audio_custom?.path) {
    const range = String(g.audio_range || '').trim();
    return g.audio_custom.path + (range ? ':' + range : '');
  }
  if (g.edit_keep_audio && g.edit_canvas?.path) return g.edit_canvas.path;
  // Standalone audio refs default to voice/timbre reference (generate): the
  // model speaks the prompted lines in that voice.  Only the explicit
  // "音频驱动（口播）" switch turns the audio into a lip-sync soundtrack.
  if ((g.refs?.audio || []).length) return g.audio_ref_drive ? 'forced' : 'generate';
  if (mode === 'forced') return 'forced';
  if (mode === 'generate') return 'generate';
  return 'generate';
}

function groupAdvancedSection(g, idx) {
  const s = st();
  const advSyncTargets = (s.gen_groups || []).length - 1;
  const canSyncAdvanced = idx === 0 && advSyncTargets > 0;
  advEnsureState(g);
  let refreshAdv = () => {};
  const cardSyncers = [];
  const details = el(`<details class="adv-details"${g.adv_open ? ' open' : ''}>
<summary><span class="adv-summary-title">🧪 Tela 官方高级功能</span><span class="adv-count-badge">未启用</span>${canSyncAdvanced ? groupSyncButtonHtml('advanced', '把组1的全部 Tela 官方高级功能（启用状态和保留参数，不含中间帧锚定）同步到后续组') : ''}<span class="muted adv-summary-open">点击展开 / 收起</span></summary>
    <div class="adv-apply-bar">
      <div class="adv-summary-line"><b>已启用摘要</b><div class="adv-summary" aria-live="polite"></div></div>
      <div class="adv-apply-row">
        <button type="button" class="btn small ok adv-apply">✓ 应用并校验本组高级设置</button>
        <span class="muted adv-apply-note">只提交已启用的卡片；点击「启用」会展开设置，关闭时自动收起并保留参数。</span>
      </div>
      <div class="adv-apply-result" role="status" hidden></div>
    </div>
    <div class="adv-grid"></div>
  </details>`);
  details.addEventListener('toggle', () => {
    g.adv_open = details.open;
    saveProject({ settings: st() });
  });
  const grid = details.querySelector('.adv-grid');
  const summaryBadge = details.querySelector('.adv-count-badge');
  const summaryEl = details.querySelector('.adv-summary');
  const resultEl = details.querySelector('.adv-apply-result');
  const applyBtn = details.querySelector('.adv-apply');
  const addCard = (key, title, hint = '') => {
    const enabled = advEnabled(g, key);
    const card = el(`<div class="adv-card col${enabled ? '' : ' adv-off'}" data-adv-mod="${escHtml(key)}"></div>`);
    const head = el('<div class="adv-card-head"></div>');
    head.appendChild(el(`<div class="adv-title grow">${escHtml(title)}</div>`));
    head.appendChild(el('<span class="adv-state"></span>'));
    const sw = el('<label class="adv-switch" title="决定本卡片是否参与校验和提交；启用后展开设置，关闭后收起并保留参数"><input type="checkbox"><span>启用</span></label>');
    const swInput = sw.querySelector('input');
    swInput.checked = enabled;
    swInput.setAttribute('aria-label', `启用 ${title}`);
    head.appendChild(sw);
    card.appendChild(head);
    if (hint) {
      const hintEl = el(`<div class="muted adv-hint adv-card-hint">${escHtml(hint)}</div>`);
      hintEl.hidden = !enabled;
      card.appendChild(hintEl);
    }
    const body = el('<div class="adv-body"></div>');
    body.hidden = !enabled;
    body.inert = !enabled;
    if (!enabled) body.setAttribute('aria-hidden', 'true');
    card.appendChild(body);
    grid.appendChild(card);
    swInput.onchange = () => {
      advSetEnabled(g, key, swInput.checked);
      saveProject({ settings: st() });
      refreshAdv();
    };
    return body;
  };

  // 首帧 / 尾帧 / keyframe-until
  const frameCard = addCard('frames', '🎞 首帧 / 尾帧（FL2VA / I2V）', '需要 FL2VA 或混合 FL2VA+Ref2VA 主模型；纯 Ref2VA 模型不支持。');
  frameCard.appendChild(_advFileBox(g, 'first_frame', '首帧图', 'image/*'));
  frameCard.appendChild(_advFileBox(g, 'last_frame', '尾帧图', 'image/*'));
  _advNum(frameCard, g, 'keyframe-until（0–1；留空默认）', 'keyframe_until', '', 'step="0.05" min="0" max="1"', 'pins/关键帧在 sigma 低于该值后不再强制；常用于 Viggle Remake（默认 0.9）。');

  // AnyFlow 2.0 4-step basis
  const afCard = addCard('anyflow', '⚡ AnyFlow 2.0（4 步加速）', '官方 Apache-2.0 4-step basis：临时切到 H3 Ref2VA / FL2VA 基座并只加载 AnyFlow LoRA（:fold），强制 euler / 4 步 / CFG 1 / shift 12/3 / spark；下一组自动恢复项目模型与 LoRA。仅支持普通单程（refs / RefMod / 音频）；不支持首尾帧、pins、ControlNet、窗口化、局部重绘/FaceFix、Extend、Remake、Latent/TaoMate、Guidance/SLG/Dial、Dials、Dub、无缝接力、FastH3 Omni。');
  const afWrap = el('<div class="adv-field"><label>AnyFlow 2.0 模式</label></div>');
  const afSel = el(`<select id="af-mode"><option value="">请选择 AnyFlow 模式…</option><option value="ref2va">Ref2VA · 参考图/视频 4 步</option><option value="t2va">T2VA · 文生视频 4 步</option></select>`);
  afSel.value = g.anyflow_mode || '';
  afWrap.appendChild(afSel);
  afCard.appendChild(afWrap);
  const afHint = el(`<div class="muted adv-hint">${escHtml(anyflow2Hint(g.anyflow_mode))}</div>`);
  afSel.onchange = () => { g.anyflow_mode = afSel.value; saveProject({ settings: st() }); afHint.textContent = anyflow2Hint(g.anyflow_mode); };
  afCard.appendChild(afHint);
  cardSyncers.push(() => { afSel.value = g.anyflow_mode || ''; afHint.textContent = anyflow2Hint(g.anyflow_mode); });

  // pi-H3 1.5 DWD decoder-free distillation
  const dwdCard = addCard('pih3_dwd', '🎞 pi-H3 1.5 DWD（无 VAE 直出）', 'Stanford pi-H3 1.5：临时切到 H3 FL2VA 基座，启动 serve 时加载 DWD 适配器（不加载项目 LoRA），强制 piflow / 2 或 4 步 / CFG 1 / shift 12/3 / spark；跳过 2.4B Video VAE 直接输出像素，支持首帧 / 尾帧与同步音频；下一组自动恢复项目模型与 LoRA。仅支持纯文字 / 首帧 / 尾帧；不支持图片/视频/音频参考、RefMod、pins、ControlNet、窗口化、局部重绘/FaceFix、Extend、Remake、Latent/TaoMate、Guidance/SLG/Dial、Dials、Dub、无缝接力、外部音轨、FastH3 Omni。');
  const dwdWrap = el('<div class="adv-field"><label>pi-H3 DWD 模式</label></div>');
  const dwdSel = el(`<select id="pih3-dwd-mode"><option value="">请选择 pi-H3 DWD 模式…</option><option value="4step">4 步 DWD · 无 VAE</option><option value="2step">2 步 DWD · 无 VAE</option></select>`);
  dwdSel.value = g.pih3_dwd || '';
  dwdWrap.appendChild(dwdSel);
  dwdCard.appendChild(dwdWrap);
  const dwdHint = el(`<div class="muted adv-hint">${escHtml(pih3DwdHint(g.pih3_dwd))}</div>`);
  dwdSel.onchange = () => { g.pih3_dwd = dwdSel.value; saveProject({ settings: st() }); dwdHint.textContent = pih3DwdHint(g.pih3_dwd); };
  dwdCard.appendChild(dwdHint);
  cardSyncers.push(() => { dwdSel.value = g.pih3_dwd || ''; dwdHint.textContent = pih3DwdHint(g.pih3_dwd); });

  // FastH3 Omni 8-step PDD
  const fastCard = addCard('fasth3', '🚀 FastH3 Omni（8 步 PDD 加速）', 'FastVideo FastH3 Omni（32-bin PDD）：临时切到 fasth3_*.safetensors checkpoint，不加载项目 LoRA；强制 steps=8、清除 knots（Comfy checkpoint 的 32-bin PDD head 未带 pdd_sigmas，Tela 无 steps 时会默认 6 步），并强制 euler / CFG 1 / shift 12/3 / spark。支持文本与有序图片/视频/音频参考（及 RefMod），下一普通任务自动恢复项目模型与 LoRA。首版不支持首帧/尾帧、pins、ControlNet、窗口化、局部重绘/FaceFix、Extend、Remake、Latent/TaoMate、Guidance/SLG/Dials、Dub、无缝接力与外部音轨。');
  const fastWrap = el('<div class="adv-field"><label>FastH3 Omni 模式</label></div>');
  const fastSel = el(`<select id="fasth3-mode"><option value="">请选择 FastH3 模式…</option><option value="on">FastH3 Omni · PDD 8 步</option></select>`);
  fastSel.value = g.fasth3_omni || '';
  fastWrap.appendChild(fastSel);
  fastCard.appendChild(fastWrap);
  const fastHintEl = el(`<div class="muted adv-hint">${escHtml(fastH3Hint(g.fasth3_omni))}</div>`);
  fastSel.onchange = () => { g.fasth3_omni = fastSel.value; saveProject({ settings: st() }); fastHintEl.textContent = fastH3Hint(g.fasth3_omni); };
  fastCard.appendChild(fastHintEl);
  cardSyncers.push(() => { fastSel.value = g.fasth3_omni || ''; fastHintEl.textContent = fastH3Hint(g.fasth3_omni); });

  // Plato Keys: small Qwen3-VL encoder + calibrated projection.
  const platoCard = addCard('plato', '🧠 Plato Keys（小文本编码器）', '把 32B 文本编码器临时换成 Qwen3-VL-2B/4B/8B（HF BF16 目录，或本机已安装的 NVFP4 自包含编码器），并加载对应的 qwen3vl_*_to_h3_32b Ridge key；下一普通任务自动恢复项目 32B 编码器。仅支持普通生成组；暂不能与 Viggle Remake、AnyFlow 2.0、pi-H3 1.5 DWD、FastH3 Omni 同时使用，原生多镜头与 Latent 交接也会拒绝 Plato 组。');
  const platoWrap = el('<div class="adv-field"><label>Plato Keys 模式</label></div>');
  const platoProfiles = (models && models.plato_profiles) || [];
  const platoOpts = ['<option value="">请选择 Plato 编码器模式…</option>'];
  for (const m of ['2b', '4b', '8b']) {
    const list = platoProfiles.filter(p => String(p.mode || '').toLowerCase() === m);
    const base = list.find(p => String(p.quant || 'bf16').toLowerCase() === 'bf16');
    platoOpts.push(`<option value="${escHtml(base?.id || m)}">${escHtml(`Qwen3-VL-${m.toUpperCase()} + Plato key${base ? '' : '（未安装）'}`)}</option>`);
    for (const qp of list.filter(p => String(p.quant || 'bf16').toLowerCase() !== 'bf16')) {
      const q = String(qp.quant || '').toLowerCase();
      platoOpts.push(`<option value="${escHtml(qp.id || `${m}_${q}`)}">${escHtml(`Qwen3-VL-${m.toUpperCase()} ${q.toUpperCase()} + Plato key`)}</option>`);
    }
  }
  const platoSel = el(`<select id="plato-mode">${platoOpts.join('')}</select>`);
  platoSel.value = g.plato_mode || '';
  platoWrap.appendChild(platoSel);
  platoCard.appendChild(platoWrap);
  const platoHintEl = el(`<div class="muted adv-hint">${escHtml(platoHint(g.plato_mode))}</div>`);
  platoSel.onchange = () => { g.plato_mode = platoSel.value; saveProject({ settings: st() }); platoHintEl.textContent = platoHint(g.plato_mode); };
  platoCard.appendChild(platoHintEl);
  cardSyncers.push(() => { platoSel.value = g.plato_mode || ''; platoHintEl.textContent = platoHint(g.plato_mode); });

  // 完整 Extend 续写
  const extCard = addCard('extend', '⏩ 视频续写 Extend', '官方 --extend：把已有视频作为续写锚点；不开启本组“无缝衔接”时生效（二选一）。');
  extCard.appendChild(_advFileBox(g, 'extend_video', '续写源视频', 'video/*', '视频文件默认锁开头；需要从尾部续写请勾选 :tail。'));
  _advNum(extCard, g, '锁定帧数（留空=Tela 默认）', 'extend_frames', '', 'min="1"');
  _advNum(extCard, g, '起始帧位 at=（留空不指定）', 'extend_at', '', 'min="0"');
  _advCheck(extCard, g, '尾部续写（:tail）', 'extend_tail');
  _advCheck(extCard, g, '不带音频（:no-audio）', 'extend_no_audio');
  _advCheck(extCard, g, '宽松帧位（:soft）', 'extend_soft');

  // ControlNet
  const cnCard = addCard('control', '🕹 ControlNet 结构控制（姿态 / 深度 / 线稿）', '与窗口化、步缓存、ref-cache、ref-tokens pcrg、局部重绘/FaceFix 不兼容；Tela 会拒绝冲突组合。');
  const cnList = (models && models.controlnet_models) || [];
  const cnWrap = el('<div class="adv-field"><label>ControlNet 模型</label></div>');
  const cnSel = el('<select></select>');
  cnSel.innerHTML = `<option value="">请选择模型…</option>` +
    cnList.map(f => `<option value="${escHtml(f.name)}">${escHtml(f.name)}${f.size_mb ? ' · ' + (f.size_mb / 1024).toFixed(2) + ' GB' : ''}</option>`).join('') +
    (g.control_model && !cnList.some(f => f.name === g.control_model) ? `<option value="${escHtml(g.control_model)}">${escHtml(g.control_model)}</option>` : '');
  cnSel.value = g.control_model || '';
  cnSel.onchange = () => { g.control_model = cnSel.value; saveProject({ settings: st() }); };
  cnWrap.appendChild(cnSel);
  cnCard.appendChild(cnWrap);
  cnCard.appendChild(_advFileBox(g, 'control_guide', '控制引导图/视频（姿态、深度、线稿）', 'image/*,video/*'));
  _advNum(cnCard, g, '强度（默认 1.0）', 'control_strength', 1.0, 'step="0.05" min="0"', 'ControlNet 引导强度。');
  _advNum(cnCard, g, '起始（默认 0）', 'control_start', 0.0, 'step="0.05" min="0" max="1"');
  _advNum(cnCard, g, '结束（默认 1）', 'control_end', 1.0, 'step="0.05" min="0" max="1"');
  if (!cnList.length) cnCard.appendChild(el('<div class="muted adv-hint">未找到 H3 ControlNet 模型：请把 *.safetensors 放到 models/model_patches/（或 ComfyUI 的 model_patches/）后刷新项目。</div>'));

  // Viggle Remake（换人 / 视频编辑）
  const remakeCard = addCard('remake', '🎭 Viggle Remake（换人 / 视频编辑）',
    'Remake 需要专用完整模型：swap 模型做换人、edit 模型做视频编辑；官方 INT8 约 21 GB/个（全保真，本机已安装），低显存 INT4 约 11.77 GB/个。放到 models/diffusion_models/ 后刷新项目。开启后本组临时使用 Remake 模型和对应量化、停用项目 LoRA，下一组自动恢复项目原模型。');
  const rmkList = (models && models.remake_models) || [];
  const rmkWrap = el('<div class="adv-field"><label>Remake 专用模型</label></div>');
  const rmkSel = el('<select></select>');
  rmkSel.innerHTML = `<option value="">请选择 Remake 模型…</option>` +
    rmkList.map(f => `<option value="${escHtml(f.path || f.name)}">${escHtml(f.name)}${f.size_mb ? ' · ' + (f.size_mb / 1024).toFixed(2) + ' GB' : ''}</option>`).join('') +
    (g.remake_model && !rmkList.some(f => (f.path || f.name) === g.remake_model)
      ? `<option value="${escHtml(g.remake_model)}">${escHtml(String(g.remake_model).split(/[\\/]/).pop())}</option>` : '');
  rmkSel.value = g.remake_model || '';
  rmkSel.onchange = () => { g.remake_model = rmkSel.value; saveProject({ settings: st() }); };
  rmkWrap.appendChild(rmkSel);
  remakeCard.appendChild(rmkWrap);
  remakeCard.appendChild(el('<div class="muted adv-hint">本组「视频参考」必须恰好 1 个且带音轨（guide 视频），至少 1 个「图片参考」或视觉 RefMod 作角色表；guide 帧数需 ≥ 输出帧数。首帧/尾帧和中间帧锚定（pins）官方支持，Remake Edit 常用 pins 锁定关键帧。本组固定 euler / 6 步 / CFG 1 / 官方 knots / audio=forced / spark=on，keyframe-until 默认 0.9（可在首帧/尾帧卡片里覆盖）。本工作台要求 Remake 单独使用：暂不与 FaceFix、局部重绘画布/遮罩、ControlNet、窗口化、Guidance/SLG/Dial、Extend/无缝接力、Dub、prefix-noise-aug、外部音轨或音频模式组合。</div>'));
  if (!rmkList.length) remakeCard.appendChild(el('<div class="muted adv-hint">未找到 Remake 模型。需要 viggle-remake-swap-int4.safetensors（换人）和/或 viggle-remake-edit-int4.safetensors（编辑），每个约 11.77 GB；官方 INT8 文件名为 viggle_remake_swap_pruned_int8_convrot.safetensors / viggle_remake_edit_pruned_int8_convrot.safetensors。放到 models/diffusion_models/ 后刷新页面。</div>'));

  // 局部重绘 / FaceFix
  const editCard = addCard('edit', '🖌 局部重绘 / FaceFix', '白色遮罩=重绘，黑色=保留，灰色=羽化混合；视频重绘可用“保留画布原声”。FaceFix 必须同时有画布和遮罩。');
  editCard.appendChild(_advFileBox(g, 'edit_canvas', '画布（图片/视频）', 'image/*,video/*'));
  editCard.appendChild(_advFileBox(g, 'edit_mask', '遮罩（灰度图/视频）', 'image/*,video/*'));
  _advNum(editCard, g, '重绘强度 denoise（0–1，默认 1.0）', 'edit_denoise', 1.0, 'step="0.05" min="0" max="1"', '0.55–0.75 更保留原画布结构。');
  const diffWrap = el('<div class="adv-field"><label>差分扩散 diff-diffusion</label><select><option value="auto">auto</option><option value="on">on</option><option value="off">off</option></select></div>');
  const diffSel = diffWrap.querySelector('select');
  diffSel.value = g.edit_diff || 'auto';
  diffSel.onchange = () => { g.edit_diff = diffSel.value; saveProject({ settings: st() }); };
  editCard.appendChild(diffWrap);
  _advCheck(editCard, g, 'FaceFix 人脸裁切重绘', 'edit_facefix', '自动裁切遮罩并高细节重绘后羽化贴回；需要遮罩和画布。');
  _advCheck(editCard, g, '保留画布原声（视频重绘）', 'edit_keep_audio', '把视频画布的原音轨作为 --audio。');
  _advCheck(editCard, g, '遮罩反相（:invert）', 'edit_mask_invert');
  _advNum(editCard, g, '遮罩扩张 grow（px）', 'edit_mask_grow', 0, 'min="0" max="256"');
  _advNum(editCard, g, '遮罩羽化 feather（px）', 'edit_mask_feather', 0, 'min="0" max="256"');

  // 长视频窗口化
  const winCard = addCard('window', '🧵 长视频窗口化', '强制分窗减少显存占用；与 ControlNet、Remake、局部重绘/FaceFix、Guidance/SLG 等组合可能被 Tela 拒绝。');
  _advNum(winCard, g, 'window-frames（每窗帧数，>0）', 'win_frames', 90, 'min="1"');
  _advNum(winCard, g, 'window-overlap（重叠帧数）', 'win_overlap', 22, 'min="0"');
  _advText(winCard, g, 'window-blend（auto / average / pin[:carry] / warmup[:steps[:carry]]）', 'win_blend', 'auto', 'auto');
  const ropeWrap = el('<div class="adv-field"><label>window-rope</label><select><option value="local">local</option><option value="global">global</option></select></div>');
  const ropeSel = ropeWrap.querySelector('select');
  ropeSel.value = g.win_rope || 'local';
  ropeSel.onchange = () => { g.win_rope = ropeSel.value; saveProject({ settings: st() }); };
  winCard.appendChild(ropeWrap);

  // 前缀噪声增强（原本与窗口化共用一张卡；独立成卡，避免一个开关同时改变两个功能）
  const prefixCard = addCard('prefix', '🌫 前缀噪声增强（prefix-noise-aug）', '在窗口衔接处增加前缀噪声、配合 window-blend=pin 使用；与窗口化是独立功能，可单独启用。当前不会与 Dub、局部重绘画布/遮罩或 FaceFix 同用。');
  _advNum(prefixCard, g, 'prefix-noise-aug（0–0.5；留空不生效）', 'prefix_noise_aug', '', 'step="0.01" min="0" max="0.5"', '填写大于 0 的值后生效，例如 0.1；本卡片关闭时不会提交该字段。');

  // Latent upscaler / two-stage refine
  const luCard = addCard('latent', '🧠 潜空间放大 / 两阶段精修（Latent Upscaler）',
    '在采样中途把视频 latent 放大后再继续采样，能生成新的细节；成本约为普通渲染的 2–4 倍。尺寸/倍率留空默认 2×。TaoMate-RefVSR 需要 Ref2VA 主模型 + upsampler.safetensors + adapter.safetensors，可点下方「推荐参数」按钮；给已有视频做 2K 超分时上传到「参考超分源视频」并添加参考图，且把本组帧数设为源视频帧数。split 需要 S1+S2 等于本组总步数，且不能与窗口化/ControlNet 同时使用；本工作台暂不与局部重绘/FaceFix、Remake、Extend、Dub 组合。');
  const luModeWrap = el('<div class="adv-field" style="grid-column:1 / -1"><label>Latent Upscaler 模式</label><select>' +
    '<option value="">请选择 Latent Upscaler 模式…</option>' +
    '<option value="refine">放大 + 精修（:denoise / :steps）</option>' +
    '<option value="split">两阶段拆分（S1+S2，需总步数匹配）</option>' +
    '<option value="upscale_only">只放大 latent（不二次采样）</option>' +
    '<option value="same_size">同尺寸精修（none:denoise，不加载放大器）</option>' +
    '</select><div class="row" style="gap:8px;margin-top:6px;flex-wrap:wrap">' +
    '<button type="button" class="btn small ghost lu-load-defaults" title="按当前模式填入一组可用默认值；不会修改其他高级卡片">加载默认参数</button></div>' +
    '<div class="muted lu-mode-help" style="line-height:1.55"></div></div>');
  const luModeSel = luModeWrap.querySelector('select');
  luModeSel.classList.add('lu-mode-select');
  const luDefaultsBtn = luModeWrap.querySelector('.lu-load-defaults');
  const luModeHelp = luModeWrap.querySelector('.lu-mode-help');
  const luModeValues = ['refine', 'split', 'upscale_only', 'same_size'];
  luModeSel.value = luModeValues.includes(String(g.lu_mode || '')) ? g.lu_mode : '';
  luCard.appendChild(luModeWrap);
  const luList = (models && models.latent_upscale_models) || [];
  const luWrap = el('<div class="adv-field"><label>Latent 放大器模型</label></div>');
  const luSel = el('<select></select>');
  luSel.innerHTML = `<option value="">请选择模型…</option>` +
    luList.map(f => `<option value="${escHtml(f.name)}">${escHtml(f.name)}${f.size_mb ? ' · ' + (f.size_mb / 1024).toFixed(2) + ' GB' : ''}</option>`).join('') +
    (g.lu_model && !luList.some(f => f.name === g.lu_model) ? `<option value="${escHtml(g.lu_model)}">${escHtml(g.lu_model)}</option>` : '');
  luSel.value = g.lu_model || '';
  luSel.onchange = () => { g.lu_model = luSel.value; saveProject({ settings: st() }); };
  luWrap.appendChild(luSel);
  luCard.appendChild(luWrap);
  const luSizeIn = _advText(luCard, g, '目标尺寸 size（WxH，可空，如 960x960）', 'lu_size', '', '960x544', '与“放大倍率”二选一；宽高需为 32 的倍数；留空用默认 2×。');
  const luScaleIn = _advText(luCard, g, '放大倍率 scale（如 1.5 / 2，可空）', 'lu_scale', '', '2');
  const luSplitIn = _advText(luCard, g, '两阶段步数 S1+S2（split 模式必填，如 6+2）', 'lu_split', '', '6+2', 'S1+S2 必须等于本组当前采样总步数（项目步数或自定义 knots 的步数）。');
  const luDenoiseIn = _advNum(luCard, g, '精修 denoise（0 < d ≤ 1；refine/same_size 必填）', 'lu_denoise', '', 'step="0.05" min="0.01" max="1"', '0.3–0.5 更保守；同尺寸精修必须填写。');
  const luStepsIn = _advNum(luCard, g, '阶段 2 步数 steps（可选；refine/same_size 用）', 'lu_steps', '', 'min="1" max="1000"', '填了 denoise 时可以指定精修步数；split/只放大模式不要填。');
  const luSamplerIn = _advText(luCard, g, '阶段 2 采样器 sampler（可选，如 euler）', 'lu_sampler', '', 'euler', '仅 refine / split / same_size 有效；留空沿用本组采样器。');
  const luSparkIn = _advNum(luCard, g, '阶段 2 Spark warmup（0–1，可选）', 'lu_spark_warmup', '', 'step="0.05" min="0" max="1"');
  const refvsrAdapters = (models && models.taomate_adapters) || [];
  const refvsrUps = (models && models.taomate_upsamplers) || [];
  const refvsrAdapterWrap = el('<div class="adv-field"><label>TaoMate / RefVSR adapter LoRA（选中后本组只加载该 adapter，临时停用项目 LoRA）</label></div>');
  const refvsrAdapterSel = el('<select></select>');
  refvsrAdapterSel.innerHTML = `<option value="">不使用（普通潜空间放大）</option>` +
    refvsrAdapters.map(f => `<option value="${escHtml(f.path || f.name)}">${escHtml(f.rel || f.name)}${f.size_mb ? ' · ' + (f.size_mb / 1024).toFixed(2) + ' GB' : ''}</option>`).join('') +
    (g.lu_adapter && !refvsrAdapters.some(f => (f.path || f.name) === g.lu_adapter)
      ? `<option value="${escHtml(g.lu_adapter)}">${escHtml(_fileNameOf(g.lu_adapter))}</option>` : '');
  refvsrAdapterSel.value = g.lu_adapter || '';
  refvsrAdapterSel.onchange = () => { g.lu_adapter = refvsrAdapterSel.value || null; saveProject({ settings: st() }); };
  refvsrAdapterWrap.appendChild(refvsrAdapterSel);
  luCard.appendChild(refvsrAdapterWrap);
  const luCanvasBox = _advFileBox(g, 'lu_canvas', '参考超分源视频（TaoMate-RefVSR 可选）', 'video/*',
    '给已有视频做 RefVSR 2K 超分时上传；需选择 TaoMate upsampler + adapter，模式选「放大 + 精修」，并在本组添加参考图片。上传后会自动把本组帧数对齐到源视频帧数（Tela 配置为 full_clip）；留空则先生成再放大。',
    async (val, gg) => {
      try {
        const info = await api.probeVideo(val.path);
        const src = Math.round(Number(info.frames) || (Number(info.duration) || 0) * (Number(info.fps) || 24));
        if (Number.isFinite(src) && src > 0) {
          const snapped = snapFrames(src);
          gg.frames = snapped;
          toast(`已按源视频设置本组帧数：${snapped}（源 ${src} 帧）`, 'ok', 5000);
        }
      } catch (e) { toast(`读取源视频帧数失败：${e.message}`, 'warn', 5000); }
    });
  luCard.appendChild(luCanvasBox);
  const luFields = {
    model: luWrap,
    size: luSizeIn.closest('.adv-field'),
    scale: luScaleIn.closest('.adv-field'),
    split: luSplitIn.closest('.adv-field'),
    denoise: luDenoiseIn.closest('.adv-field'),
    steps: luStepsIn.closest('.adv-field'),
    sampler: luSamplerIn.closest('.adv-field'),
    spark: luSparkIn.closest('.adv-field'),
    adapter: refvsrAdapterWrap,
    canvas: luCanvasBox,
  };
  for (const [key, wrap] of Object.entries(luFields)) {
    if (wrap) wrap.dataset.luField = key;
  }
  const LU_MODE_FIELDS = {
    refine: ['model', 'size', 'scale', 'denoise', 'steps', 'sampler', 'spark', 'adapter', 'canvas'],
    split: ['model', 'size', 'scale', 'split', 'sampler', 'spark'],
    upscale_only: ['model', 'size', 'scale'],
    same_size: ['denoise', 'steps', 'sampler', 'spark'],
  };
  const LU_MODE_HELP = {
    refine: '当前模式使用：放大器模型、目标尺寸或倍率（二选一）、denoise、阶段 2 步数、采样器、Spark warmup，以及可选的 TaoMate adapter / 参考超分源视频。灰显字段保留原值，不提交也不参与校验。',
    split: '当前模式使用：放大器模型、S1+S2（必须等于本组总步数）、目标尺寸或倍率、采样器、Spark warmup。灰显字段保留原值，不提交也不参与校验。',
    upscale_only: '当前模式只使用：放大器模型、目标尺寸或倍率；没有阶段 2 采样。灰显字段保留原值，不提交也不参与校验。',
    same_size: '当前模式只做同尺寸精修：使用 denoise、阶段 2 步数、采样器、Spark warmup；不加载放大器，也不使用尺寸 / 倍率 / S1+S2 / TaoMate 字段。灰显字段保留原值，不提交也不参与校验。',
    '': '先选择一种模式。灰显字段表示当前模式不使用，会保留原值，但不提交、不参与校验。',
  };
  const luInactiveDisabled = new WeakMap();
  const setLuFieldActive = (wrap, active) => {
    if (!wrap) return;
    wrap.classList.toggle('lu-field-off', !active);
    wrap.setAttribute('aria-disabled', active ? 'false' : 'true');
    wrap.querySelectorAll('input, select, textarea, button').forEach(ctl => {
      if (!active) {
        if (!luInactiveDisabled.has(ctl)) luInactiveDisabled.set(ctl, ctl.disabled);
        ctl.disabled = true;
      } else if (luInactiveDisabled.has(ctl)) {
        ctl.disabled = luInactiveDisabled.get(ctl);
        luInactiveDisabled.delete(ctl);
      }
    });
  };
  const syncLuCard = () => {
    const mode = luModeSel.value;
    const active = LU_MODE_FIELDS[mode] || [];
    for (const [key, wrap] of Object.entries(luFields)) setLuFieldActive(wrap, active.includes(key));
    luModeHelp.textContent = LU_MODE_HELP[mode] ?? LU_MODE_HELP[''];
    luDefaultsBtn.disabled = !mode;
    luDefaultsBtn.title = mode
      ? '按当前模式填入一组可用默认值；灰显字段保留原值，但不会提交或参与校验'
      : '请先选择 Latent Upscaler 模式';
  };
  luModeSel.onchange = () => {
    g.lu_mode = luModeSel.value;
    syncLuCard();
    saveProject({ settings: st() });
  };
  cardSyncers.push(() => {
    luModeSel.value = luModeValues.includes(String(g.lu_mode || '')) ? g.lu_mode : '';
    syncLuCard();
  });
  syncLuCard();

  luDefaultsBtn.onclick = () => {
    const mode = luModeSel.value;
    if (!mode) { toast('请先选择 Latent Upscaler 模式', 'warn', 4000); return; }
    const baseOf = (v) => String(v || '').split(/[\\/]/).pop();
    const genericModel = () => luList.find(f => !isTaoMateUpsampler(f.name)) || null;
    const taoModel = () => {
      const cur = baseOf(g.lu_model);
      return luList.find(f => f.name === cur && isTaoMateUpsampler(f.name))
        || luList.find(f => isTaoMateUpsampler(f.name))
        || refvsrUps.find(f => f.name) || null;
    };
    let msg = '';
    if (mode === 'same_size') {
      g.lu_denoise = 0.3;
      g.lu_steps = 4;
      g.lu_sampler = 'euler';
      g.lu_spark_warmup = null;
      msg = '已载入同尺寸精修默认参数：denoise 0.3 / 4 步 / euler（不加载放大器）';
    } else if (mode === 'upscale_only') {
      const cur = baseOf(g.lu_model);
      const m = luList.find(f => f.name === cur && !isTaoMateUpsampler(f.name)) || genericModel();
      if (!m) {
        toast('「只放大 latent」需要普通放大器；TaoMate-RefVSR 只能配合「放大 + 精修」。请安装普通 latent upscaler 或改用精修模式', 'warn', 7000);
        return;
      }
      g.lu_model = m.name;
      g.lu_scale = '2';
      g.lu_size = '';
      msg = `已载入只放大默认参数：x2 / ${m.name}（无阶段 2）`;
    } else if (mode === 'split') {
      const total = currentSamplingSteps();
      if (total < 2) {
        toast('当前采样总步数不足 2 步，无法使用两阶段拆分；请先提高本组采样步数，或改用「放大 + 精修」', 'warn', 7000);
        return;
      }
      const cur = baseOf(g.lu_model);
      const m = luList.find(f => f.name === cur && !isTaoMateUpsampler(f.name)) || genericModel();
      if (!m) {
        toast('两阶段拆分不支持 TaoMate-RefVSR，当前也没有普通 latent upscaler；请安装普通模型或改用「放大 + 精修」', 'warn', 7000);
        return;
      }
      const s2 = total >= 3 ? 2 : 1;
      const s1 = total - s2;
      g.lu_model = m.name;
      g.lu_split = `${s1}+${s2}`;
      g.lu_scale = '2';
      g.lu_size = '';
      g.lu_sampler = 'euler';
      g.lu_spark_warmup = null;
      msg = `已载入两阶段拆分默认参数：${s1}+${s2}（= 当前 ${total} 步）/ euler / x2`;
    } else if (mode === 'refine') {
      const cur = baseOf(g.lu_model);
      let m = null;
      let tao = false;
      const hasTaoFields = !!g.lu_adapter || !!g.lu_canvas?.path;
      if (isTaoMateUpsampler(cur) || hasTaoFields) {
        m = taoModel();
        if (!m) {
          toast('检测到 TaoMate adapter / 参考源视频，但没有可用的 TaoMate upsampler。请安装 upsampler.safetensors，或改用普通模型', 'warn', 7000);
          return;
        }
        tao = true;
      } else if (cur) {
        m = luList.find(f => f.name === cur) || { name: cur };
        tao = isTaoMateUpsampler(m.name);
      } else {
        m = genericModel() || taoModel();
        if (!m) {
          toast('未找到 latent upscaler：请把模型放到 models/latent_upscale_models/ 后刷新项目', 'warn', 7000);
          return;
        }
        tao = isTaoMateUpsampler(m.name);
      }
      if (tao && !g.lu_adapter) {
        const ad = refvsrAdapters[0];
        if (!ad) {
          toast('TaoMate-RefVSR 需要 adapter.safetensors（models/loras/TaoMate-RefVSR/）；没有 adapter 时请改用普通放大器', 'warn', 7000);
          return;
        }
        g.lu_adapter = ad.path || ad.name;
      }
      if (m?.name) g.lu_model = m.name;
      g.lu_denoise = 0.5;
      g.lu_steps = tao ? 2 : 4;
      g.lu_sampler = 'euler';
      g.lu_scale = '2';
      g.lu_size = '';
      g.lu_spark_warmup = null;
      msg = tao
        ? '已载入 TaoMate 精修默认参数：euler / 2 步 / denoise 0.5 / x2 / adapter'
        : '已载入放大 + 精修默认参数：euler / 4 步 / denoise 0.5 / x2';
    } else {
      toast('该模式暂无预设参数，请手动填写', 'warn', 5000);
      return;
    }
    g.lu_mode = mode;
    saveProject({ settings: st() });
    renderGroups(g.id);
    toast(msg, 'ok', 6000);
  };
  const luQuick = el('<button type="button" class="btn small ghost" style="margin-top:6px">⚡ 应用 TaoMate-RefVSR 推荐参数</button>');
  luQuick.onclick = () => {
    const up = refvsrUps[0];
    const ad = refvsrAdapters[0];
    if (!up || !ad) {
      toast('未找到 TaoMate 权重：请把 upsampler.safetensors 放到 models/latent_upscale_models/，把 adapter.safetensors 放到 models/loras/TaoMate-RefVSR/ 后刷新项目', 'warn', 7000);
      return;
    }
    advSetEnabled(g, 'latent', true);
    g.lu_mode = 'refine';
    g.lu_model = up.name;
    g.lu_adapter = ad.path || ad.name;
    g.lu_denoise = 0.5;
    g.lu_steps = 2;
    g.lu_scale = 2;
    g.lu_size = null;
    g.lu_split = null;
    g.lu_sampler = '';
    g.lu_spark_warmup = null;
    saveProject({ settings: st() });
    renderGroups(g.id);
    toast('已套用 TaoMate-RefVSR 推荐参数：refine / denoise 0.5 / steps 2 / x2 / adapter；可再上传参考超分源视频', 'ok', 6500);
  };
  luCard.appendChild(luQuick);
  if (!refvsrAdapters.length || !refvsrUps.length) luCard.appendChild(el('<div class="muted adv-hint">TaoMate-RefVSR 需要 upsampler.safetensors（models/latent_upscale_models）与 adapter.safetensors（models/loras/TaoMate-RefVSR）两者都安装；缺少时推荐参数按钮只提示，不影响普通 Latent Upscaler。</div>'));
  if (!luList.length) luCard.appendChild(el('<div class="muted adv-hint">未找到 latent upscaler：请把 minimax_h3_latent_upscaler_3d_*.safetensors 放到 models/latent_upscale_models/（或 ComfyUI 同名目录）后刷新。</div>'));

  // 音频模式
  const audioCard = addCard('audio', '🔊 音频模式（高级覆盖）', '有独立音频参考时，由参考区的「音频驱动（口播）」开关决定：关闭=音色参考（按提示词台词生成），开启=直接口播/对口型；该开关是整组切换，Tela 0.6.1 不支持同次生成里部分音频口播、部分音频作音色参考。本卡片只控制这里的音频模式 / 外部音轨 / Dub 覆盖；关闭卡片不会禁用基础音频生成，也不会改变「音频驱动（口播）」。只有本卡片启用时，这里的 none 才会让本组静音。');
  const amWrap = el('<div class="adv-field"><label>音频模式</label><select><option value="auto">自动（推荐）</option><option value="generate">generate · 生成（音色参考 / 提示词台词）</option><option value="forced">forced · 强制用参考视频音轨 / 口播</option><option value="none">none · 不用音频</option></select></div>');
  const amSel = amWrap.querySelector('select');
  amSel.value = ['auto', 'generate', 'forced', 'none'].includes(String(g.audio_mode || '')) ? g.audio_mode : 'auto';
  amSel.onchange = () => { g.audio_mode = amSel.value; saveProject({ settings: st() }); };
  audioCard.appendChild(amWrap);
  cardSyncers.push(() => {
    amSel.value = ['auto', 'generate', 'forced', 'none'].includes(String(g.audio_mode || '')) ? g.audio_mode : 'auto';
  });
  audioCard.appendChild(_advFileBox(g, 'audio_custom', '外部音轨（可选）', 'audio/*', '上传后优先作为 --audio 使用（音频模式 none/forced 除外）。'));
  _advText(audioCard, g, '音轨区间（秒，如 0-3；可空）', 'audio_range', '', '0-3');
  audioCard.appendChild(_advFileBox(g, 'dub_video', '仅配音 Dub 源视频（可选）', 'video/*', '给已有视频配上提示词描述的声音（Tela --dub）；与部分高级选项互斥，以引擎校验为准。'));

  // Guidance / SLG / dial
  const gdCard = addCard('guidance', '🎚 Guidance / SLG / Dial（高级采样，可选）', '直接填写 Tela 官方语法；不确定就留空。需要 CFG>1 时请填负向词（项目设置）。');
  _advText(gdCard, g, 'guidance', 'guidance', '', '例如 off / linear / zero-star / tcfg / apg / norm=1.0');
  _advText(gdCard, g, 'slg', 'slg', '', '例如 7,8,9:scale=2.5:range=0.1..0.5');
  _advText(gdCard, g, 'dial', 'dial', '', '例如 name:0.5:hold（单个 dial）');

  // H3 Dials steering rack
  const dialCard = addCard('dials', '🎛 H3 Dials（转向向量 / Dial Rack）', '从已安装的 MiniMax H3 Dials 中选择转向向量：负强度向 A 侧、正强度向 B 侧；hold 与其他 Dial 正交化。可叠加多个 Dial；与原始 dial 文本框二选一，且不能与 Viggle Remake / AnyFlow / DWD / FastH3 Omni / 窗口化 / ControlNet / 局部重绘 / 原生多镜头同时使用。极端强度可能改变身份、动作或音频，建议从小值试起。');
  g.dial_rack = Array.isArray(g.dial_rack) ? g.dial_rack : [];
  const dialList = (models && models.dials) || [];
  if (g.dial_rack.length) {
    const rackBox = el('<div class="col" style="gap:6px"></div>');
    g.dial_rack.forEach((d, i) => {
      const row = el('<div class="row" style="gap:6px;align-items:center;flex-wrap:wrap"></div>');
      const sel = el('<select class="dial-row-name" style="min-width:190px"></select>');
      sel.innerHTML = `<option value="">请选择 Dial…</option>` +
        dialList.map(f => `<option value="${escHtml(f.name)}">${escHtml(String(f.name || '').replace(/\.safetensors$/i, ''))}</option>`).join('') +
        (d.name && !dialList.some(f => f.name === d.name) ? `<option value="${escHtml(d.name)}">${escHtml(d.name)}（未安装）</option>` : '');
      sel.value = d.name || '';
      sel.onchange = () => { d.name = sel.value; saveProject({ settings: st() }); };
      const stIn = el('<input type="number" class="dial-row-strength" step="0.05" min="-10" max="10" style="width:92px" title="强度的负值/正值方向不同；建议先用 ±0.5 试验">');
      stIn.value = (d.strength === undefined || d.strength === null || String(d.strength).trim() === '') ? '1' : String(d.strength);
      stIn.onchange = () => {
        const v = Number(stIn.value);
        d.strength = Number.isFinite(v) ? v : 1;
        saveProject({ settings: st() });
      };
      const holdWrap = el('<label class="row" style="gap:4px;white-space:nowrap"><input type="checkbox" class="dial-row-hold"> hold</label>');
      holdWrap.querySelector('input').checked = !!d.hold;
      holdWrap.querySelector('input').onchange = (ev) => { d.hold = !!ev.target.checked; saveProject({ settings: st() }); };
      const rm = el('<button type="button" class="btn small ghost">移除</button>');
      rm.onclick = () => {
        g.dial_rack.splice(i, 1);
        saveProject({ settings: st() });
        renderGroups(g.id);
      };
      row.append(sel, stIn, holdWrap, rm);
      rackBox.appendChild(row);
    });
    dialCard.appendChild(rackBox);
  } else {
    dialCard.appendChild(el('<div class="muted adv-hint">还没有 Dial。点击下方「添加 Dial」，从 models/dials/ 选择一个转向向量。</div>'));
  }
  const addDial = el('<button type="button" class="btn small" id="dial-rack-add" style="align-self:flex-start">＋ 添加 Dial</button>');
  addDial.disabled = !dialList.length;
  addDial.onclick = () => {
    if (!dialList.length) { toast('未找到 H3 Dials 模型：请把 *.safetensors 放到 models/dials/ 后刷新', 'warn'); return; }
    if (g.dial_rack.length >= 8) { toast('Dial Rack 最多 8 个 Dial', 'warn'); return; }
    g.dial_rack.push({ name: dialList[0].name, strength: 1, hold: false });
    saveProject({ settings: st() });
    renderGroups(g.id);
  };
  dialCard.appendChild(addDial);
  if (!dialList.length) dialCard.appendChild(el('<div class="muted adv-hint">未找到 H3 Dials：请把官方 dial *.safetensors 放到 models/dials/ 后刷新项目。</div>'));

  // Reference token pruning / VLM drop / conditioning pixel budgets
  const refAdvCard = addCard('refadv', '🔎 参考素材高级控制（pcrg / codec / VLM drop / 像素预算）', '覆盖项目级 ref-tokens，并为本组设置 VLM 侧 drop 与参考编码像素预算。pcrg 是训练无关的参考 token 剪枝；codec 使用 CodecOPSD :ref LoRA + codec_gazer 引擎（本机已启用，选中后自动加载 ref LoRA）。ControlNet 不能与 pcrg/codec 同用；pcrg/codec 不支持窗口化；其余组合以 Tela 预检为准。guide-megapixels 只作用于视频参考，sheet-megapixels 作用于图片参考；单素材的 :Xmp/:WxH 仍优先。');
  const rtWrap = el('<div class="adv-field"><label>参考 token 剪枝 ref-tokens（按组覆盖）</label></div>');
  const rtSel = el(`<select id="refadv-tokens"><option value="">使用项目默认</option><option value="full">full（不剪枝）</option><option value="pcrg">pcrg（训练无关剪枝）</option><option value="codec">codec（CodecOPSD 参考剪枝）</option></select>`);
  rtSel.value = g.ref_tokens || '';
  rtSel.onchange = () => { g.ref_tokens = rtSel.value; saveProject({ settings: st() }); };
  rtWrap.appendChild(rtSel);
  refAdvCard.appendChild(rtWrap);
  const vlmWrap = el('<div class="adv-field"><label>VLM 侧 drop（ref-vlm-drop）</label></div>');
  const vlmSel = el(`<select id="refadv-vlm-drop"><option value="">使用项目/引擎默认</option><option value="on">on · 启用 VLM 侧 drop</option><option value="off">off · 保留 VLM 侧参考 token</option></select>`);
  vlmSel.value = g.ref_vlm_drop || '';
  vlmSel.onchange = () => { g.ref_vlm_drop = vlmSel.value; saveProject({ settings: st() }); };
  vlmWrap.appendChild(vlmSel);
  refAdvCard.appendChild(vlmWrap);
  _advNum(refAdvCard, g, 'guide-megapixels（视频参考像素预算；留空默认 0.23）', 'guide_megapixels', '', 'id="refadv-guide-mp" step="0.01" min="0.01" placeholder="默认 0.23"', '只作用于 --ref 视频；单素材 :Xmp/:WxH 优先。');
  _advNum(refAdvCard, g, 'sheet-megapixels（图片参考像素预算；留空=生成面积）', 'sheet_megapixels', '', 'id="refadv-sheet-mp" step="0.01" min="0.01" placeholder="默认=生成像素面积"', '作用于所有 --ref 图片；单素材 :Xmp/:WxH/:max 优先。');
  refAdvCard.appendChild(_advFileBox(g, 'ref_mask', '参考保留遮罩 ref-mask（非黑区域强制保留）', 'image/*,video/*',
    '配合本组 ref-tokens=pcrg 或 codec 使用：白/灰像素强制保留对应参考 token（黑=不强制）。作用于首个视频参考；需要且只能有一个视频参考，窗口化 / ControlNet / 原生多镜头不能同用。'));

  // Cache / kernel / spectral fine options (per-group overrides)
  const cacheCard = addCard('cache', '⚡ 缓存 / 内核 / Spectral 细项（按组覆盖）', '按组覆盖 Tela 的 step-cache、块级 KV reuse、ref-cache（含 dna:N）、SwiGLU 量化内核、Spark reblock 复用与 Spectral Tracing 细项；留空使用项目/引擎默认。步缓存与 ref-cache 不能与 ControlNet 同用；Spectral 与窗口化、Remake、Extend、Guidance/SLG、局部重绘、ControlNet、Latent Upscaler、keyframe-until 等冲突，具体以 Tela 预检为准。');
  _advSelect(cacheCard, g, 'step-cache（按组覆盖）', 'step_cache', [
    ['', '默认（跟随项目/引擎）'], ['off', 'off'], ['reuse', 'reuse'], ['tea', 'tea'], ['taylor', 'taylor'],
    ['reuse+tea', 'reuse+tea'], ['reuse+taylor', 'reuse+taylor'], ['liteca', 'liteca'],
  ], '', 'liteca 适用于 10+ 步确定性 ODE 调度；要与块级 reuse 组合请选 reuse+tea / reuse+taylor（Tela 按 JSON 键排序解析，单独 tea/taylor 会关闭 reuse）。');
  _advNum(cacheCard, g, 'step-cache-thresh（TEA/Taylor 阈值，留空默认 0.22）', 'step_cache_thresh', '', 'step="0.01" min="0.0001" placeholder="默认 0.22"', '需为正有限数。');
  _advNum(cacheCard, g, 'step-cache-alpha（Taylor 系数 -1..2，留空默认 -0.15）', 'step_cache_alpha', '', 'step="0.01" min="-1" max="2" placeholder="默认 -0.15"');
  _advSelect(cacheCard, g, '块级 KV reuse（--reuse）', 'reuse', [['', '默认（off）'], ['on', 'on'], ['off', 'off']], '', 'on 时默认复用 60% blocks，并在 step-cache=off 时切换为 reuse；固定深度请把 reuse-schedule 设为 flat。');
  _advNum(cacheCard, g, 'reuse-blocks（显式复用深度，0=关闭）', 'reuse_blocks', '', 'step="1" min="0" placeholder="默认 0（交给 --reuse）"', 'adaptive 调度会覆盖显式 reuse-blocks；固定深度请配合 reuse-schedule=flat。');
  _advNum(cacheCard, g, 'reuse-anchor（从第几步开始复用）', 'reuse_anchor', '', 'step="1" min="0" placeholder="默认 0"');
  _advSelect(cacheCard, g, 'reuse-schedule', 'reuse_schedule', [['', '默认'], ['adaptive', 'adaptive'], ['flat', 'flat']], '', 'adaptive 使用默认渐进复用比例并忽略显式 reuse-blocks；flat 保留固定深度。');
  _advText(cacheCard, g, 'ref-cache（按组覆盖）', 'ref_cache', '', '默认 / off / auto / dna / dna:N', 'DnA source-KV 缓存；auto 需要 ≥35% 可复用 ref token；dna:N 指定 DnA 步数（N 为正整数）。');
  _advSelect(cacheCard, g, 'swiglu-quant', 'swiglu_quant', [['', '默认（on）'], ['on', 'on'], ['off', 'off']]);
  _advSelect(cacheCard, g, 'spark-reblock-reuse', 'spark_reblock_reuse', [['', '默认（on）'], ['on', 'on'], ['off', 'off']]);
  _advText(cacheCard, g, 'spectral（按组覆盖）', 'spectral', '', '默认 / off / on / speed / on:0.12:0.5', '支持 on|speed[:delta[:min_scale]]；与窗口化、Remake、Extend、Guidance/SLG、局部重绘、ControlNet、Latent Upscaler 等不兼容。');

  // Spark warmup / row threshold / output video encoding (per-group overrides)
  const tuneCard = addCard('tune', '🚀 Spark 细项 / 输出编码（按组覆盖）', '按组覆盖 Tela 的 Spark 暖启动比例、最小稀疏行数与视频编码器/预设；留空使用项目/引擎默认。spark-warmup 默认 0.2（0 关闭暖启动），spark-min-rows 默认 12288（0 关闭阈值）；video-codec 支持 libx264 / h264_nvenc / auto，video-preset 需与 codec 匹配。');
  _advNum(tuneCard, g, 'Spark warmup（0–1，留空默认 0.2）', 'spark_warmup', '', 'step="0.01" min="0" max="1" placeholder="默认 0.2"');
  _advNum(tuneCard, g, 'Spark min rows（非负整数，0=关闭阈值）', 'spark_min_rows', '', 'step="1" min="0" placeholder="默认 12288"');
  _advSelect(tuneCard, g, 'video-codec（输出编码器）', 'video_codec', [['', '使用项目/引擎默认'], ['libx264', 'libx264（CPU）'], ['h264_nvenc', 'h264_nvenc（NVENC）'], ['auto', 'auto']]);
  _advText(tuneCard, g, 'video-preset（编码预设，可选）', 'video_preset', '', '例如 medium / p4', 'libx264 常用 ultrafast..placebo；h264_nvenc 常用 p1..p7。与 codec 不匹配时 Tela 会拒绝。');

  // Native RefMod
  const rmCard = addCard('refmod', '🧩 RefMod（已烘焙参考潜变量）', '选择已烘焙的 RefMod，比每次重新编码图片/视频/音频参考更快；可在顶栏「🧩 RefMod」管理/烘焙。');
  const rmItems = (refmods && refmods.items) || [];
  const rmWrap = el('<div class="adv-field"><label>使用 RefMod</label></div>');
  const rmSel = el('<select></select>');
  rmSel.innerHTML = `<option value="">不使用</option>` +
    rmItems.map(x => `<option value="${escHtml(x.id)}">${escHtml(x.name || x.id)}${x.size_mb ? ' · ' + x.size_mb + ' MB' : ''}</option>`).join('') +
    (g.refmod_name && !rmItems.some(x => x.id === g.refmod_name) ? `<option value="${escHtml(g.refmod_name)}">${escHtml(g.refmod_name)}</option>` : '');
  rmSel.value = g.refmod_name || '';
  rmSel.onchange = () => { g.refmod_name = rmSel.value || null; saveProject({ settings: st() }); };
  rmWrap.appendChild(rmSel);
  rmCard.appendChild(rmWrap);
  _advNum(rmCard, g, '强度（默认 1.0）', 'refmod_strength', 1.0, 'step="0.05" min="0" max="1"');
  _advNum(rmCard, g, '重复份数 copies（1–10）', 'refmod_copies', 1, 'step="1" min="1" max="10"');
  if (!rmItems.length) rmCard.appendChild(el('<div class="muted adv-hint">还没有 RefMod：点击顶栏 🧩 RefMod 按钮，上传参考素材烘焙一个。</div>'));

  refreshAdv = (opts = {}) => {
    for (const fn of cardSyncers) {
      try { fn(); } catch { /* keep the card usable even if a hint fails */ }
    }
    details.querySelectorAll('.adv-card[data-adv-mod]').forEach(card => {
      const key = card.dataset.advMod || '';
      const on = advEnabled(g, key);
      const hasData = advModuleHasData(g, key);
      card.classList.toggle('adv-off', !on);
      const sw = card.querySelector('.adv-switch input');
      if (sw) sw.checked = on;
      const state = card.querySelector('.adv-state');
      if (state) {
        state.hidden = !on && !hasData;
        state.textContent = on ? '已启用' : (hasData ? '参数保留' : '');
        state.className = `adv-state ${on ? 'on' : (hasData ? 'preserved' : 'off')}`;
      }
      const hint = card.querySelector('.adv-card-hint');
      if (hint) hint.hidden = !on;
      const body = card.querySelector('.adv-body');
      if (body) {
        body.hidden = !on;
        body.inert = !on;
        if (on) body.removeAttribute('aria-hidden');
        else body.setAttribute('aria-hidden', 'true');
      }
    });
    const enabled = ADV_MODULE_DEFS.filter(m => advEnabled(g, m.key));
    const kept = ADV_MODULE_DEFS.filter(m => !advEnabled(g, m.key) && advModuleHasData(g, m.key));
    summaryBadge.textContent = enabled.length ? `已启用 ${enabled.length} 项` : '未启用';
    summaryBadge.classList.toggle('on', enabled.length > 0);
    const chip = (m, isOn) => {
      const detail = advModuleDetail(g, m.key);
      return `<span class="adv-chip ${isOn ? 'on' : 'preserved'}" title="${escHtml(detail || m.label)}">${isOn ? '✓' : '○'} ${escHtml(m.label)}${detail ? ` <span class="adv-chip-mode">· ${escHtml(detail)}</span>` : ''}</span>`;
    };
    let html = '';
    if (enabled.length) {
      html += `<div class="adv-summary-group"><span class="adv-summary-label">本次启用</span><div class="adv-chips">${enabled.map(m => chip(m, true)).join('')}</div></div>`;
    } else {
      html += '<div class="adv-summary-none">本次未启用任何高级模块，将按普通生成提交。</div>';
    }
    if (kept.length) {
      html += `<div class="adv-summary-group"><span class="adv-summary-label">未启用但保留</span><div class="adv-chips">${kept.map(m => chip(m, false)).join('')}</div></div>`;
    }
    summaryEl.innerHTML = html;
    if (opts.pending) {
      resultEl.hidden = false;
      resultEl.className = 'adv-apply-result pending';
      resultEl.textContent = '● 设置已修改，尚未重新校验。点击「应用并校验」确认当前启用项；提交生成时仍会按同一规则自动校验。';
    } else if (opts.clearResult) {
      resultEl.hidden = true;
      resultEl.textContent = '';
      resultEl.className = 'adv-apply-result';
    }
  };
  details.addEventListener('change', (e) => {
    if (!e.target.closest('.adv-card')) return;
    refreshAdv({ pending: true });
  });
  applyBtn.onclick = async () => {
    applyBtn.disabled = true;
    applyBtn.textContent = '正在保存并校验…';
    resultEl.hidden = false;
    resultEl.className = 'adv-apply-result pending';
    resultEl.textContent = '正在保存并校验当前启用项…';
    syncPromptEditor(g);
    saveProject({ settings: st() });
    await flushSave();
    refreshAdv();
    if (_saveState === 'error') {
      resultEl.className = 'adv-apply-result err';
      resultEl.textContent = `保存失败，校验未完成：${_lastSaveError || '请稍后重试'}`;
      toast(`高级设置保存失败：${_lastSaveError || '请稍后重试'}`, 'err', 6500);
    } else {
      const err = groupParamError(g, { skipPrompt: true });
      const warnings = advModuleWarnings(g);
      if (err) {
        resultEl.className = 'adv-apply-result err';
        resultEl.innerHTML = `<b>已保存，但校验未通过：</b>${escHtml(err)}`;
        toast(`高级设置未通过校验：${err}`, 'warn', 6500);
      } else if (warnings.length) {
        resultEl.className = 'adv-apply-result warn';
        resultEl.innerHTML = `<b>✓ 已保存并应用；有 ${warnings.length} 项已启用模块当前不会生效：</b>` +
          `<div class="adv-apply-warn-list">${warnings.map(w => `<div>• ${escHtml(w)}</div>`).join('')}</div>`;
        toast(`高级设置已应用；有 ${warnings.length} 项当前不会生效，详情见面板内提示`, 'warn', 6500);
      } else {
        resultEl.className = 'adv-apply-result ok';
        resultEl.textContent = '✓ 已保存并应用，高级设置校验通过。提交本组时只会发送「本次启用」摘要中的高级模块。';
        toast('本组高级设置已应用并通过校验', 'ok', 3600);
      }
    }
    applyBtn.disabled = false;
    applyBtn.textContent = '✓ 应用并校验本组高级设置';
  };
  refreshAdv({ clearResult: true });

  return details;
}

function s_gen_count() { return (st().gen_groups || []).length; }

// Group 1 is the template for these targeted copy actions. Only the exact
// section requested by the clicked button is copied; prompts are never changed.
function groupSyncButtonHtml(key, title) {
  return `<button type="button" class="grp-sync-btn" data-group-sync="${escHtml(key)}" title="${escHtml(title)}">同步</button>`;
}
function cloneGroupSyncValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}
const GROUP_SYNC_INFO = {
  'ref-image': {
    title: '同步图片参考',
    description: '把组1的图片参考（含每张图的 mp、:prompt、:w 等单独设置）同步到所选组。所选组已有的图片参考会被替换，提示词不会改变。',
  },
  'ref-video': {
    title: '同步视频参考',
    description: '把组1的视频参考（含裁剪、帧率、分辨率上限、音轨开关、:prompt、:w 和预处理文件）同步到所选组。所选组已有的视频参考会被替换，提示词不会改变。',
  },
  'ref-audio': {
    title: '同步音频参考',
    description: '把组1的音频参考（含裁剪和预处理文件）及「音频驱动（口播）」开关同步到所选组。所选组已有的音频参考会被替换，提示词不会改变。',
  },
  ratio: {
    title: '同步画面比例',
    description: '把组1的画面比例同步到所选组；自动分辨率组按各自的 MP 档位重新计算，固定分辨率组匹配最接近的常用分辨率。',
  },
  size: {
    title: '同步分辨率',
    description: '把组1的分辨率、MP 档位和自动/固定模式同步到所选组；应用会自动对齐比例标签。',
  },
  frames: {
    title: '同步有效成片时长',
    description: '把组1的有效成片时长同步到所选组；无缝衔接组会自动对齐到可用的帧档位。',
  },
  seed: {
    title: '同步 Seed',
    description: '把组1的 Seed 数值和随机方式（每次随机 / 新固定随机 / 使用上次种子）同步到所选组。',
  },
  advanced: {
    title: '同步 Tela 官方高级功能',
    description: '把组1的全部 Tela 官方高级功能（启用状态和保留参数）同步到所选组。会覆盖所选组已有的高级配置；提示词、基础参考素材、比例 / 分辨率 / 时长 / Seed 和中间帧锚定不会改变。',
  },
  seamless: {
    title: '同步无缝衔接',
    description: '把本组的「无缝衔接」开关状态同步到所选后续组；不复制自定义接力视频。仅列出本组之后的组，不会出现组1、本组或更早的组。启用或关闭时，各组有效帧数会按当前衔接模式自动对齐。',
  },
};
function _groupSyncContext(source, onlyTargets = null) {
  const s = st();
  const groups = s.gen_groups || [];
  const sourceIndex = groups.indexOf(source);
  if (sourceIndex < 0 || sourceIndex >= groups.length - 1) return null;
  const following = groups.slice(sourceIndex + 1);
  const targets = Array.isArray(onlyTargets)
    ? onlyTargets.filter(t => t && t !== source && following.includes(t))
    : following;
  if (!targets.length) return null;
  return { s, groups, sourceIndex, targets };
}
function syncGroupRefsToLater(kind, source, onlyTargets = null, opts = {}) {
  const ctx = _groupSyncContext(source, onlyTargets);
  if (!ctx) return;
  const targets = ctx.targets;
  const labels = { image: '图片参考', video: '视频参考', audio: '音频参考' };
  const label = labels[kind] || kind;
  const src = Array.isArray(source.refs?.[kind]) ? source.refs[kind] : [];
  const pending = src.some(r => r?.uploading)
    || targets.some(t => (Array.isArray(t.refs?.[kind]) ? t.refs[kind] : []).some(r => r?.uploading));
  if (pending) {
    toast(`组1或后续组还有${label}正在上传，请等上传完成后再同步`, 'warn', 6000);
    return;
  }
  const copied = src.map(r => {
    const c = cloneGroupSyncValue(r) || {};
    delete c.uploading; delete c._tok; delete c.uploadError;
    return c;
  });
  const targetsWith = targets.filter(t => (Array.isArray(t.refs?.[kind]) ? t.refs[kind] : []).length);
  if (targetsWith.length && !opts.skipOverwriteConfirm) {
    const action = copied.length
      ? `用组1的 ${copied.length} 个${label}（连同单素材设置）替换后面 ${targetsWith.length} 个组中已有的${label}`
      : `清空后面 ${targetsWith.length} 个组中已有的${label}`;
    if (!confirm(`${action}？\n继续后这些组原有的${label}及其单独设置会被覆盖，提示词不会改变。`)) return;
  } else if (!copied.length && !targetsWith.length) {
    toast(`组1和所选组都没有${label}，无需同步`, 'ok', 3400);
    return;
  }
  for (const t of targets) {
    t.refs ||= { image: [], video: [], audio: [] };
    t.refs[kind] = copied.map(r => cloneGroupSyncValue(r));
    if (kind === 'audio') t.audio_ref_drive = !!source.audio_ref_drive;
  }
  saveProject({ settings: ctx.s });
  renderGroups(source.id);
  toast(`已将组1的${label}${copied.length ? `（${copied.length} 个，含单素材设置）` : ''}${kind === 'audio' ? '及音频驱动状态' : ''}同步到所选 ${targets.length} 个组`, 'ok', 6000);
}
function syncGroupQuickFieldToLater(field, source, onlyTargets = null) {
  const ctx = _groupSyncContext(source, onlyTargets);
  if (!ctx) return;
  const targets = ctx.targets;
  let message = '';
  if (field === 'ratio') {
    for (const t of targets) {
      t.ratio = source.ratio;
      // Match the normal 画面比例 dropdown behavior: keep auto mode at the
      // target's current MP, or snap a fixed preset to the nearest MP preset
      // of the new ratio. Otherwise groupCard normalization would immediately
      // snap the ratio back to the old fixed size.
      if (t.auto_size) {
        t.size = computeH3Size(t.ratio, t.mp || 0.8);
      } else {
        const same = ALL_H3_SIZES.filter(v => nearestRatioKey(v) === t.ratio);
        if (same.length) {
          const targetMp = Number(t.mp) || nominalMpForSize(t.size);
          const best = same.reduce((a, b) =>
            Math.abs(nominalMpForSize(b) - targetMp) < Math.abs(nominalMpForSize(a) - targetMp) ? b : a);
          t.size = best;
          t.mp = nominalMpForSize(best);
          t.auto_size = false;
        } else {
          t.auto_size = true;
          t.size = computeH3Size(t.ratio, t.mp || 0.8);
        }
      }
    }
    message = `已将组1的画面比例 ${source.ratio || '（空）'} 同步到所选 ${targets.length} 个组（各组按自己的 MP 档位匹配新分辨率）`;
  } else if (field === 'size') {
    for (const t of targets) {
      t.size = source.size;
      t.mp = source.mp;
      t.auto_size = !!source.auto_size;
    }
    message = `已将组1的分辨率 ${source.size || '（空）'}${source.auto_size ? '（自适应）' : ''} 同步到所选 ${targets.length} 个组`;
  } else if (field === 'frames') {
    const srcFrames = Number(source.frames) || 73;
    let aligned = 0;
    for (const t of targets) {
      const next = t.seamless ? relayEffectiveFramesForNet(srcFrames) : srcFrames;
      if (next !== srcFrames) aligned++;
      t.frames = next;
    }
    message = aligned
      ? `已将组1的有效成片时长同步到所选 ${targets.length} 个组（${aligned} 个无缝组按可用帧档位对齐）`
      : `已将组1的有效成片时长 ${framesToSeconds(srcFrames).toFixed(2)}s 同步到所选 ${targets.length} 个组`;
  } else if (field === 'seed') {
    const mode = seedModeOf(source);
    for (const t of targets) {
      t.seed = source.seed ?? -1;
      t.seed_mode = mode;
    }
    const shown = Number(source.seed) > 0 ? source.seed : -1;
    message = `已将组1的 Seed ${shown}（${SEED_MODE_META[mode]?.label || mode}）同步到所选 ${targets.length} 个组`;
  } else {
    return;
  }
  saveProject({ settings: ctx.s });
  renderGroups(source.id);
  toast(message, 'ok', 5600);
}
function _targetHasAdvancedData(t) {
  if (!t) return false;
  if (t.adv_enabled && Object.values(t.adv_enabled).some(Boolean)) return true;
  return ADV_MODULE_DEFS.some(m => m.fields.some(k => advHasValue(t[k])));
}
function syncGroupAdvancedToLater(source, onlyTargets = null, opts = {}) {
  const ctx = _groupSyncContext(source, onlyTargets);
  if (!ctx) return;
  const targets = ctx.targets;
  advEnsureState(source);
  for (const t of targets) advEnsureState(t);
  const existing = targets.filter(_targetHasAdvancedData);
  if (existing.length && !opts.skipOverwriteConfirm) {
    const ok = confirm(`将用组1的全部 Tela 官方高级功能（启用状态和保留参数）覆盖后面 ${existing.length} 个组已有的高级配置？\n提示词、基础参考素材、比例 / 分辨率 / 时长 / Seed 不会被改动；中间帧锚定也不会被同步。`);
    if (!ok) return;
  }
  for (const t of targets) {
    t.adv_enabled = cloneGroupSyncValue(source.adv_enabled);
    for (const m of ADV_MODULE_DEFS) {
      for (const key of m.fields) {
        if (source[key] === undefined) delete t[key];
        else t[key] = cloneGroupSyncValue(source[key]);
      }
    }
  }
  saveProject({ settings: ctx.s });
  renderGroups(source.id);
  toast(`已将组1的全部 Tela 官方高级功能（启用状态与参数）同步到所选 ${targets.length} 个组（不含中间帧锚定）`, 'ok', 6200);
}

function syncGroupSeamlessToLater(source, onlyTargets = null) {
  const ctx = _groupSyncContext(source, onlyTargets);
  if (!ctx || ctx.sourceIndex === 0) return;
  const targets = ctx.targets;
  const want = !!source.seamless;
  for (const t of targets) {
    const before = Number(t.frames) || 73;
    t.seamless = want;
    t.frames = want ? relayEffectiveFramesForNet(before) : snapFrames(before);
  }
  saveProject({ settings: ctx.s });
  renderGroups(source.id);
  toast(want
    ? `已将本组的无缝衔接开启状态同步到所选 ${targets.length} 个组（帧数按各自可用档位对齐；自定义接力视频不复制）`
    : `已将本组的无缝衔接关闭状态同步到所选 ${targets.length} 个组（帧数按普通档位对齐）`,
    'ok', 6200);
}

function runGroupSyncSelection(key, source, targets, fromPicker = false) {
  if (String(key).startsWith('ref-')) {
    syncGroupRefsToLater(String(key).slice(4), source, targets, { skipOverwriteConfirm: fromPicker });
  } else if (key === 'advanced') {
    syncGroupAdvancedToLater(source, targets, { skipOverwriteConfirm: fromPicker });
  } else if (key === 'seamless') {
    syncGroupSeamlessToLater(source, targets);
  } else {
    syncGroupQuickFieldToLater(key, source, targets);
  }
}

function requestGroupSync(key, source) {
  const ctx = _groupSyncContext(source);
  if (!ctx) return;
  const info = GROUP_SYNC_INFO[key];
  if (!info) return;
  // With only two groups in the project there is exactly one possible target.
  // Once the project has 3+ groups, always show the picker (even when a group
  // near the end has only one later group), so the target list is explicit and
  // never includes group 1 or groups before the current one.
  if ((ctx.groups || []).length <= 2) {
    runGroupSyncSelection(key, source, ctx.targets, false);
    return;
  }
  const rows = ctx.targets.map(t => `<label class="sync-target-option">
      <input type="checkbox" class="sync-target-cb" value="${escHtml(t.id)}" checked>
      <span>第 ${ctx.groups.indexOf(t) + 1} 组 · ${escHtml(t.name || t.id || '未命名')}</span>
    </label>`).join('');
  const dialog = el(`<div class="col sync-target-dialog">
    <h3>${escHtml(info.title)} — 选择目标组</h3>
    <div class="muted sync-target-desc">${escHtml(info.description)}</div>
    <div class="sync-target-toolbar">
      <label class="sync-target-master"><input type="checkbox" class="sync-target-all" checked><span>全选</span></label>
      <button type="button" class="btn small ghost sync-target-none">全部不选</button>
      <span class="sync-target-count"></span>
    </div>
    <div class="sync-target-list" role="group" aria-label="选择要同步的生成组">${rows}</div>
    <div class="sync-target-actions">
      <button type="button" class="btn small ghost sync-target-cancel">取消</button>
      <button type="button" class="btn ok sync-target-confirm">同步所选</button>
    </div>
  </div>`);
  openModal(dialog);
  const boxes = [...dialog.querySelectorAll('.sync-target-cb')];
  const allCb = dialog.querySelector('.sync-target-all');
  const countEl = dialog.querySelector('.sync-target-count');
  const confirmBtn = dialog.querySelector('.sync-target-confirm');
  const syncState = () => {
    const n = boxes.filter(b => b.checked).length;
    allCb.checked = n === boxes.length;
    allCb.indeterminate = n > 0 && n < boxes.length;
    countEl.textContent = `已选 ${n} / ${boxes.length} 组`;
    confirmBtn.disabled = n === 0;
    confirmBtn.textContent = n ? `同步所选（${n}）` : '同步所选';
  };
  allCb.onchange = () => {
    const checked = allCb.checked;
    boxes.forEach(b => { b.checked = checked; });
    syncState();
  };
  dialog.querySelector('.sync-target-none').onclick = () => {
    boxes.forEach(b => { b.checked = false; });
    syncState();
  };
  boxes.forEach(b => { b.onchange = syncState; });
  dialog.querySelector('.sync-target-cancel').onclick = () => closeModal();
  confirmBtn.onclick = () => {
    const ids = boxes.filter(b => b.checked).map(b => b.value);
    const selected = ctx.targets.filter(t => ids.includes(t.id));
    closeModal();
    if (!selected.length) return;
    runGroupSyncSelection(key, source, selected, true);
  };
  syncState();
}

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
  const groups = st().gen_groups || [];
  const isSyncSource = groups[0] === g && groups.length > 1;
  const syncTitles = {
    image: '把组1的图片参考（含每张图的 mp / :prompt / :w 等单独设置）同步到后续组',
    video: '把组1的视频参考（含裁剪 / 帧率 / 分辨率 / 音轨 / :prompt / :w）同步到后续组',
    audio: '把组1的音频参考及「音频驱动（口播）」状态同步到后续组',
  };
  for (const kind of ['image', 'video', 'audio']) {
    const label = { image: '图片参考', video: '视频参考', audio: '音频参考' }[kind];
    const arr = g.refs[kind] ||= [];
    const acc = kind === 'image' ? '语义引导' : kind === 'video' ? '内容/动作' : '音色/音轨';
    const isAudio = kind === 'audio';
    const driveOn = isAudio && !!g.audio_ref_drive;
    const sec = el(`<div class="ref-drop-sec" data-ref-kind="${kind}">
      <div class="ref-drop-head">
        <label>${label} (${arr.length}/${LIMITS[kind]}) · ${acc} &lt;${tagOf(kind)} n&gt;</label>
        ${isSyncSource ? groupSyncButtonHtml(`ref-${kind}`, syncTitles[kind]) : ''}
        ${kind === 'video' ? '<span class="muted ref-head-tip">⚙ 设置可开关视频音轨</span>' : ''}
        ${isAudio ? `<label class="audio-drive-switch${driveOn ? ' on' : ''}" title="Tela 0.6.1 只能整组切换（不能对每个音频单独设置）。关闭：上传音频只作为音色/声线参考，按提示词台词生成；开启：上传音频直接作为口播音轨，人物按音频内容对口型（只允许 1 个音频参考）。">
          <input type="checkbox" class="audio-drive-cb" ${driveOn ? 'checked' : ''}>
          <span class="audio-drive-track" aria-hidden="true"></span>
          <span>音频驱动（口播）</span>
        </label>` : ''}
      </div>
      ${isAudio ? `<div class="muted audio-drive-note">${arr.length
        ? (driveOn ? '整组模式：当前直接口播，视频按上传音频内容对口型。' : '整组模式：当前音色参考，人物用这个声线说提示词里的台词。')
        : '先上传音频参考；整组切换：关闭=音色参考，开启=直接口播/对口型。'}</div>` : ''}
      <div class="row" style="flex-wrap:wrap;gap:6px"></div>
    </div>`);
    const list = sec.querySelector('.row');
    const driveCb = sec.querySelector('.audio-drive-cb');
    if (driveCb) {
      driveCb.onchange = () => {
        g.audio_ref_drive = driveCb.checked;
        saveProject({ settings: st() });
        renderGroupRefs(g, wrap);
      };
    }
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
        kind === 'video' && r.include_audio === false ? '仅画面' : '',
        kind === 'audio' ? (g.audio_ref_drive ? '口播驱动' : '音色参考') : '',
        r.prompt_only ? '仅提示词' : '', r.scope_windows ? 'w' + r.scope_windows : ''].filter(Boolean);
      const cfgTitle = kind === 'video' ? '截取 / 分辨率 / 是否参考视频音频设置'
        : kind === 'audio' ? '截取范围 / 音频设置'
        : '截取 / 分辨率设置';
      const chip = el(`<div class="ref-chip" data-idx="${i}" title="拖动可调整顺序，影响 <${tagOf(kind)} n> 编号">${thumb}
        <button type="button" class="ref-insert" title="点击把 &lt;${tagOf(kind)} ${i + 1}&gt; 插入到提示词当前光标位置">&lt;${tagOf(kind)} ${i + 1}&gt;</button>
        ${badges.length ? `<span class="pin" style="color:var(--acc)">${badges.join(' · ')}</span>` : ''}
        <span class="cfgbtn" style="cursor:pointer;padding:0 2px" title="${cfgTitle}">⚙</span>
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

function anyflow2Config(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (!m) return null;
  const list = (models && models.anyflow2_adapters) || [];
  const re = m === 'ref2va' ? /ref2va/i : (m === 't2va' ? /t2va/i : null);
  if (!re) return null;
  const adapter = list.find(f => re.test(f.name || '') || re.test(f.path || '')) || null;
  const base = (models && models.anyflow2_bases) ? (models.anyflow2_bases[m] || null) : null;
  return { mode: m, adapter, base };
}

function anyflow2Hint(mode) {
  const af = anyflow2Config(mode);
  if (!mode) return '未选择模式：启用本卡片后再选择 Ref2VA / T2VA。';
  if (!af) return 'AnyFlow 模式无效。';
  return `基座：${af.base?.name || '未找到'} · 适配器：${af.adapter?.name || '未找到'}（:fold） · euler / 4 步 / CFG 1 / shift 12/3`;
}

function pih3DwdConfig(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (!m) return null;
  if (m !== '2step' && m !== '4step') return null;
  const list = (models && models.pih3_dwd_adapters) || [];
  const re = m === '2step' ? /2step/i : /4step/i;
  const adapter = list.find(f => re.test(f.name || '') && /dwd_adapter/i.test(f.name || '')) || null;
  const base = (models && models.pih3_dwd_bases) ? (models.pih3_dwd_bases[m] || null) : null;
  return { mode: m, adapter, base };
}

function pih3DwdHint(mode) {
  const dd = pih3DwdConfig(mode);
  if (!mode) return '未选择模式：启用本卡片后再选择 4 步 / 2 步 DWD。';
  if (!dd) return 'pi-H3 DWD 模式无效。';
  const steps = dd.mode === '2step' ? 2 : 4;
  return `基座：${dd.base?.name || '未找到'} · 适配器：${dd.adapter?.name || '未找到'} · piflow / ${steps} 步 / CFG 1 / shift 12/3 / spark（DWD 直接输出像素，跳过 Video VAE）`;
}

function platoConfig(mode) {
  const id = String(mode || '').trim().toLowerCase();
  if (!id) return null;
  const profiles = (models && models.plato_profiles) || [];
  const p = profiles.find(x => String(x.id || '').toLowerCase() === id)
    || profiles.find(x => String(x.mode || '').toLowerCase() === id && String(x.quant || 'bf16').toLowerCase() === 'bf16')
    || profiles.find(x => String(x.mode || '').toLowerCase() === id);
  if (p) {
    return {
      id: String(p.id || p.mode || '').toLowerCase(),
      mode: String(p.mode || '').toLowerCase(),
      quant: String(p.quant || 'bf16').toLowerCase(),
      encoder: p.encoder || null,
      key: p.key || null,
    };
  }
  const parts = id.split('_');
  const m = parts[0];
  if (!['2b', '4b', '8b'].includes(m)) return null;
  const quant = parts.length > 1 ? parts.slice(1).join('_') : 'bf16';
  const encoder = ((models && models.plato_encoders) || []).find(e =>
    String(e.mode || '').toLowerCase() === m && String(e.quant || 'bf16').toLowerCase() === quant) || null;
  const key = ((models && models.plato_keys) || []).find(k => String(k.name || '').toLowerCase().includes(`qwen3vl_${m}_to_h3_32b`)) || null;
  return { id, mode: m, quant, encoder, key };
}

function platoHint(mode) {
  if (!mode) return '未选择模式：启用本卡片后再选择 Plato 小文本编码器。';
  const pc = platoConfig(mode);
  if (!pc) return 'Plato Keys 模式无效。';
  const q = String(pc.quant || 'bf16').toLowerCase();
  const qLabel = q === 'nvfp4' ? 'NVFP4（非 Blackwell 自动 BF16 反量化）' : (q === 'w4a8' ? 'W4A8 INT4' : 'BF16');
  return `小文本编码器：${pc.encoder?.name || '未安装'} · Plato key：${pc.key?.name || '未安装'} · 文本量化 ${qLabel}；下一普通任务自动恢复 32B 文本编码器。`;
}

function dialRackItems(g) {
  return (Array.isArray(g.dial_rack) ? g.dial_rack : [])
    .filter(d => d && String(d.name || '').trim());
}

function dialRackHas(g) {
  return dialRackItems(g).length > 0;
}

function dialFileKnown(name) {
  const n = String(name || '').trim();
  const list = (models && models.dials) || [];
  return list.find(f => f.name === n || String(f.name || '').replace(/\.safetensors$/i, '') === n) || null;
}

function dialRackSpec(d) {
  const raw = d?.strength;
  const strength = (raw === undefined || raw === null || String(raw).trim() === '')
    ? 1 : Number(raw);
  const value = Number.isFinite(strength) ? strength : 1;
  return `${String(d?.name || '').trim()}:${value}${d?.hold ? ':hold' : ''}`;
}

function refAdvHas(g) {
  const present = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  return !!(g.ref_tokens || g.ref_vlm_drop || present(g.guide_megapixels) || present(g.sheet_megapixels) || g.ref_mask?.path);
}

function fastH3Config() {
  const list = (models && models.fasth3_models) || [];
  return list.find(f => /fasth3_omniref_8step_pruned_int8_convrot\.safetensors$/i.test(String(f.name || '')))
    || list.find(f => /fasth3/i.test(String(f.name || ''))) || null;
}

function fastH3Hint(on) {
  if (!on) return '未选择模式：启用本卡片后再选择 FastH3 Omni。';
  const fm = fastH3Config();
  if (!fm) return 'FastH3 Omni checkpoint 未安装（需要 models/diffusion_models/fasth3_*.safetensors）';
  return `Checkpoint：${fm.name} · 32-bin PDD · 强制 8 步 · euler / CFG 1 / shift 12/3 · 不加载项目 LoRA`;
}

function groupParamError(g, opts = {}) {
  g = advEffectiveGroup(g);
  if (!opts.skipPrompt && (!g.prompt || !g.prompt.trim())) return '请先写提示词';
  const advErr = advStateError(g);
  if (advErr) return advErr;
  const audioRefs = (g.refs?.audio || []).filter(r => r && r.path);
  if (g.audio_ref_drive && audioRefs.length > 1) {
    return '「音频驱动（口播）」只能配合 1 个音频参考；多个音频参考请关闭该开关，用作多说话人音色参考';
  }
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
  if (g.keyframe_until !== undefined && g.keyframe_until !== null && String(g.keyframe_until).trim() !== '') {
    const ku = Number(g.keyframe_until);
    if (!Number.isFinite(ku) || ku < 0 || ku > 1) return 'keyframe-until 需要在 0–1 之间';
  }
  const dialRack = dialRackItems(g);
  if (dialRack.length && g.dial && String(g.dial).trim()) {
    return '原始 Dial 文本框与 Dial Rack 只能二选一：请清空其中一个';
  }
  if (dialRack.length > 8) return 'Dial Rack 最多 8 个 Dial';
  for (const d of dialRack) {
    if (!dialFileKnown(d.name)) {
      return `Dial 未安装：${d.name}（请把 *.safetensors 放到 models/dials/ 后刷新模型）`;
    }
    const v = Number(d.strength === '' || d.strength === undefined || d.strength === null ? 1 : d.strength);
    if (!Number.isFinite(v) || v < -10 || v > 10) return 'Dial 强度需要在 -10 到 10 之间';
  }
  if (g.ref_tokens && !['full', 'pcrg', 'codec'].includes(String(g.ref_tokens))) {
    return '参考 token 剪枝只支持 full、pcrg 或 codec';
  }
  if (g.ref_vlm_drop && !['on', 'off'].includes(String(g.ref_vlm_drop))) {
    return 'ref-vlm-drop 只能是 on 或 off';
  }
  for (const [key, label] of [['guide_megapixels', 'guide-megapixels'], ['sheet_megapixels', 'sheet-megapixels']]) {
    const raw = g[key];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) return `${label} 需要是正数`;
  }
  if (g.ref_mask?.path) {
    if (!['pcrg', 'codec'].includes(String(g.ref_tokens || ''))) {
      return '参考保留遮罩 ref-mask 需要在本组「参考 token 剪枝」中选择 pcrg 或 codec';
    }
    const guideVideos = (g.refs?.video || []).filter(r => r.path && !r.prompt_only);
    if (!guideVideos.length) return 'ref-mask / pcrg|codec 需要至少一个非 :prompt 的视频参考';
    if (guideVideos.length > 1) return 'ref-mask 不支持多个视频参考（Tela 预检会拒绝）';
    if (g.win_enabled) return 'ref-mask / pcrg|codec 不支持长视频窗口化，请关闭窗口化或改用 ref-tokens full';
  }
  const effRT = String(g.ref_tokens || s.ref_tokens || '').trim().toLowerCase();
  if (g.win_enabled && (effRT === 'pcrg' || effRT === 'codec' || effRT.startsWith('pcrg:') || effRT.startsWith('codec:'))) {
    return '长视频窗口化不支持 ref-tokens pcrg/codec，请关闭窗口化或改用 full';
  }
  if (effRT === 'codec' || effRT.startsWith('codec:')) {
    if (!((models && models.codecopsd_loras) || []).length) {
      return 'CodecOPSD LoRA 未安装：请把 codecopsd_minimax_h3_ref2va.safetensors 放到 models/loras/ 后刷新';
    }
    if (g.control_enabled) return 'ControlNet 不支持 CodecOPSD codec（:ref LoRA），请关闭 ControlNet 或改用 full';
    if (g.anyflow_mode) return 'CodecOPSD 暂不能与 AnyFlow 2.0 同时使用';
    if (g.pih3_dwd) return 'CodecOPSD 暂不能与 pi-H3 1.5 DWD 同时使用';
    if (g.fasth3_omni) return 'CodecOPSD 暂不能与 FastH3 Omni 同时使用';
    if (g.remake_enabled) return 'CodecOPSD 暂不能与 Viggle Remake 同时使用';
  }
  if (g.step_cache && !['off', 'reuse', 'tea', 'taylor', 'reuse+tea', 'reuse+taylor', 'liteca'].includes(String(g.step_cache))) {
    return 'step-cache 取值无效';
  }
  const cacheNums = [
    ['step_cache_thresh', 'step-cache-thresh', (v) => Number.isFinite(v) && v > 0, '需要正有限数'],
    ['step_cache_alpha', 'step-cache-alpha', (v) => Number.isFinite(v) && v >= -1 && v <= 2, '需要在 -1 到 2 之间'],
    ['reuse_blocks', 'reuse-blocks', (v) => Number.isInteger(v) && v >= 0, '需要是 ≥0 的整数'],
    ['reuse_anchor', 'reuse-anchor', (v) => Number.isInteger(v) && v >= 0, '需要是 ≥0 的整数'],
  ];
  for (const [key, label, ok, msg] of cacheNums) {
    const raw = g[key];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const v = Number(raw);
    if (!ok(v)) return `${label} ${msg}`;
  }
  for (const [key, label] of [['reuse', 'reuse'], ['swiglu_quant', 'swiglu-quant'], ['spark_reblock_reuse', 'spark-reblock-reuse']]) {
    if (g[key] && !['on', 'off'].includes(String(g[key]))) return `${label} 只能是 on 或 off`;
  }
  if (g.reuse_schedule && !['adaptive', 'flat'].includes(String(g.reuse_schedule))) return 'reuse-schedule 只能是 adaptive 或 flat';
  if (g.ref_cache) {
    const rc = String(g.ref_cache).trim().toLowerCase();
    if (!/^(off|auto|dna|dna:[1-9]\d*)$/.test(rc)) return 'ref-cache 需要是 off / auto / dna / dna:N（N 为正整数）';
  }
  if (g.spectral) {
    const sp = String(g.spectral).trim().toLowerCase();
    if (!/^(off|on|speed)(?::.*)?$/.test(sp)) return 'spectral 需要以 off/on/speed 开头，可带 :delta[:min_scale] 或 :schedule';
  }
  for (const kind of ['image', 'video']) {
    for (const r of (g.refs?.[kind] || [])) {
      if (!r.path) continue;
      const sw = String(r.scope_windows || '').trim();
      if (sw && !/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(sw)) {
        return `参考素材作用窗口格式无效（${sw}）：请填 0-2 或 0,2，或留空`;
      }
      if (r.prompt_only && r.pin !== undefined && r.pin !== null) {
        return '仅提示词（:prompt）参考不能同时作为中间帧锚定（pins）';
      }
    }
  }
  const promptOnlyUsed = [...(g.refs?.image || []), ...(g.refs?.video || [])].some(r => r.path && r.prompt_only);
  if (g.anyflow_mode) {
    const af = anyflow2Config(g.anyflow_mode);
    if (g.pih3_dwd) return 'AnyFlow 2.0 与 pi-H3 1.5 DWD 只能二选一，请关闭其中一个';
    if (!af) return 'AnyFlow 2.0 模式无效';
    if (!af.adapter?.path) return 'AnyFlow 2.0 适配器未安装（需要 models/loras/AnyFlow2/anyflow2_h3_*.safetensors）';
    if (!af.base?.path) return 'AnyFlow 2.0 基座模型未找到（需要 H3 Ref2VA / FL2VA INT8）';
    if (g.remake_enabled) return 'AnyFlow 2.0 不能与 Viggle Remake 同时使用';
    if (g.control_enabled) return 'AnyFlow 2.0 暂不支持 ControlNet';
    if (g.win_enabled) return 'AnyFlow 2.0 暂不支持长视频窗口化';
    if (g.edit_canvas?.path || g.edit_mask?.path || g.edit_facefix) return 'AnyFlow 2.0 暂不支持局部重绘 / FaceFix';
    if (g.extend_video?.path || g.seamless) return 'AnyFlow 2.0 暂不支持 Extend / 无缝接力';
    if (g.dub_video?.path) return 'AnyFlow 2.0 暂不支持 Dub';
    if ((g.lu_mode && g.lu_mode !== 'off') || g.lu_adapter || g.lu_canvas?.path) return 'AnyFlow 2.0 不能与潜空间放大 / TaoMate 同时使用';
    if (g.guidance || g.slg || g.dial || dialRackHas(g)) return 'AnyFlow 2.0 暂不支持 Guidance / SLG / Dial';
    if ((g.pins || []).some(p => p.path)) return 'AnyFlow 2.0 暂不支持中间帧锚定（pins）';
    if (g.first_frame?.path || g.last_frame?.path) return 'AnyFlow 2.0 首版不支持首帧 / 尾帧';
    if (Number(g.prefix_noise_aug) > 0) return 'AnyFlow 2.0 暂不支持 prefix-noise-aug';
    if (g.audio_custom?.path) return 'AnyFlow 2.0 暂不支持外部音轨；可用音频模式或参考音频';
    if (g.anyflow_mode === 't2va' &&
        ((g.refs?.image || []).some(r => r.path) || (g.refs?.video || []).some(r => r.path) || g.refmod_name)) {
      return 'AnyFlow T2VA 是文生视频模式，请移除图片/视频参考或改用 Ref2VA';
    }
    if (g.anyflow_mode === 'ref2va' &&
        !((g.refs?.image || []).some(r => r.path) || (g.refs?.video || []).some(r => r.path) || g.refmod_name)) {
      return 'AnyFlow Ref2VA 模式至少需要 1 张图片/视频参考或 RefMod；纯文字请改用 T2VA 模式';
    }
  }
  if (g.pih3_dwd) {
    const dd = pih3DwdConfig(g.pih3_dwd);
    if (!dd) return 'pi-H3 DWD 模式无效';
    if (!dd.adapter?.path) return `pi-H3 ${g.pih3_dwd === '2step' ? '2' : '4'} 步 DWD 适配器未安装（需要 models/loras/pi-H3/pi_h3_1_5_*step_dwd_adapter_int8_convrot.safetensors）`;
    if (!dd.base?.path) return 'pi-H3 DWD 基座模型未找到（需要 H3 FL2VA INT8）';
    if ((Number(g.frames) || 73) < 5) return 'pi-H3 DWD 需要视频输出（帧数 ≥ 5）';
    if (g.anyflow_mode) return 'pi-H3 1.5 DWD 与 AnyFlow 2.0 只能二选一，请关闭其中一个';
    if (g.remake_enabled) return 'pi-H3 DWD 不能与 Viggle Remake 同时使用';
    if (g.control_enabled) return 'pi-H3 DWD 暂不支持 ControlNet';
    if (g.win_enabled) return 'pi-H3 DWD 暂不支持长视频窗口化';
    if (g.edit_canvas?.path || g.edit_mask?.path || g.edit_facefix) return 'pi-H3 DWD 暂不支持局部重绘 / FaceFix';
    if (g.extend_video?.path || g.seamless) return 'pi-H3 DWD 暂不支持 Extend / 无缝接力';
    if (g.dub_video?.path) return 'pi-H3 DWD 暂不支持 Dub';
    if ((g.lu_mode && g.lu_mode !== 'off') || g.lu_adapter || g.lu_canvas?.path) return 'pi-H3 DWD 不能与潜空间放大 / TaoMate 同时使用';
    if (g.guidance || g.slg || g.dial || dialRackHas(g)) return 'pi-H3 DWD 暂不支持 Guidance / SLG / Dial';
    if ((g.pins || []).some(p => p.path)) return 'pi-H3 DWD 暂不支持中间帧锚定（pins）';
    if (Number(g.prefix_noise_aug) > 0) return 'pi-H3 DWD 暂不支持 prefix-noise-aug';
    if (g.audio_custom?.path) return 'pi-H3 DWD 暂不支持外部音轨';
    if ((g.refs?.image || []).some(r => r.path) || (g.refs?.video || []).some(r => r.path)) {
      return 'pi-H3 DWD 首版仅支持纯文字 / 首帧 / 尾帧；请移除图片或视频参考（官方 pi-H3 1.5 适配器未声明参考图条件）';
    }
    if ((g.refs?.audio || []).some(r => r.path)) return 'pi-H3 DWD 暂不支持音频参考；请移除或改用音频模式';
    if (g.refmod_name) return 'pi-H3 DWD 暂不支持 RefMod；请移除 RefMod';
    if (['forced'].includes(String(g.audio_mode || 'auto'))) return 'pi-H3 DWD 不支持 forced 音频模式；请用自动/生成或无音频';
  }
  if (g.plato_mode) {
    const pc = platoConfig(g.plato_mode);
    if (!pc) return 'Plato Keys 模式无效';
    const q = String(pc.quant || 'bf16').toLowerCase();
    const qLabel = q === 'bf16' ? '' : ` ${q.toUpperCase()}`;
    if (!pc.encoder?.path) {
      return `Plato ${pc.mode.toUpperCase()}${qLabel} 小文本编码器未安装（请在 models/text_encoders 放置对应的${q === 'bf16' ? ' Qwen3-VL HF 目录' : '量化 .safetensors 文件'}）`;
    }
    if (!pc.key?.path) return `Plato ${pc.mode.toUpperCase()} 投影 key 未安装（需要 qwen3vl_${pc.mode}_to_h3_32b_ridge.safetensors）`;
    if (g.anyflow_mode) return 'Plato Keys 与 AnyFlow 2.0 暂不能同时使用，请关闭其中一个';
    if (g.pih3_dwd) return 'Plato Keys 与 pi-H3 1.5 DWD 暂不能同时使用，请关闭其中一个';
    if (g.remake_enabled) return 'Plato Keys 暂不能与 Viggle Remake 同时使用';
  }
  if (g.fasth3_omni) {
    const fm = fastH3Config();
    if (!fm?.path) return 'FastH3 Omni checkpoint 未安装（需要 models/diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors）';
    if (g.anyflow_mode || g.pih3_dwd || g.plato_mode || g.remake_enabled) {
      return 'FastH3 Omni 不能与 AnyFlow 2.0 / pi-H3 DWD / Plato Keys / Viggle Remake 同时使用';
    }
    if ((Number(g.frames) || 73) < 5) return 'FastH3 Omni 需要视频输出（帧数 ≥ 5）';
    if (g.first_frame?.path || g.last_frame?.path) return 'FastH3 Omni 首版不支持首帧 / 尾帧；请改用图片/视频参考';
    if (g.control_enabled) return 'FastH3 Omni 暂不支持 ControlNet';
    if (g.win_enabled) return 'FastH3 Omni 暂不支持长视频窗口化';
    if (g.edit_canvas?.path || g.edit_mask?.path || g.edit_facefix) return 'FastH3 Omni 暂不支持局部重绘 / FaceFix';
    if (g.extend_video?.path || g.seamless) return 'FastH3 Omni 暂不支持 Extend / 无缝接力';
    if (g.dub_video?.path) return 'FastH3 Omni 暂不支持 Dub';
    if ((g.lu_mode && g.lu_mode !== 'off') || g.lu_adapter || g.lu_canvas?.path) return 'FastH3 Omni 不能与潜空间放大 / TaoMate 同时使用';
    if (g.guidance || g.slg || g.dial || dialRackHas(g)) return 'FastH3 Omni 暂不支持 Guidance / SLG / Dials';
    if ((g.pins || []).some(p => p.path)) return 'FastH3 Omni 暂不支持中间帧锚定（pins）';
    if (Number(g.prefix_noise_aug) > 0) return 'FastH3 Omni 暂不支持 prefix-noise-aug';
    if (g.audio_custom?.path) return 'FastH3 Omni 暂不支持外部音轨（audio_custom）；可用音频模式或音频参考';
    if (String(g.audio_mode || 'auto') === 'forced' || advAudioValue(g) === 'forced') {
      return 'FastH3 Omni 不支持 forced 音频模式；请关闭「音频驱动（口播）」或改用自动/生成/无音频';
    }
  }
  if (g.remake_enabled) {
    if (!g.remake_model) return 'Viggle Remake 需要选择 Remake 专用模型（swap/edit INT4 或 INT8）';
    const rv = (g.refs?.video || []).filter(r => r.path);
    if (rv.length !== 1) return `Viggle Remake 需要恰好 1 个视频参考作为 guide 视频（当前 ${rv.length} 个）`;
    if (rv[0].include_audio === false) return 'Viggle Remake 需要 guide 视频保留音轨：请在视频参考设置里勾选「是否参考视频音频」';
    const hasVisual = (g.refs?.image || []).some(r => r.path) || !!g.refmod_name;
    if (!hasVisual) return 'Viggle Remake 至少需要 1 张图片参考或一个已烘焙的视觉 RefMod（角色/服装参考表）';
    if (promptOnlyUsed) return 'Viggle Remake 需要每个参考素材提供 VAE latent，不能用 :prompt 仅提示词参考';
    if ((g.refs?.audio || []).length) return 'Viggle Remake 固定使用 guide 视频自带的音轨（audio=forced），请移除音频参考';
    if ((g.frames || 73) < 5) return 'Viggle Remake 需要视频输出（帧数 ≥ 5）';
    if (g.edit_facefix || g.edit_canvas?.path || g.edit_mask?.path) return 'Viggle Remake 不能与局部重绘/FaceFix 同时使用；视频编辑请选 Remake Edit 模型并用中间帧锚定（pins）';
    if (g.win_enabled) return 'Viggle Remake 不能与长视频窗口化同时使用';
    if (g.extend_video?.path || g.seamless) return 'Viggle Remake 不能与 Extend 续写/无缝接力同时使用';
    if (g.control_enabled) return 'Viggle Remake 不能与 ControlNet 同时使用';
    if (g.guidance || g.slg || g.dial || dialRackHas(g)) return 'Viggle Remake 不能与 Guidance / SLG / Dial 同时使用';
    if (g.dub_video?.path) return 'Viggle Remake 不能与仅配音 Dub 同时使用';
    if (g.audio_custom?.path || String(g.audio_mode || 'auto') !== 'auto') return 'Viggle Remake 固定使用 guide 视频音轨（audio=forced），请把音频模式设为“自动”并清空外部音轨';
    if (Number(g.prefix_noise_aug) > 0) return 'Viggle Remake 不能与 prefix-noise-aug 同时使用';
  }
  const luMode = String(g.lu_mode || 'off');
  if (luMode && luMode !== 'off') {
    if (!['refine', 'split', 'upscale_only', 'same_size'].includes(luMode)) return 'Latent Upscaler 模式无效，请重新选择';
    if (luMode !== 'same_size' && !g.lu_model) return 'Latent Upscaler 需要选择放大器模型（把模型放到 models/latent_upscale_models/ 后刷新）';
    if (g.remake_enabled) return 'Latent Upscaler 不能与 Viggle Remake 同时使用';
    if (g.dub_video?.path) return 'Latent Upscaler 不能与仅配音 Dub 同时使用';
    if (g.edit_canvas?.path || g.edit_mask?.path) return 'Latent Upscaler 暂不与局部重绘的画布/遮罩同时使用';
    if (g.edit_facefix) return 'Latent Upscaler 不能与 FaceFix 同时使用';
    if (g.extend_video?.path || g.seamless) return 'Latent Upscaler 暂不与 Extend 续写/无缝接力同时使用';
    if (g.control_enabled && luMode !== 'upscale_only') return 'Latent Upscaler 的 split/refine/same_size 模式不能与 ControlNet 同时使用；可改用“只放大 latent”模式';
    if (luMode === 'split' && g.win_enabled) return 'Latent split 两阶段模式不能与长视频窗口化同时使用';
    const looksTaoUp = luMode !== 'same_size' && isTaoMateUpsampler(g.lu_model);
    if (luMode === 'refine') {
      const taoRequested = looksTaoUp || !!g.lu_adapter || !!g.lu_canvas?.path;
      if (taoRequested) {
        if (!looksTaoUp) return 'TaoMate-RefVSR 需要把放大器模型选为 upsampler.safetensors（或点「应用 TaoMate-RefVSR 推荐参数」）';
        if (!g.lu_adapter) return 'TaoMate-RefVSR 需要选择 adapter LoRA（或点「应用 TaoMate-RefVSR 推荐参数」）';
        if (g.lu_steps !== undefined && g.lu_steps !== null && String(g.lu_steps).trim() !== '') {
          const stp = Number(g.lu_steps);
          if (stp !== 1 && stp !== 2) return 'TaoMate-RefVSR 的阶段 2 步数只能是 1 或 2';
        }
      }
    } else if (looksTaoUp) {
      return 'TaoMate-RefVSR / 参考超分需要把 Latent Upscaler 模式设为「放大 + 精修」';
    }
    if (luMode === 'refine' || luMode === 'same_size') {
      const d = Number(g.lu_denoise);
      if (!(d > 0 && d <= 1)) return 'Latent 精修需要填写 denoise（0 < denoise ≤ 1）' + (luMode === 'same_size' ? '；同尺寸精修必填' : '');
    }
    if (luMode === 'split') {
      const m = /^\s*(\d+)\s*\+\s*(\d+)\s*$/.exec(String(g.lu_split || ''));
      if (!m) return 'Latent split 需要填写 S1+S2，例如 6+2';
      const total = Number(m[1]) + Number(m[2]);
      const current = currentSamplingSteps();
      if (current !== total) return `Latent split 需要本组总步数 = S1+S2 = ${total}（当前 ${current} 步）；请把项目采样步数改为 ${total}，或改用精修/只放大模式`;
    }
    if (luMode !== 'same_size') {
      if (g.lu_size !== undefined && g.lu_size !== null && String(g.lu_size).trim() !== '') {
        const m = /^\s*(\d+)\s*[xX]\s*(\d+)\s*$/.exec(String(g.lu_size));
        if (!m) return 'Latent 目标尺寸格式应为 WxH，例如 960x544';
        const w = Number(m[1]), h = Number(m[2]);
        if (w <= 0 || h <= 0 || w % 32 !== 0 || h % 32 !== 0) return 'Latent 目标尺寸的宽高必须都是 32 的倍数';
      }
      if (g.lu_scale !== undefined && g.lu_scale !== null && String(g.lu_scale).trim() !== '') {
        const sc = Number(g.lu_scale);
        if (!Number.isFinite(sc) || sc <= 0) return 'Latent 放大倍率需要为正数';
        if (g.lu_size !== undefined && g.lu_size !== null && String(g.lu_size).trim() !== '') return 'Latent 目标尺寸 size 与放大倍率 scale 只能填一个';
      }
    }
    if (luMode === 'refine' || luMode === 'same_size') {
      if (g.lu_steps !== undefined && g.lu_steps !== null && String(g.lu_steps).trim() !== '') {
        const stp = Number(g.lu_steps);
        if (!Number.isInteger(stp) || stp < 1 || stp > 1000) return 'Latent 阶段 2 步数需要是 1–1000 的整数';
      }
    }
    if (luMode !== 'upscale_only'
      && g.lu_spark_warmup !== undefined && g.lu_spark_warmup !== null && String(g.lu_spark_warmup).trim() !== '') {
      const wm = Number(g.lu_spark_warmup);
      if (!(wm >= 0 && wm <= 1)) return '阶段 2 Spark warmup 需要在 0–1 之间';
    }
  }
  if (g.seamless && g.extend_video?.path) return '“无缝衔接”与自定义 Extend 续写只能二选一，请关闭其中一个';
  const cnOn = !!g.control_enabled;
  if (cnOn) {
    if (!g.control_model) return 'ControlNet 需要选择模型';
    if (!g.control_guide?.path) return 'ControlNet 需要上传控制引导图/视频';
    if (g.win_enabled) return 'ControlNet 不能与长视频窗口化同时使用，请关闭窗口化';
    if (g.edit_canvas?.path || g.edit_facefix) return 'ControlNet 不能与局部重绘/FaceFix 同时使用';
    if (String(s.step_cache || '').trim()) return 'ControlNet 需要先把 step-cache 设为空/off';
    if (String(s.ref_cache || '').trim()) return 'ControlNet 需要先把 ref-cache 设为空/off';
    if (String(s.spectral || '').trim() && s.spectral !== 'off') return 'ControlNet 需要先把 Spectral 设为空/off';
    if (g.step_cache && g.step_cache !== 'off') return 'ControlNet 不能与本组 step-cache 细项同时使用，请把本组 step-cache 设为空/off';
    if (g.reuse === 'on') return 'ControlNet 不支持块级 KV 复用（reuse），请把本组 reuse 设为空/off';
    if (g.ref_cache && g.ref_cache !== 'off') return 'ControlNet 不能与本组 ref-cache 同时使用，请把本组 ref-cache 设为空/off';
    if (g.spectral && g.spectral !== 'off') return 'ControlNet 不支持 Spectral，请把本组 spectral 设为空/off';
    const cnRT = String(g.ref_tokens || s.ref_tokens || '').trim();
    if (/^pcrg/i.test(cnRT)) return 'ControlNet 不支持 ref-tokens pcrg，请改为空或 full';
    if (/^codec/i.test(cnRT)) return 'ControlNet 不支持 CodecOPSD codec（:ref LoRA），请改为空或 full';
  }
  if (g.edit_facefix && (!g.edit_canvas?.path || !g.edit_mask?.path)) return 'FaceFix 需要同时提供画布和遮罩';
  if (g.edit_mask?.path && !g.edit_canvas?.path) return '局部重绘遮罩需要先提供画布';
  if (g.win_enabled && !(Number(g.win_frames) > 0)) return '窗口化需要填写 window-frames（>0）';
  if (g.prefix_noise_aug !== null && g.prefix_noise_aug !== undefined && g.prefix_noise_aug !== '' &&
      (!Number.isFinite(Number(g.prefix_noise_aug)) || Number(g.prefix_noise_aug) < 0 || Number(g.prefix_noise_aug) > 0.5)) {
    return 'prefix-noise-aug 需要在 0–0.5 之间';
  }
  if (g.spark_warmup !== null && g.spark_warmup !== undefined && g.spark_warmup !== '' &&
      (!Number.isFinite(Number(g.spark_warmup)) || Number(g.spark_warmup) < 0 || Number(g.spark_warmup) > 1)) {
    return 'Spark warmup 需要在 0–1 之间';
  }
  if (g.spark_min_rows !== null && g.spark_min_rows !== undefined && g.spark_min_rows !== '') {
    const rows = Number(g.spark_min_rows);
    if (!Number.isInteger(rows) || rows < 0) return 'Spark min rows 需要是非负整数（0 关闭阈值）';
  }
  const pd = engineDefaults || {};
  const vErr = videoEncodeError(g.video_codec || pd.video_codec || 'libx264',
    g.video_preset || pd.video_preset || '');
  if (vErr) return vErr;
  if ((g.guidance || g.slg || g.dial || dialRackHas(g)) && (g.win_enabled || cnOn || g.edit_canvas?.path || g.edit_facefix)) {
    return 'Guidance / SLG / Dial 与窗口化、ControlNet、局部重绘/FaceFix 不能同时使用';
  }
  if (g.dub_video?.path && String(g.audio_mode || '') === 'none') {
    return '仅配音 Dub 不能与音频模式 none 同时使用：请把音频模式设为“自动”';
  }
  if (g.edit_facefix && (g.first_frame?.path || g.last_frame?.path || (g.pins || []).some(p => p.path))) {
    return 'FaceFix 不能与首帧/尾帧或中间帧锚定同时使用';
  }
  if (g.win_enabled) {
    if (Number(s.cfg) > 1) return '窗口化需要 CFG=1.0 或更低（请回到模型设置把 CFG 改为 1）';
    if (Number(g.keyframe_until) > 0) return '窗口化不能与 keyframe-until > 0 同时使用';
    const blend = String(g.win_blend || 'auto').split(':')[0].toLowerCase();
    const sampler = String(s.sampler || '').toLowerCase();
    if (blend === 'average' || blend === 'warmup') {
      if (['res_multistep', 'er_sde', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde'].includes(sampler)) {
        return '窗口化 blend=average/warmup 需要 0-history 采样器（lcm/euler/piflow/res_2s/euler_ancestral），请改采样器或改用 pin';
      }
    }
  }
  if (Number(g.prefix_noise_aug) > 0 && (g.dub_video?.path || g.edit_canvas?.path || g.edit_facefix)) {
    return 'prefix-noise-aug 不能与 Dub、局部重绘画布/遮罩或 FaceFix 同时使用';
  }
  return null;
}

// 组 → 引擎任务参数快照（不含无缝绑定；无缝在提交/链式运行时按上一组视频绑定）
function buildGroupParams(g) {
  const rawG = g;
  normalizeGroupDimension(rawG);
  syncPromptEditor(rawG);
  g = advEffectiveGroup(rawG);
  const refs = [];
  (g.refs?.image || []).forEach(r => refs.push({ kind: 'image', path: r.prep_path || r.path, size_mod: r.mp || undefined,
    scope_windows: r.scope_windows || undefined, prompt_only: !!r.prompt_only }));
  (g.refs?.video || []).forEach(r => refs.push({ kind: 'video', path: r.prep_path || r.path, size_mod: r.mp || undefined,
    scope_windows: r.scope_windows || undefined, prompt_only: !!r.prompt_only }));
  (g.refs?.audio || []).forEach(r => refs.push({ kind: 'audio', path: r.prep_path || r.path }));
  // 中间帧锚定（AddGuide pins）：锚定图带 pin 帧号，随 refs 一起提交
  (g.pins || []).forEach(p => { if (p.path) refs.push({ kind: 'image', path: p.path, pin: p.pin ?? 0 }); });
  const s = st();
  const gidx = (s.gen_groups || []).indexOf(rawG);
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
    sampler: s.sampler || 'lcm', steps: s.steps || 4, shift: s.scheduler || '12/3', cfg,
    project_id: pid, group_id: g.id,
    preview: previewMode,
    preview_force: !!g.preview_force,
    checkpoint_path: s.checkpoint_path || undefined,
  };
  if (g.ref_tokens) params.ref_tokens = String(g.ref_tokens).trim();
  if (g.ref_vlm_drop) params.ref_vlm_drop = String(g.ref_vlm_drop).trim();
  for (const key of ['guide_megapixels', 'sheet_megapixels']) {
    const raw = g[key];
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      params[key] = Number(raw);
    }
  }
  if (g.ref_mask?.path) params.ref_mask = g.ref_mask.path;
  for (const key of ['step_cache', 'step_cache_thresh', 'step_cache_alpha', 'reuse', 'reuse_blocks',
    'reuse_anchor', 'reuse_schedule', 'ref_cache', 'swiglu_quant', 'spark_reblock_reuse', 'spectral']) {
    const raw = g[key];
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') params[key] = raw;
  }
  for (const key of ['spark_warmup', 'spark_min_rows']) {
    const raw = g[key];
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') params[key] = Number(raw);
  }
  for (const key of ['video_codec', 'video_preset']) {
    const raw = g[key];
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') params[key] = String(raw).trim();
  }
  params.audio = advAudioValue(g);
  params.audio_ref_drive = !!g.audio_ref_drive;
  if (g.first_frame?.path) params.first_frame = g.first_frame.path;
  if (g.last_frame?.path) params.last_frame = g.last_frame.path;
  if (Number.isFinite(Number(g.keyframe_until)) && Number(g.keyframe_until) > 0) {
    params.keyframe_until = Number(g.keyframe_until);
  }
  if (!g.seamless && g.extend_video?.path) {
    let ext = g.extend_video.path;
    const ef = parseInt(g.extend_frames, 10);
    if (Number.isFinite(ef) && ef > 0) ext += ':' + ef;
    const ea = parseInt(g.extend_at, 10);
    if (Number.isFinite(ea) && ea >= 0) ext += ':at=' + ea;
    if (g.extend_tail) ext += ':tail';
    if (g.extend_no_audio) ext += ':no-audio';
    if (g.extend_soft) ext += ':soft';
    params.extend = ext;
  }
  if (g.control_enabled && g.control_model && g.control_guide?.path) {
    const cs = Number.isFinite(Number(g.control_strength)) ? Number(g.control_strength) : 1;
    const c0 = Number.isFinite(Number(g.control_start)) ? Number(g.control_start) : 0;
    const c1 = Number.isFinite(Number(g.control_end)) ? Number(g.control_end) : 1;
    params.controlnet = `${g.control_model}:${cs}:${c0}:${c1}`;
    params.control = g.control_guide.path;
  }
  if (g.refmod_name) {
    const rs = Number.isFinite(Number(g.refmod_strength)) ? Number(g.refmod_strength) : 1;
    const rc = Math.max(1, Math.min(10, parseInt(g.refmod_copies, 10) || 1));
    params.refmod = `${g.refmod_name}:${rs}:${rc}`;
  }
  if (g.dub_video?.path) params.dub = g.dub_video.path;
  if (g.edit_canvas?.path) {
    params.canvas = g.edit_canvas.path;
    if (g.edit_mask?.path) {
      let mask = g.edit_mask.path;
      if (g.edit_mask_invert) mask += ':invert';
      const grow = parseInt(g.edit_mask_grow, 10);
      const feather = parseInt(g.edit_mask_feather, 10);
      if (Number.isFinite(grow) && grow > 0) mask += ':grow=' + Math.min(256, grow);
      if (Number.isFinite(feather) && feather > 0) mask += ':feather=' + Math.min(256, feather);
      params.mask = mask;
    }
    const dn = Number(g.edit_denoise);
    params.denoise = Number.isFinite(dn) ? Math.max(0, Math.min(1, dn)) : 1;
    if (g.edit_facefix) params.facefix = '1';
    params.diff_diffusion = g.edit_diff || 'auto';
  }
  if (g.win_enabled && Number(g.win_frames) > 0) {
    params.windowing = {
      frames: Math.max(1, parseInt(g.win_frames, 10) || 90),
      overlap: Math.max(0, parseInt(g.win_overlap, 10) || 0),
      blend: g.win_blend || 'auto',
      rope: g.win_rope || 'local',
    };
  }
  if (g.prefix_noise_aug !== null && g.prefix_noise_aug !== undefined &&
      g.prefix_noise_aug !== '' && Number.isFinite(Number(g.prefix_noise_aug)) && Number(g.prefix_noise_aug) > 0) {
    params.prefix_noise_aug = Number(g.prefix_noise_aug);
  }
  if (g.guidance && String(g.guidance).trim()) params.guidance = String(g.guidance).trim();
  if (g.slg && String(g.slg).trim()) params.slg = String(g.slg).trim();
  if (g.dial && String(g.dial).trim()) params.dial = String(g.dial).trim();
  const rackSpecs = dialRackItems(g).map(dialRackSpec);
  if (rackSpecs.length) params.dials = rackSpecs;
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
  if (g.remake_enabled) {
    const rmkName = String(g.remake_model || '').split(/[\\/]/).pop();
    const isEdit = /(^|[^a-z])edit([^a-z]|$)/i.test(rmkName);
    params.remake = 'on';
    // Not sent to Tela's HTTP API (build_render_payload ignores unknown keys);
    // the Ccc job runner uses these to relaunch the engine with the Remake
    // checkpoint, quantization, and no LoRAs for this group only.
    params.remake_checkpoint = g.remake_model;
    params.remake_quant = /int4/i.test(rmkName) ? 'w4a8' : 'int8';
    params.sampler = 'euler';
    params.cfg = 1;
    params.knots = isEdit
      ? '1.0,0.983607,0.96,0.923077,0.857143,0.705882,0.0'
      : '1.0,0.990476,0.965243,0.923077,0.8,0.631579,0.0';
    params.steps = params.knots.split(',').length - 1;
    params.audio = 'forced';
    delete params.shift; // the viggle-remake preset leaves shift at the engine default
    params.keyframe_until = (g.keyframe_until !== undefined && g.keyframe_until !== null &&
      String(g.keyframe_until).trim() !== '') ? Number(g.keyframe_until) : 0.9;
    params.spark = 'on';
    params.generation_meta = {
      ...(params.generation_meta || {}),
      cfg: 1,
      scheduler: 'euler',
      scheduler_preset: 'viggle-remake',
      custom_knots: false,
      accel_lora: null,
      other_loras: [],
      remake: true,
      remake_model: rmkName,
      remake_quant: params.remake_quant,
    };
  }
  const luMode = String(g.lu_mode || 'off');
  if (luMode !== 'off') {
    const isSame = luMode === 'same_size';
    const base = isSame ? 'none' : String(g.lu_model || '').split(/[\\/]/).pop();
    const parts = [];
    if (luMode === 'split') {
      const m = /^\s*(\d+)\s*\+\s*(\d+)\s*$/.exec(String(g.lu_split || ''));
      if (m) parts.push(`${Number(m[1])}+${Number(m[2])}`);
    } else if (luMode === 'refine' || isSame) {
      const d = Number(g.lu_denoise);
      if (Number.isFinite(d) && d > 0) parts.push(`denoise=${d}`);
      if (g.lu_steps !== undefined && g.lu_steps !== null && String(g.lu_steps).trim() !== '') {
        parts.push(`steps=${parseInt(g.lu_steps, 10)}`);
      }
    }
    if (!isSame) {
      if (g.lu_size !== undefined && g.lu_size !== null && String(g.lu_size).trim() !== '') {
        parts.push(`size=${String(g.lu_size).trim().replace(/\s+/g, '')}`);
      } else if (g.lu_scale !== undefined && g.lu_scale !== null && String(g.lu_scale).trim() !== '') {
        parts.push(`x${String(g.lu_scale).trim()}`);
      }
    }
    if (luMode === 'refine' || luMode === 'split' || isSame) {
      const smp = String(g.lu_sampler || '').trim();
      if (smp) parts.push(`sampler=${smp}`);
      if (g.lu_spark_warmup !== undefined && g.lu_spark_warmup !== null && String(g.lu_spark_warmup).trim() !== '') {
        parts.push(`spark-warmup=${Number(g.lu_spark_warmup)}`);
      }
    }
    params.latent_upscaler = base + (parts.length ? ':' + parts.join(':') : '');
    // Not sent to Tela directly; the Ccc job runner loads this adapter as the
    // only LoRA for the job (official TaoMate: --lora none --lora adapter:1.0).
    if (luMode === 'refine' && g.lu_adapter) params.refvsr_adapter = g.lu_adapter;
    if (luMode === 'refine' && g.lu_canvas?.path) params.canvas = g.lu_canvas.path;
  }
  if (g.anyflow_mode) {
    const af = anyflow2Config(g.anyflow_mode);
    if (!af?.adapter?.path || !af?.base?.path) throw new Error('AnyFlow 2.0 适配器或基座未安装');
    params.anyflow2 = g.anyflow_mode;
    params.anyflow2_adapter = af.adapter.path;
    params.anyflow2_base = af.base.path;
    params.checkpoint_path = af.base.path;
    params.sampler = 'euler';
    params.steps = 4;
    params.cfg = 1;
    params.shift = '12/3';
    params.spark = 'on';
    delete params.knots;
    params.generation_meta = {
      ...(params.generation_meta || {}),
      anyflow2: g.anyflow_mode,
      scheduler: 'anyflow2-auto',
      scheduler_preset: 'anyflow2',
      custom_knots: false,
    };
  }
  if (g.pih3_dwd) {
    const dd = pih3DwdConfig(g.pih3_dwd);
    if (!dd?.adapter?.path || !dd?.base?.path) throw new Error('pi-H3 DWD 适配器或基座未安装');
    const dwdSteps = dd.mode === '2step' ? 2 : 4;
    params.pih3_dwd = dd.mode;
    params.pih3_dwd_adapter = dd.adapter.path;
    params.pih3_dwd_base = dd.base.path;
    params.checkpoint_path = dd.base.path;
    params.sampler = 'piflow';
    params.steps = dwdSteps;
    params.cfg = 1;
    params.shift = '12/3';
    params.spark = 'on';
    params.audio = String(g.audio_mode || 'auto') === 'none' ? 'none' : 'generate';
    delete params.knots;
    params.generation_meta = {
      ...(params.generation_meta || {}),
      pih3_dwd: dd.mode,
      scheduler: 'piflow',
      scheduler_preset: 'pih3-dwd',
      custom_knots: false,
      vae: 'dwd_head',
    };
  }
  if (g.fasth3_omni) {
    const fm = fastH3Config();
    if (!fm?.path) throw new Error('FastH3 Omni checkpoint 未安装');
    params.fasth3_omni = 'on';
    params.fasth3_checkpoint = fm.path;
    params.checkpoint_path = fm.path;
    params.sampler = 'euler';
    params.steps = 8;
    params.cfg = 1;
    params.shift = '12/3';
    params.spark = 'on';
    // The Comfy PDD checkpoint has a 32-bin head bank but no pdd_sigmas;
    // Tela defaults to 6 steps without --steps, while the model card requires 8.
    delete params.knots;
    params.generation_meta = {
      ...(params.generation_meta || {}),
      fasth3_omni: 'on',
      scheduler: 'pdd-auto',
      scheduler_preset: 'fasth3-omni',
      custom_knots: false,
      checkpoint: fm.name,
    };
  }
  if (g.plato_mode) {
    const pc = platoConfig(g.plato_mode);
    if (!pc?.encoder?.path || !pc?.key?.path) throw new Error('Plato Keys 小文本编码器或投影 key 未安装');
    params.plato_mode = pc.id;
    params.plato_encoder = pc.encoder.path;
    params.plato_key = pc.key.path;
    params.generation_meta = {
      ...(params.generation_meta || {}),
      plato_mode: pc.id,
      text_encoder: pc.encoder.name,
      plato_key: pc.key.name,
      text_quant: pc.quant || 'bf16',
    };
  }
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

// ------------------------------------------------------ native Tela --shots
function nativeShotsProjectError() {
  const s = st();
  if (Number(s.cfg) > 1 && !String(s.prompt_neg || '').trim()) {
    return 'CFG > 1 需要先在模型设置里填写负向提示词';
  }
  if (s.custom_knots_enabled) {
    const ck = _parseCustomKnots(s.custom_knots);
    if (!ck.ok) return `自定义采样曲线无效：${ck.error}`;
  }
  return null;
}

function nativeShotsSupportError(g) {
  g = advEffectiveGroup(g);
  if (!g.prompt || !String(g.prompt).trim()) return '未填写提示词';
  if ((Number(g.frames) || 73) < 5) return '帧数需 ≥ 5（原生多镜头是视频输出）';
  if (g.seamless) return '不支持 Ccc 无缝接力（39 帧音视频锁）';
  if ((g.pins || []).some(p => p.path)) return '不支持中间帧锚定（pins）';
  if (g.control_enabled) return '不支持 ControlNet';
  if (g.win_enabled || Number(g.prefix_noise_aug) > 0) return '不支持长视频窗口化 / prefix-noise-aug';
  if (g.edit_canvas?.path || g.edit_mask?.path || g.edit_facefix) return '不支持局部重绘 / FaceFix';
  if (g.guidance || g.slg || g.dial || dialRackHas(g)) return '不支持 Guidance / SLG / Dial';
  if (g.remake_enabled) return '不支持 Viggle Remake';
  if ((g.lu_mode && g.lu_mode !== 'off') || g.lu_adapter || g.lu_canvas?.path) return '不支持 Latent Upscaler / TaoMate';
  if (g.extend_video?.path) return '不支持 Extend 续写';
  if (g.dub_video?.path) return '不支持 Dub 仅配音';
  if (g.audio_custom?.path) return '不支持外部音轨（audio_custom）；可用音频模式或参考音频';
  if (refAdvHas(g)) return '原生多镜头暂不支持参考素材高级控制（ref-tokens / ref-vlm-drop / 像素预算）';
  if (g.anyflow_mode) return '不支持 AnyFlow 2.0（请在本组关闭 AnyFlow 后再使用原生多镜头）';
  if (g.pih3_dwd) return '不支持 pi-H3 1.5 DWD（请在本组关闭 DWD 后再使用原生多镜头）';
  if (g.plato_mode) return '不支持 Plato Keys 小文本编码器（请在本组关闭 Plato 后再使用原生多镜头）';
  if (g.fasth3_omni) return '不支持 FastH3 Omni PDD 模型（请在本组关闭 FastH3 后再使用原生多镜头）';
  const err = groupParamError(g);
  if (err) return err;
  return null;
}

function buildNativeShotsBase(g0) {
  g0 = advEffectiveGroup(g0);
  const s = st();
  const cfgNum = Number(s.cfg);
  const cfg = s.cfg !== null && s.cfg !== undefined && s.cfg !== '' && Number.isFinite(cfgNum) ? cfgNum : 1;
  const base = {
    prompt_neg: s.prompt_neg || '',
    frames: Number(g0.frames) || 73,
    size: g0.size || '480x832',
    seed: s.seed ?? -1,
    sampler: s.sampler || 'lcm',
    steps: s.steps || 4,
    shift: s.scheduler || '12/3',
    cfg,
    project_id: pid,
    preview: 'off',
    checkpoint_path: s.checkpoint_path || undefined,
  };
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
    base.knots = knots;
    base.steps = knots.split(',').length - 1;
    const shiftAwarePreset = useCustomKnots || ['simple', 'karras', 'exponential', 'beta57', 'beta'].includes(s.scheduler_preset);
    if (!shiftAwarePreset) delete base.shift;
  }
  base.generation_meta = {
    native_shots: true,
    shots: (s.gen_groups || []).length,
    scheduler: s.scheduler || '',
    scheduler_preset: useCustomKnots ? 'custom_knots' : (s.scheduler_preset || ''),
    custom_knots: useCustomKnots,
    cfg: s.cfg ?? null,
    accel_lora: s.accel_lora || null,
    other_loras: s.other_loras || [],
  };
  return base;
}

function shotRefSpec(r, kind) {
  let spec = String(r.prep_path || r.path || '').replace(/\\/g, '/');
  if (!spec) return '';
  if (kind !== 'audio') {
    if (r.mp) spec += ':' + r.mp;
    if (r.scope_windows) spec += ':w' + r.scope_windows;
    if (r.prompt_only) spec += ':prompt';
  }
  return spec;
}

function buildNativeShots(groups, chain) {
  groups = (groups || []).map(g => advEffectiveGroup(g));
  const base = buildNativeShotsBase(groups[0]);
  base.generation_meta = { ...(base.generation_meta || {}), shots: groups.length };
  base.shots = groups.map((g) => {
    const shot = { prompt: String(g.prompt || '').trim(), frames: Number(g.frames) || 73 };
    if (Number(g.seed) > 0) shot.seed = Number(g.seed);
    if (Number.isFinite(Number(g.keyframe_until)) && Number(g.keyframe_until) > 0) {
      shot.keyframe_until = Number(g.keyframe_until);
    }
    const specs = [];
    for (const kind of ['image', 'video', 'audio']) {
      for (const r of (g.refs?.[kind] || [])) {
        const spec = shotRefSpec(r, kind);
        if (spec) specs.push(spec);
      }
    }
    if (specs.length) shot.ref = specs;
    if (g.refmod_name) {
      const rs = Number.isFinite(Number(g.refmod_strength)) ? Number(g.refmod_strength) : 1;
      const rc = Math.max(1, Math.min(10, parseInt(g.refmod_copies, 10) || 1));
      shot.refmod = `${g.refmod_name}:${rs}:${rc}`;
    }
    if (g.first_frame?.path) shot.first_frame = String(g.first_frame.path).replace(/\\/g, '/');
    if (g.last_frame?.path) shot.last_frame = String(g.last_frame.path).replace(/\\/g, '/');
    const audio = advAudioValue(g);
    if (audio !== undefined && audio !== null && audio !== '') shot.audio = String(audio).replace(/\\/g, '/');
    if (!chain) shot.chain = false;
    return shot;
  });
  return base;
}

function nativeShotsEligible() {
  const groups = st().gen_groups || [];
  const eligible = [];
  const excluded = [];
  let size = null;
  let changed = false;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    changed = normalizeGroupDimension(g) || changed;
    const why = nativeShotsSupportError(g);
    if (why) { excluded.push({ i, g, why }); continue; }
    const gs = String(g.size || '').trim();
    if (!gs) { excluded.push({ i, g, why: '分辨率未设置' }); continue; }
    if (size === null) size = gs;
    if (gs.toLowerCase() !== size.toLowerCase()) {
      excluded.push({ i, g, why: `分辨率 ${gs} 与首镜 ${size} 不一致` });
      continue;
    }
    eligible.push(g);
  }
  if (changed) saveProject({ settings: st() });
  return { groups, eligible, excluded, size };
}

function openNativeShotsDialog() {
  const projErr = nativeShotsProjectError();
  const { eligible, excluded } = nativeShotsEligible();
  const tooMany = eligible.length > 64;
  let message = projErr || '';
  if (!eligible.length) message = message || '没有可用的镜头：请先填写至少一组提示词并关闭不支持的高级功能。';
  if (tooMany) message = 'Tela --shots 最多 64 个镜头，请减少生成组或拆分项目。';
  const box = el(`<div class="col" style="min-width:min(720px,92vw);max-width:760px;gap:10px">
    <h3>🎬 原生多镜头（Tela --shots）</h3>
    <div class="muted">把下列生成组作为一个 Tela 任务顺序渲染并拼接成一个视频（同一模型配置/引擎，只加载一次权重）。支持：提示词、帧数、Seed、参考图/视频/音频（含 :mp/:prompt/:w）、首帧/尾帧、keyframe-until、RefMod、各组音频模式。要求所有镜头分辨率一致。不支持：Ccc 无缝接力（39 帧音视频锁）、pins、ControlNet、窗口化、局部重绘/FaceFix、Remake、Latent/TaoMate、Guidance/SLG/Dial、Extend、Dub、外部音轨（audio_custom）、prefix-noise-aug。</div>
    ${eligible.length ? `<div class="card col" style="gap:4px;padding:10px"><b>将作为镜头（${eligible.length}）：</b>${eligible.map((g, i) => `<div>${i + 1}. ${escHtml(g.name || '组')} · ${Number(g.frames) || 73} 帧 · ${escHtml(g.size || '')}</div>`).join('')}</div>` : ''}
    ${excluded.length ? `<div class="card col" style="gap:4px;padding:10px;max-height:190px;overflow:auto"><b>将跳过（${excluded.length}）：</b>${excluded.map(x => `<div>${x.i + 1}. ${escHtml(x.g.name || '组')} — ${escHtml(x.why)}</div>`).join('')}</div>` : ''}
    <label class="adv-check"><input type="checkbox" id="ns-chain"> <span>镜头衔接：勾选后第 2 镜起用上一镜末帧续接（不勾选 = 各镜头独立；显式首帧的镜头仍优先用其首帧）</span></label>
    <div class="row"><span class="muted grow" id="ns-msg">${escHtml(message)}</span><button class="btn ok" id="ns-ok" ${(!eligible.length || projErr || tooMany) ? 'disabled' : ''}>提交原生多镜头</button><button class="btn ghost" id="ns-cancel" type="button">取消</button></div>
  </div>`);
  openModal(box);
  box.querySelector('#ns-cancel').onclick = closeModal;
  box.querySelector('#ns-ok').onclick = async () => {
    const msg = box.querySelector('#ns-msg');
    if (eligible.length === 0 || projErr || tooMany) return;
    await flushSave();
    if (_saveState === 'error') { msg.textContent = '当前设置尚未保存，请先重试保存'; return; }
    try {
      const params = buildNativeShots(eligible, !!box.querySelector('#ns-chain').checked);
      const j = await api.createJob({ type: 'render', title: `🎬 原生多镜头 · ${eligible.length} 镜`, params });
      closeModal();
      jobs = await api.jobs().catch(() => jobs);
      refreshGroupPreviews();
      toast(`🎬 已排队原生多镜头：${eligible.length} 镜 → 一个视频（${j.id}）` +
        (excluded.length ? `；跳过 ${excluded.length} 组` : '') + ' — 点顶栏「队列」查看进度', 'ok', 9000);
    } catch (e) {
      msg.textContent = `提交失败：${e.message}`;
    }
  };
}

// ------------------------------------------------------ latent handoff (CLI)
function latentTotalSteps() {
  const s = st();
  if (s.custom_knots_enabled) {
    const ck = _parseCustomKnots(s.custom_knots);
    return ck.ok ? ck.steps : 0;
  }
  const kn = computeKnots(s.scheduler_preset, s.steps || 6, s.scheduler || '12/3');
  return kn ? kn.split(',').length - 1 : (parseInt(s.steps, 10) || 0);
}

function latentSupportError(g, mode) {
  g = advEffectiveGroup(g);
  const base = groupParamError(g);
  if (base) return base;
  if ((Number(g.frames) || 73) < 5) return 'Latent 交接需要视频输出（帧数 ≥ 5）';
  if (g.seamless) return 'Latent 交接暂不支持 Ccc 无缝接力（39 帧音视频锁）';
  if (g.anyflow_mode) return 'Latent 交接暂不支持 AnyFlow 2.0';
  if (g.pih3_dwd) return 'Latent 交接暂不支持 pi-H3 1.5 DWD（DWD 直接输出像素，无 latent 可交接）';
  if (g.plato_mode) return 'Latent 交接暂不支持 Plato Keys 小文本编码器；请关闭 Plato 后再交接';
  if (g.fasth3_omni) return 'Latent 交接暂不支持 FastH3 Omni PDD 模型；请关闭 FastH3 后再交接';
  if (g.remake_enabled) return 'Latent 交接暂不支持 Viggle Remake';
  if (g.dub_video?.path) return 'Latent 交接暂不支持仅配音 Dub';
  if ((g.lu_mode && g.lu_mode !== 'off') || g.lu_adapter || g.lu_canvas?.path) {
    return 'Latent 交接暂不支持潜空间放大 / TaoMate-RefVSR';
  }
  if (mode === 'stop') {
    if (g.control_enabled) return '早停交接暂不支持 ControlNet；可改用完整 latent 导出';
    if (g.edit_canvas?.path || g.edit_mask?.path || g.edit_facefix) return '早停交接暂不支持局部重绘 / FaceFix';
    if (g.extend_video?.path) return '早停交接暂不支持 Extend 续写';
    if (g.win_enabled) return '早停交接暂不支持长视频窗口化';
    if (Number(g.prefix_noise_aug) > 0) return '早停交接暂不支持 prefix-noise-aug';
    const audio = advAudioValue(g);
    if (audio === undefined || audio === null || audio === '') {
      return '早停交接需要把音频模式明确设为 generate 或 none（自动 + 音频参考的未定模式暂不支持）';
    }
    if (!['generate', 'none'].includes(String(audio).toLowerCase())) {
      return '早停交接仅支持音频模式 generate 或 none（不支持 forced / 外部音轨）';
    }
    if (latentTotalSteps() < 2) return '当前采样总步数不足 2，无法早停';
  }
  return null;
}

function requestSnapshotError(g) {
  g = advEffectiveGroup(g);
  if (g.win_enabled) return '保存 Request 快照不支持长视频窗口化（Tela --save-request 限制）';
  if (g.control_enabled) return '保存 Request 快照暂不支持 ControlNet';
  if (g.edit_facefix) return '保存 Request 快照暂不支持 FaceFix';
  return null;
}

async function openLatentDialog() {
  const groups = st().gen_groups || [];
  const box = el(`<div class="col" style="gap:10px;width:min(920px,94vw);max-height:90vh;overflow:auto">
    <div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">🧬 Latent 交接（Tela 原生）</h3>
      <button type="button" class="btn small ghost" id="lt-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">导出完整 latent（<code>decode=off</code>）或早停半程（<code>--stop-after-step k</code>）；之后可用 <code>--resume-step k</code> 续跑后半程或用 <code>tela decode</code> 解码，避免 VAE 往返。导出时可同时保存 <code>--save-request</code> Request 快照，之后可从 Request 精确重采样：只跑采样、跳过文本/参考编码，并复用快照内的 seed/噪声、步数、采样器、CFG 与位移。导出与重采样都使用 Tela CLI，会先释放 serve 的显存与内存权重；完成后点「刷新」。<br>当前首版支持普通 H3 视频组；原生多镜头、无缝接力、Remake、Dub、Latent Upscaler/TaoMate 不在本界面导出。早停交接仅支持单程渲染（不支持 ControlNet、局部重绘/FaceFix、Extend、窗口化、prefix-noise-aug），音频模式须为 generate 或 none。保存 Request 快照不支持窗口化、ControlNet 与 FaceFix。</div>
    <div class="card col" style="gap:8px">
      <b>从生成组导出</b>
      <div class="grid2">
        <div><label for="lt-group">生成组</label><select id="lt-group">${groups.map((g, i) =>
          `<option value="${i}">${i + 1}. ${escHtml(g.name || '组')} · ${escHtml(g.size || '')} · ${Number(g.frames) || 73} 帧</option>`).join('')}</select></div>
        <div><label for="lt-mode">导出模式</label><select id="lt-mode">
          <option value="export">导出完整 latent（decode=off）</option>
          <option value="stop">早停半程（stop-after-step，之后可续跑）</option>
        </select></div>
      </div>
      <div class="grid2" id="lt-stop-row">
        <div><label for="lt-stop-step">早停步数 k（1 ～ 总步数 - 1）</label><input type="number" id="lt-stop-step" min="1" step="1"></div>
        <div><label>预览</label><label class="adv-check"><input type="checkbox" id="lt-preview"> <span>同时用 --stop-preview 生成 MP4 预览</span></label></div>
      </div>
      <div class="row" style="gap:8px;align-items:center">
        <label class="adv-check"><input type="checkbox" id="lt-save-request"> <span>同时保存 Request 快照（<code>--save-request</code>）</span></label>
      </div>
      <div class="muted">Request 快照保存已解析的文本/参考条件、模型 profile 与原始采样信息，可在下方「Request 快照」卡片中跳过编码重新采样。窗口化、ControlNet、FaceFix 不适用；需要新 seed/步数请回生成组重新导出。</div>
      <div class="muted" id="lt-group-hint"></div>
      <div class="row" style="gap:8px;align-items:center"><span class="muted grow" id="lt-msg"></span><button type="button" class="btn ok" id="lt-start">加入队列导出</button></div>
    </div>
    <div class="card col" style="gap:8px">
      <div class="row" style="gap:8px;align-items:center">
        <b class="grow">Request 快照（本项目）</b>
        <button type="button" class="btn small ghost" id="lt-req-refresh">刷新</button>
        <button type="button" class="btn small ghost" id="lt-req-folder">打开文件夹</button>
      </div>
      <div class="muted">Request 快照由「同时保存 Request 快照」生成。Tela 的 <code>--request</code> 复用快照内固化的 seed/噪声、步数、采样器、CFG 与位移，只跑采样并跳过 Qwen3-VL 文本编码与参考编码；在本卡片不能改 seed/步数。重采样结果是完整 latent，会出现在上方列表，可再解码为视频。注意：Tela 0.6.1 的 <code>--request</code> 只写出 video latent，重采样视频无音轨；需要声音请使用原导出/早停 latent。</div>
      <div class="row" style="gap:8px;align-items:center"><span class="muted grow" id="lt-req-msg"></span></div>
      <div id="lt-req-list" class="col" style="gap:6px"><span class="muted">读取中…</span></div>
    </div>
    <div class="card col" style="gap:8px">
      <div class="row" style="gap:8px;align-items:center">
        <b class="grow">已有 latent（本项目）</b>
        <button type="button" class="btn small ghost" id="lt-refresh">刷新</button>
        <button type="button" class="btn small ghost" id="lt-folder">打开文件夹</button>
      </div>
      <div class="muted">完整 latent 可解码；早停半程 latent 需先续跑，完成后才能得到视频。续跑会复用导出时记录的提示词、参考、seed、采样设置与模型 profile。</div>
      <div class="row" style="gap:8px;align-items:center"><span class="muted grow" id="lt-list-msg"></span></div>
      <div id="lt-list" class="col" style="gap:6px"><span class="muted">读取中…</span></div>
    </div>
  </div>`);
  openModal(box);
  const groupSel = box.querySelector('#lt-group');
  const modeSel = box.querySelector('#lt-mode');
  const stopRow = box.querySelector('#lt-stop-row');
  const stepIn = box.querySelector('#lt-stop-step');
  const previewChk = box.querySelector('#lt-preview');
  const saveReqChk = box.querySelector('#lt-save-request');
  const hintEl = box.querySelector('#lt-group-hint');
  const msgEl = box.querySelector('#lt-msg');
  const listMsg = box.querySelector('#lt-list-msg');
  const reqMsgEl = box.querySelector('#lt-req-msg');
  const startBtn = box.querySelector('#lt-start');
  const listEl = box.querySelector('#lt-list');
  const reqListEl = box.querySelector('#lt-req-list');
  const defaultStop = () => {
    const total = latentTotalSteps();
    return total >= 2 ? Math.max(1, Math.min(total - 1, Math.floor(total / 2))) : 1;
  };
  const currentGroup = () => groups[Number(groupSel.value)] || groups[0];
  const refreshGroupUI = () => {
    const g = currentGroup();
    const mode = modeSel.value;
    stopRow.style.display = mode === 'stop' ? '' : 'none';
    const total = latentTotalSteps();
    if (mode === 'stop') {
      const k = parseInt(stepIn.value, 10);
      if (!Number.isFinite(k) || k < 1 || k >= total) stepIn.value = String(defaultStop());
      stepIn.max = String(Math.max(1, total - 1));
      stepIn.disabled = total < 2;
    }
    if (!g) {
      msgEl.textContent = '没有生成组';
      hintEl.textContent = '';
      startBtn.disabled = true;
      return;
    }
    const perr = nativeShotsProjectError();
    const gerr = latentSupportError(g, mode);
    const reqErr = saveReqChk.checked ? requestSnapshotError(g) : '';
    let msg = perr || gerr || reqErr || '';
    if (!msg && mode === 'stop') {
      const k = parseInt(stepIn.value, 10);
      if (!Number.isFinite(k) || k < 1 || k >= total) msg = `早停步数需在 1 ～ ${Math.max(1, total - 1)} 之间（当前共 ${total} 步）`;
    }
    hintEl.textContent = `${g.name || '组'} · ${g.size || '未知分辨率'} · ${Number(g.frames) || 73} 帧 · 本组采样 ${total} 步` +
      (gerr ? ` · 不兼容：${gerr}` : '') +
      (reqErr ? ` · Request 快照不兼容：${reqErr}` : '');
    msgEl.textContent = msg;
    startBtn.disabled = !!msg;
  };
  const loadLatents = async () => {
    listMsg.textContent = '';
    listEl.innerHTML = '<span class="muted">读取中…</span>';
    let data = { items: [] };
    try { data = await api.latents(pid); }
    catch (e) { listEl.innerHTML = `<span class="muted">读取失败：${escHtml(e.message)}</span>`; return; }
    const items = data.items || [];
    if (!items.length) {
      listEl.innerHTML = '<span class="muted">还没有 latent。导出一个完整 latent 或早停半程后，会出现在这里。</span>';
      return;
    }
    listEl.innerHTML = items.map((item) => {
      const kind = String(item.kind || 'unknown');
      const requestVideoOnly = !!item.source_request && item.latent_audio === false;
      const kindLabel = requestVideoOnly ? '完整（Request 重采样，仅视频无音轨）'
        : kind === 'full' ? '完整' : kind === 'stop'
          ? `早停 ${Number(item.stop_after_step) || 0}/${Number(item.total_steps) || 0}` : '外部 latent';
      const preview = item.preview_path
        ? `<a class="btn small ghost" href="${escHtml(mediaUrl(item.preview_path))}" target="_blank" rel="noopener">▶ 早停预览</a>` : '';
      const actions = [];
      if (item.resumable) actions.push(`<button type="button" class="btn small ok" data-lt-act="resume" data-lt-path="${escHtml(item.path)}" data-lt-title="${escHtml(item.title || item.name)}">▶ 续跑后半程</button>`);
      if (item.decodable) actions.push(`<button type="button" class="btn small" data-lt-act="decode" data-lt-path="${escHtml(item.path)}" data-lt-title="${escHtml(item.title || item.name)}">🎬 解码为视频</button>`);
      const meta = [kindLabel, item.size_mb != null ? `${item.size_mb} MB` : '', item.model || '',
        item.group_name ? `组：${item.group_name}` : '', item.seed_used ? `seed ${item.seed_used}` : ''].filter(Boolean).join(' · ');
      return `<div class="card col" style="gap:4px;padding:10px">
        <div><b>${escHtml(item.title || item.name)}</b> <span class="muted">${escHtml(meta)}</span></div>
        <div class="muted" style="word-break:break-all">${escHtml(item.name)}</div>
        <div class="row" style="gap:8px;flex-wrap:wrap">${actions.join('')}${preview}</div>
      </div>`;
    }).join('');
  };
  const loadRequests = async () => {
    reqMsgEl.textContent = '';
    reqListEl.innerHTML = '<span class="muted">读取中…</span>';
    let data = { items: [] };
    try { data = await api.requests(pid); }
    catch (e) { reqListEl.innerHTML = `<span class="muted">读取失败：${escHtml(e.message)}</span>`; return; }
    const items = data.items || [];
    if (!items.length) {
      reqListEl.innerHTML = '<span class="muted">还没有 Request 快照。勾选上方「同时保存 Request 快照」并导出 latent 后，会出现在这里。</span>';
      return;
    }
    reqListEl.innerHTML = items.map((item) => {
      const meta = [
        `${Number(item.total_steps) || 0} 步`,
        item.sampler ? `采样器 ${item.sampler}` : '',
        item.cfg !== null && item.cfg !== undefined && item.cfg !== '' ? `CFG ${item.cfg}` : '',
        item.shift ? `位移 ${item.shift}` : '',
        item.seed_used !== null && item.seed_used !== undefined ? `seed ${item.seed_used}` : '',
        item.size || '',
        item.frames ? `${Number(item.frames) || 0} 帧` : '',
        item.size_mb != null ? `${item.size_mb} MB` : '',
        item.model || '',
        item.group_name ? `组：${item.group_name}` : ''
      ].filter(Boolean).join(' · ');
      const prompt = String(item.prompt || '').trim().replace(/\s+/g, ' ').slice(0, 140);
      const action = item.replayable
        ? `<button type="button" class="btn small ok" data-lt-req-act="sample" data-lt-req-path="${escHtml(item.path)}" data-lt-req-title="${escHtml(item.title || item.name)}">⚡ 精确重采样为视频 latent（无音轨）</button>`
        : '<span class="muted">缺少 replay_args，暂不能重采样</span>';
      return `<div class="card col" style="gap:4px;padding:10px">
        <div><b>${escHtml(item.title || item.name)}</b> <span class="muted">${escHtml(meta)}</span></div>
        <div class="muted" style="word-break:break-all">${escHtml(item.name)}</div>
        ${prompt ? `<div class="muted" style="line-height:1.5">${escHtml(prompt)}${String(item.prompt || '').length > 140 ? '…' : ''}</div>` : ''}
        <div class="row" style="gap:8px;flex-wrap:wrap">${action}</div>
      </div>`;
    }).join('');
  };
  modeSel.onchange = () => {
    if (modeSel.value === 'stop') stepIn.value = String(defaultStop());
    refreshGroupUI();
  };
  groupSel.onchange = refreshGroupUI;
  stepIn.onchange = refreshGroupUI;
  saveReqChk.onchange = refreshGroupUI;
  box.querySelector('#lt-close').onclick = closeModal;
  box.querySelector('#lt-refresh').onclick = async () => { await Promise.all([loadLatents(), loadRequests()]); };
  box.querySelector('#lt-req-refresh').onclick = loadRequests;
  box.querySelector('#lt-folder').onclick = async () => {
    try { await api.openProjectFolder(pid, 'latents'); }
    catch (e) { toast(`打开文件夹失败：${e.message}`, 'err', 5000); }
  };
  box.querySelector('#lt-req-folder').onclick = async () => {
    try { await api.openProjectFolder(pid, 'requests'); }
    catch (e) { toast(`打开文件夹失败：${e.message}`, 'err', 5000); }
  };
  startBtn.onclick = async () => {
    await flushSave();
    if (_saveState === 'error') { msgEl.textContent = '当前设置尚未保存，请先重试保存'; return; }
    const g = currentGroup();
    if (!g) return;
    syncPromptEditor(g);
    const mode = modeSel.value;
    const reqErr = saveReqChk.checked ? requestSnapshotError(g) : '';
    const err = nativeShotsProjectError() || latentSupportError(g, mode) || reqErr;
    if (err) { msgEl.textContent = err; return; }
    const params = buildGroupParams(g);
    params.latent_mode = mode;
    params.group_name = g.name || '';
    if (saveReqChk.checked) params.latent_save_request = true;
    if (mode === 'stop') {
      params.latent_stop_step = parseInt(stepIn.value, 10);
      params.latent_preview = !!previewChk.checked;
    }
    const title = (mode === 'export' ? '🧬 导出完整 latent' : `🧬 早停 latent ${params.latent_stop_step}/${params.steps || latentTotalSteps()}`) + ` · ${g.name || '组'}`;
    startBtn.disabled = true;
    msgEl.textContent = '提交中…';
    try {
      const j = await api.createJob({ type: 'latent', title, params });
      jobs = await api.jobs().catch(() => jobs);
      refreshGroupPreviews();
      msgEl.textContent = `已入队 ${j.id}，完成后点「刷新」；任务使用 Tela CLI，会先释放 serve。${saveReqChk.checked ? '完成后 Request 快照会出现在下方。' : ''}`;
      toast(`🧬 已加入队列：${j.id} — 点顶栏「队列」查看进度`, 'ok', 7000);
      startBtn.disabled = false;   // allow queueing another export with the same settings
    } catch (e) {
      msgEl.textContent = `提交失败：${e.message}`;
      toast(`Latent 提交失败：${e.message}`, 'err', 8000);
      startBtn.disabled = false;
    }
  };
  listEl.onclick = async (ev) => {
    const btn = ev.target.closest('button[data-lt-act]');
    if (!btn || !listEl.contains(btn)) return;
    const act = btn.dataset.ltAct;
    const latentPath = btn.dataset.ltPath || '';
    const title = btn.dataset.ltTitle || 'latent';
    if (!latentPath) return;
    btn.disabled = true;
    listMsg.textContent = act === 'resume' ? '提交续跑…' : '提交解码…';
    try {
      const j = await api.createJob({ type: 'latent',
        title: `🧬 ${act === 'resume' ? '续跑' : '解码'} latent · ${title}`,
        params: { latent_mode: act === 'resume' ? 'resume' : 'decode', latent_path: latentPath, project_id: pid } });
      jobs = await api.jobs().catch(() => jobs);
      refreshGroupPreviews();
      listMsg.textContent = `已入队 ${j.id}，完成后点「刷新」。`;
      toast(`🧬 已加入队列：${j.id} — 点顶栏「队列」查看进度`, 'ok', 7000);
    } catch (e) {
      listMsg.textContent = `提交失败：${e.message}`;
      toast(`Latent 提交失败：${e.message}`, 'err', 8000);
    } finally {
      btn.disabled = false;
    }
  };
  reqListEl.onclick = async (ev) => {
    const btn = ev.target.closest('button[data-lt-req-act]');
    if (!btn || !reqListEl.contains(btn)) return;
    const act = btn.dataset.ltReqAct;
    const requestPath = btn.dataset.ltReqPath || '';
    const title = btn.dataset.ltReqTitle || 'Request';
    if (act !== 'sample' || !requestPath) return;
    btn.disabled = true;
    reqMsgEl.textContent = '提交 Request 重采样…';
    try {
      const j = await api.createJob({ type: 'latent',
        title: `⚡ Request 重采样 · ${title}`,
        params: { latent_mode: 'request', request_path: requestPath, project_id: pid } });
      jobs = await api.jobs().catch(() => jobs);
      refreshGroupPreviews();
      reqMsgEl.textContent = `已入队 ${j.id}，完成后点「刷新」；结果会出现在上方 latent 列表，可再解码。`;
      toast(`⚡ 已加入队列：${j.id} — 点顶栏「队列」查看进度`, 'ok', 7000);
    } catch (e) {
      reqMsgEl.textContent = `提交失败：${e.message}`;
      toast(`Request 重采样提交失败：${e.message}`, 'err', 8000);
    } finally {
      btn.disabled = false;
    }
  };
  refreshGroupUI();
  await Promise.all([loadLatents(), loadRequests()]);
}

// ------------------------------------------------------ H3-Image studio
function h3ImageModelsFrom(modelsData) {
  const out = [];
  const seenPaths = new Set();
  const seenNames = new Set();
  const add = (f, bundled) => {
    const path = String(f?.path || '');
    const name = String(f?.name || path.split(/[\\/]/).pop() || '');
    if (!path || !/\.safetensors$/i.test(name) || !/image/i.test(name)) return;
    if (!/(int8|bf16)/i.test(name)) return;   // H3-Image INT8/BF16 (not GGUF/W4A8 yet)
    const keyPath = path.toLowerCase();
    const keyName = name.toLowerCase();
    if (seenPaths.has(keyPath) || seenNames.has(keyName)) return;
    seenPaths.add(keyPath);
    seenNames.add(keyName);
    out.push({ name, path, bundled: !!bundled });
  };
  // 与 Ideogram 解析一致：设置里关联的 ComfyUI 目录优先，项目 models 只作回退。
  for (const f of (modelsData?.h3_diffusion || [])) add(f, false);
  for (const f of (modelsData?.bundled?.diffusion_models || [])) add(f, true);
  return out;
}

async function openTelaFromDialog() {
  if (!pid) { toast('请先进入一个项目，再使用元数据再创作', 'warn'); return; }
  const state = { source: '', name: '', spec: null, kind: 'video', pollToken: 0 };
  const box = el(`<div class="col" style="gap:10px;width:min(900px,96vw);max-height:92vh;overflow:auto">
    <div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">📜 从 Tela 元数据再创作</h3>
      <button type="button" class="btn small ghost" id="tf-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">
      上传由 <b>Tela CLI</b> 生成且带 <code>tela</code> metadata 的文件：视频 MP4 或图片 PNG/JPG/WebP（默认 <code>--metadata embed</code>），
      也可上传 <code>--metadata sidecar</code> 的 RenderSpec JSON。Ccc 通过 serve 生成的普通视频/图片不带 Tela metadata，不能直接作为本功能输入。
      读取后可 1:1 重跑，或覆盖提示词 / Seed / 尺寸；视频还支持帧数覆盖。视频结果保存到本项目 <code>videos/</code>，图片结果保存到 <code>images/</code>，
      都会重新嵌入 metadata，可继续再创作。
    </div>
    <div class="card col" style="gap:6px">
      <label for="tf-file">Tela 元数据文件（视频 .mp4 / 图片 .png .jpg .webp / 侧车 .json）</label>
      <input type="file" id="tf-file" accept="video/mp4,image/png,image/jpeg,image/webp,application/json,.mp4,.png,.jpg,.jpeg,.webp,.json">
      <div id="tf-file-name" class="muted">尚未上传</div>
    </div>
    <div id="tf-info" class="card col" style="display:none;gap:4px"></div>
    <div id="tf-fields" class="card col" style="display:none;gap:8px">
      <label>提示词（默认使用元数据值，可编辑；清空则保持元数据）</label>
      <textarea id="tf-prompt" style="min-height:120px"></textarea>
      <div class="row" style="gap:12px;flex-wrap:wrap">
        <label>Seed 覆盖（留空保持）<input id="tf-seed" type="number" min="1" step="1" style="width:130px"></label>
        <label>尺寸覆盖（留空保持，如 832x1216）<input id="tf-size" type="text" style="width:160px"></label>
        <label>帧数覆盖（留空保持）<input id="tf-frames" type="number" min="5" step="1" style="width:110px"></label>
      </div>
      <div class="row" style="gap:8px;align-items:center">
        <button type="button" class="btn ok" id="tf-go">开始再创作</button>
        <span id="tf-status" class="muted"></span>
      </div>
    </div>
  </div>`);
  const fileIn = box.querySelector('#tf-file');
  const fileName = box.querySelector('#tf-file-name');
  const info = box.querySelector('#tf-info');
  const fields = box.querySelector('#tf-fields');
  const promptTa = box.querySelector('#tf-prompt');
  const seedIn = box.querySelector('#tf-seed');
  const sizeIn = box.querySelector('#tf-size');
  const framesIn = box.querySelector('#tf-frames');
  const status = box.querySelector('#tf-status');
  const goBtn = box.querySelector('#tf-go');
  const setStatus = (t) => { status.textContent = t || ''; };
  box.querySelector('#tf-close').onclick = () => {
    state.pollToken++;
    closeModal();
  };

  fileIn.onchange = async () => {
    const file = fileIn.files && fileIn.files[0];
    if (!file) return;
    state.pollToken++;
    state.source = '';
    state.spec = null;
    state.kind = 'video';
    framesIn.disabled = false;
    state.name = file.name;
    fileName.textContent = file.name;
    info.style.display = 'none';
    fields.style.display = 'none';
    goBtn.disabled = true;
    try {
      setStatus('上传并读取 Tela 元数据…');
      const up = await api.upload(file, pid, 'clip');
      state.source = up.path;
      const r = await api.telaFromInspect(up.path);
      const spec = r.spec || {};
      state.spec = spec;
      const ext = String(state.name || '').split('.').pop().toLowerCase();
      const isImage = Number(spec.frames) === 1 || ['png', 'jpg', 'jpeg', 'webp'].includes(ext);
      state.kind = isImage ? 'image' : 'video';
      promptTa.value = String(spec.prompt || '');
      seedIn.value = '';
      sizeIn.value = '';
      framesIn.value = '';
      framesIn.disabled = isImage;
      seedIn.placeholder = spec.seed != null ? `保持 ${spec.seed}` : '保持元数据';
      if (spec.width && spec.height) sizeIn.placeholder = `保持 ${spec.width}x${spec.height}`;
      else sizeIn.placeholder = '保持元数据';
      framesIn.placeholder = isImage ? '图片固定 1 帧' : (spec.frames != null ? `保持 ${spec.frames}` : '保持元数据');
      const ck = String(spec.checkpoint || '').split(/[\\/]/).pop();
      info.innerHTML = `<b>已读取 Tela 元数据</b>
        <div>类型：${isImage ? '图片（输出 .png，保存到 images/）' : '视频（输出 .mp4，保存到 videos/）'} · Checkpoint：<code>${escHtml(ck || '未知')}</code> · family=${escHtml(String(spec.family || '?'))} · format=${escHtml(String(spec.format || '?'))}</div>
        <div>原始参数：${escHtml(String(spec.width || '?'))}×${escHtml(String(spec.height || '?'))} · ${escHtml(String(spec.frames || '?'))} 帧 · CFG ${escHtml(String(spec.cfg ?? '?'))} · Seed ${escHtml(String(spec.seed ?? '?'))}</div>
        <div class="muted">元数据输出模式：${escHtml(String(spec.metadata || '?'))}；新输出始终使用 embed。</div>`;
      info.style.display = '';
      fields.style.display = '';
      goBtn.disabled = false;
      setStatus('已读取元数据，可提交 1:1 再创作或填写覆盖项。');
    } catch (e) {
      state.spec = null;
      state.source = '';
      state.kind = 'video';
      framesIn.disabled = false;
      info.style.display = 'none';
      fields.style.display = 'none';
      setStatus(`读取失败：${e.message || e}`);
    }
  };

  goBtn.onclick = async () => {
    const spec = state.spec;
    if (!state.source || !spec) { setStatus('请先上传并读取 Tela 元数据文件'); return; }
    const basePrompt = String(spec.prompt || '').trim();
    const pval = promptTa.value.trim();
    const effectivePrompt = pval || basePrompt;
    if (!effectivePrompt) { setStatus('元数据没有提示词，请填写提示词'); return; }
    const params = {
      project_id: pid,
      tela_from_source: state.source,
      prompt: effectivePrompt,
    };
    if (pval && pval !== basePrompt) params.tela_from_prompt_override = pval;
    const seedRaw = seedIn.value.trim();
    if (seedRaw) {
      const n = Number(seedRaw);
      if (!Number.isInteger(n) || n < 1) { setStatus('Seed 覆盖需要是 ≥1 的整数'); return; }
      params.tela_from_seed = n;
    }
    const sizeRaw = sizeIn.value.trim();
    if (sizeRaw) {
      const mm = /^(\d{2,5})\s*[xX]\s*(\d{2,5})$/.exec(sizeRaw);
      if (!mm) { setStatus('尺寸覆盖格式应为 WxH，例如 832x1216'); return; }
      const w = Number(mm[1]), h = Number(mm[2]);
      if (w < 32 || h < 32 || w % 32 !== 0 || h % 32 !== 0) { setStatus('尺寸覆盖的宽高需要是 32 的正整数倍'); return; }
      params.tela_from_size = `${w}x${h}`;
    }
    const framesRaw = framesIn.value.trim();
    if (state.kind === 'image') {
      if (framesRaw) { setStatus('图片元数据再创作不支持帧数覆盖'); return; }
    } else if (framesRaw) {
      const n = Number(framesRaw);
      if (!Number.isInteger(n) || n < 5) { setStatus('帧数覆盖需要是 ≥5 的整数'); return; }
      params.tela_from_frames = n;
    }
    goBtn.disabled = true;
    setStatus('提交中…');
    try {
      const j = await api.createJob({ type: state.kind === 'image' ? 'image' : 'render', title: `📜 元数据再创作 · ${state.name}`, params });
      state.pollToken++;
      const myToken = state.pollToken;
      jobs = await api.jobs().catch(() => jobs);
      setStatus(`已入队 ${j.id}；CLI 将复用元数据模型参数并释放引擎内存…`);
      toast(`📜 已加入队列：${j.id}`, 'ok', 5000);
      (async () => {
        while (myToken === state.pollToken && document.body.contains(box)) {
          await new Promise(resolve => setTimeout(resolve, 2000));
          if (myToken !== state.pollToken || !document.body.contains(box)) return;
          let job;
          try { job = await api.getJob(j.id); } catch { return; }
          setStatus(`任务 ${j.id} · ${job.status}${job.stage ? ' · ' + job.stage : ''}`);
          if (job.status === 'done') {
            jobs = await api.jobs().catch(() => jobs);
            setStatus(`完成：${job.title || j.id}（已保存到项目 ${state.kind === 'image' ? 'images/' : 'videos/'}）`);
            if (state.kind === 'image') toast('图片已保存到项目图片库，可在「🖼 H3 图片」查看', 'ok', 4500);
            else { try { renderClips(document.getElementById('pj-clips')); } catch { /* next poll */ } }
            goBtn.disabled = false;
            return;
          }
          if (job.status === 'failed' || job.status === 'cancelled') {
            setStatus(`任务${job.status}${job.error ? '：' + String(job.error).slice(0, 300) : ''}`);
            goBtn.disabled = false;
            return;
          }
        }
      })();
    } catch (e) {
      goBtn.disabled = false;
      setStatus(`提交失败：${e.message || e}`);
    }
  };
  openModal(box);
}

async function openImageStudio() {
  if (!pid) {
    toast('请先进入一个项目，再使用 H3 图片', 'warn');
    return;
  }
  let modelsData = null;
  try { modelsData = await api.getModels(); }
  catch (e) { modelsData = models || null; }
  const imageModels = h3ImageModelsFrom(modelsData);
  const sizePresets = [
    ['1024x1024', '1024×1024 · 1:1'],
    ['832x1216', '832×1216 · 2:3'],
    ['1216x832', '1216×832 · 3:2'],
    ['768x1344', '768×1344 · 9:16'],
    ['1344x768', '1344×768 · 16:9'],
    ['1024x1536', '1024×1536 · 2:3'],
    ['1536x1024', '1536×1024 · 3:2'],
    ['1536x1536', '1536×1536 · 1:1'],
    ['2048x2048', '2048×2048 · 1:1'],
    ['custom', '自定义 WxH…'],
  ];
  const box = el(`<div class="col" style="gap:10px;width:min(1120px,96vw);max-height:92vh;overflow:auto">
    <div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">🖼 H3 图片（MiniMax-H3-Image · Tela）</h3>
      <button type="button" class="btn small ghost" id="ims-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">后端会自动把 serve 切到 H3-Image：官方 6 步 euler / CFG 1 / LoRAs none / 2D Image VAE；下一次普通视频任务会自动切回项目模型。参考图可在提示词中用 <code>&lt;Picture 1&gt;</code> 引用（最多 9 张）；生成结果保存到本项目 <code>images/</code>。</div>
    <div style="display:grid;grid-template-columns:minmax(0,1fr) 330px;gap:12px;align-items:start">
      <div class="col" style="gap:10px">
        <div class="card col" style="gap:6px">
          <label for="ims-prompt">提示词</label>
          <textarea id="ims-prompt" style="min-height:150px" placeholder="描述想要的画面：主体、构图、风格、光影…&#10;有参考图时可用 <Picture 1> 引用"></textarea>
          <div class="muted">参考图只是参考条件，不会直接复制原图像素；可点下方参考图标签插入 <code>&lt;Picture n&gt;</code>。</div>
        </div>
        <div class="card col" style="gap:6px">
          <b id="ims-ref-title">参考图（0/9）</b>
          <div id="ims-refs" class="row" style="flex-wrap:wrap;gap:6px"></div>
          <div class="row"><button type="button" class="btn small ghost" id="ims-add-ref">＋ 上传参考图</button><input type="file" id="ims-file" accept="image/*" multiple style="display:none"></div>
          <div class="muted">参考图上传到本项目 refs/；留空则为纯文生图。</div>
        </div>
        <div class="card col" style="gap:8px">
          <div class="row" style="gap:8px;align-items:center">
            <b class="grow">项目图片</b>
            <button type="button" class="btn small ghost" id="ims-refresh">刷新</button>
            <button type="button" class="btn small ghost" id="ims-folder">打开文件夹</button>
          </div>
          <div id="ims-gallery" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px"><span class="muted">读取中…</span></div>
        </div>
      </div>
      <div class="card col" style="gap:8px">
        <label for="ims-model">图片主模型</label>
        <select id="ims-model"></select>
        <label for="ims-size">分辨率</label>
        <select id="ims-size">${sizePresets.map(([v, l]) => `<option value="${v}">${escHtml(l)}</option>`).join('')}</select>
        <div id="ims-custom-wrap" style="display:none"><label for="ims-custom">自定义 WxH（宽高为 32 的倍数）</label><input type="text" id="ims-custom" value="1024x1024" placeholder="1024x1024"></div>
        <label for="ims-seed">Seed（-1 随机）</label>
        <input type="number" id="ims-seed" value="-1">
        <div class="muted" style="line-height:1.5">H3-Image 官方采样固定为 euler / 6 步 / CFG 1 / LoRAs none。高分辨率（尤其 16MP）在 16GB 显存上可能很慢或失败。</div>
        <button type="button" class="btn ok" id="ims-go">🖼 生成图片</button>
        <div class="muted" id="ims-status"></div>
      </div>
    </div>
  </div>`);
  openModal(box);
  const promptTa = box.querySelector('#ims-prompt');
  const modelSel = box.querySelector('#ims-model');
  const sizeSel = box.querySelector('#ims-size');
  const customWrap = box.querySelector('#ims-custom-wrap');
  const customIn = box.querySelector('#ims-custom');
  const seedIn = box.querySelector('#ims-seed');
  const refsWrap = box.querySelector('#ims-refs');
  const refTitle = box.querySelector('#ims-ref-title');
  const fileInput = box.querySelector('#ims-file');
  const gallery = box.querySelector('#ims-gallery');
  const status = box.querySelector('#ims-status');
  const goBtn = box.querySelector('#ims-go');
  const state = { refs: [], items: [], pollToken: 0 };
  modelSel.innerHTML = imageModels.length
    ? imageModels.map(f => `<option value="${escHtml(f.path)}">${f.bundled ? '📦 ' : ''}${escHtml(f.name)}</option>`).join('')
    : '<option value="">未找到 H3-Image 模型</option>';
  if (!imageModels.length) {
    goBtn.disabled = true;
    status.textContent = '未找到 H3-Image 模型（需要 minimax_h3_image_*.safetensors）';
  }
  const renderRefs = () => {
    refTitle.textContent = `参考图（${state.refs.length}/9）`;
    refsWrap.innerHTML = state.refs.length ? state.refs.map((r, i) => `<div class="ref-chip" data-ims-rm="${i}" title="${escHtml(r.path || '')}">
      <img src="${escHtml(r.url || mediaUrl(r.path))}" alt="">
      <span class="muted" data-ims-insert="${i}" style="cursor:pointer" title="点击插入提示词">&lt;Picture ${i + 1}&gt;</span>
      <span class="rm">✕</span>
    </div>`).join('') : '<span class="muted">还没有参考图（纯文生图）</span>';
  };
  const insertRefTag = (i) => {
    const tag = `<Picture ${i + 1}>`;
    const s = promptTa.selectionStart ?? promptTa.value.length;
    const e = promptTa.selectionEnd ?? s;
    promptTa.value = promptTa.value.slice(0, s) + tag + promptTa.value.slice(e);
    promptTa.focus();
    promptTa.selectionStart = promptTa.selectionEnd = s + tag.length;
  };
  const loadImages = async () => {
    gallery.innerHTML = '<span class="muted">读取中…</span>';
    let data = { items: [] };
    try { data = await api.images(pid); }
    catch (e) { gallery.innerHTML = `<span class="muted">读取失败：${escHtml(e.message)}</span>`; return; }
    state.items = data.items || [];
    if (!state.items.length) {
      gallery.innerHTML = '<span class="muted">还没有图片。生成一张后会自动出现在这里。</span>';
      return;
    }
    gallery.innerHTML = state.items.map((item, i) => `<div class="card col" style="padding:6px;gap:4px">
      <a href="${escHtml(item.url)}" target="_blank" rel="noopener" title="打开原图"><img src="${escHtml(item.url)}" alt="" loading="lazy" style="width:100%;height:108px;object-fit:cover;border-radius:6px;background:#0d141f"></a>
      <div class="muted" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${escHtml(item.title || item.name)}">${escHtml(item.title || item.name)}</div>
      <div class="row" style="gap:4px;flex-wrap:wrap">
        <button type="button" class="btn small ghost" data-ims-use="${i}">设为参考</button>
        <a class="btn small ghost" href="${escHtml(item.url)}" target="_blank" rel="noopener">查看原图</a>
      </div>
    </div>`).join('');
  };
  refsWrap.onclick = (ev) => {
    const ins = ev.target.closest('[data-ims-insert]');
    if (ins) { insertRefTag(Number(ins.dataset.imsInsert)); return; }
    const chip = ev.target.closest('[data-ims-rm]');
    if (!chip) return;
    state.refs.splice(Number(chip.dataset.imsRm), 1);
    renderRefs();
  };
  box.querySelector('#ims-add-ref').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const files = Array.from(fileInput.files || []);
    for (const f of files) {
      if (state.refs.length >= 9) { toast('参考图最多 9 张', 'warn'); break; }
      status.textContent = `上传 ${f.name}…`;
      try {
        const up = await api.upload(f, pid, 'ref');
        state.refs.push({ path: up.path, url: up.url || mediaUrl(up.path), name: f.name });
        renderRefs();
      } catch (e) {
        toast(`上传失败：${e.message}`, 'err', 6000);
        break;
      }
    }
    fileInput.value = '';
    status.textContent = '';
  };
  sizeSel.onchange = () => { customWrap.style.display = sizeSel.value === 'custom' ? '' : 'none'; };
  box.querySelector('#ims-close').onclick = closeModal;
  box.querySelector('#ims-refresh').onclick = loadImages;
  box.querySelector('#ims-folder').onclick = async () => {
    try { await api.openProjectFolder(pid, 'images'); }
    catch (e) { toast(`打开文件夹失败：${e.message}`, 'err', 5000); }
  };
  gallery.onclick = (ev) => {
    const btn = ev.target.closest('button[data-ims-use]');
    if (!btn || !gallery.contains(btn)) return;
    const item = state.items[Number(btn.dataset.imsUse)];
    if (!item) return;
    if (state.refs.length >= 9) { toast('参考图最多 9 张', 'warn'); return; }
    if (state.refs.some(r => r.path === item.path)) { toast('这张图片已经在参考图里了', 'warn'); return; }
    state.refs.push({ path: item.path, url: item.url, name: item.name });
    renderRefs();
    toast('已设为参考图，可在左侧继续编辑或直接生成', 'ok', 2800);
  };
  goBtn.onclick = async () => {
    const prompt = promptTa.value.trim();
    if (!prompt) { status.textContent = '请先写提示词'; toast('请先写提示词', 'warn'); return; }
    const modelPath = modelSel.value;
    if (!modelPath) { status.textContent = '没有可用的 H3-Image 模型'; return; }
    const size = sizeSel.value === 'custom' ? customIn.value.trim() : sizeSel.value;
    const mm = /^(\d+)\s*[xX]\s*(\d+)$/.exec(size);
    if (!mm) { status.textContent = '分辨率格式应为 WxH，例如 1024x1024'; return; }
    const w = Number(mm[1]), h = Number(mm[2]);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 32 || h < 32 || w % 32 !== 0 || h % 32 !== 0) {
      status.textContent = '分辨率宽高需要是 32 的正整数倍';
      return;
    }
    const seed = parseInt(seedIn.value, 10);
    const params = {
      prompt, size: `${w}x${h}`, seed: Number.isFinite(seed) ? seed : -1,
      checkpoint_path: modelPath, project_id: pid,
    };
    if (state.refs.length) params.refs = state.refs.map(r => ({ path: r.path }));
    goBtn.disabled = true;
    status.textContent = '提交中…';
    try {
      const j = await api.createJob({ type: 'image', title: `🖼 H3 图片 · ${prompt.slice(0, 24)}`, params });
      jobs = await api.jobs().catch(() => jobs);
      status.textContent = `已入队 ${j.id}；正在切换到 H3-Image 并生成…`;
      toast(`🖼 已加入队列：${j.id} — 点顶栏「队列」查看进度`, 'ok', 6000);
      const myToken = ++state.pollToken;
      const jid = j.id;
      (async () => {
        while (myToken === state.pollToken && document.body.contains(box)) {
          await new Promise(resolve => setTimeout(resolve, 1800));
          if (myToken !== state.pollToken || !document.body.contains(box)) return;
          let job;
          try { job = await api.getJob(jid); } catch { return; }
          status.textContent = `任务 ${jid} · ${job.status}${job.stage ? ' · ' + job.stage : ''}`;
          if (job.status === 'done') {
            status.textContent = `完成：${job.title || jid}`;
            await loadImages();
            return;
          }
          if (job.status === 'failed' || job.status === 'cancelled') {
            status.textContent = `任务${job.status}${job.error ? '：' + String(job.error).slice(0, 300) : ''}`;
            return;
          }
        }
      })();
    } catch (e) {
      status.textContent = `提交失败：${e.message}`;
      toast(`图片提交失败：${e.message}`, 'err', 7000);
    } finally {
      goBtn.disabled = !imageModels.length;
    }
  };
  renderRefs();
  await loadImages();
}

async function openIdeogramStudio() {
  if (!pid) {
    toast('请先进入一个项目，再使用 Ideogram 4.6', 'warn');
    return;
  }
  let modelsData = null;
  try { modelsData = await api.getModels(); }
  catch (e) { modelsData = models || null; }
  const ideo = modelsData?.ideogram || {
    ready: false, checkpoint: null, text_encoder: null, vae: null,
    sources: [], missing: ['无法读取模型扫描结果'],
  };
  const compDefs = [
    ['checkpoint', 'DiT 主模型', 'diffusion_models/ideogram_4.6_int8_convrot.safetensors'],
    ['text_encoder', '文本编码器', 'text_encoders/qwen3vl_8b_int8_convrot.safetensors'],
    ['vae', 'VAE', 'vae/flux2-vae.safetensors'],
  ];
  const sizePresets = [
    ['1024x1024', '1024×1024 · 1:1'],
    ['1024x1280', '1024×1280 · 4:5'],
    ['1280x1024', '1280×1024 · 5:4'],
    ['832x1216', '832×1216 · 2:3'],
    ['1216x832', '1216×832 · 3:2'],
    ['1024x1536', '1024×1536 · 2:3'],
    ['1536x1024', '1536×1024 · 3:2'],
    ['2048x2048', '2048×2048 · 1:1'],
    ['auto', '跟随参考图自动尺寸（编辑推荐；无参考图时为 1024×1024）'],
    ['custom', '自定义 WxH…'],
  ];
  const rows = compDefs.map(([key, label, hint]) => {
    const c = ideo?.[key];
    return `<div class="card col" data-ids-comp="${key}" data-ids-ready="${c ? 'true' : 'false'}"
      style="padding:8px;gap:3px;border:1px solid ${c ? 'rgba(74,222,128,.35)' : 'rgba(248,113,113,.5)'}">
      <div class="row" style="align-items:center;gap:6px">
        <b class="grow">${label}</b>
        <span class="muted" style="color:${c ? '#86efac' : '#fca5a5'}">${c ? '✓ 已找到' : '✕ 缺失'}</span>
      </div>
      ${c
        ? `<div style="font-size:12px;word-break:break-all">${escHtml(c.name)}</div>
           <div class="muted" style="font-size:11px;line-height:1.45">来源：${escHtml(c.source_label || c.source || '')}<br>${escHtml(c.path || '')}</div>`
        : `<div class="muted" style="font-size:11px;line-height:1.45">需要：<br>${escHtml(hint)}</div>`}
    </div>`;
  }).join('');
  const sources = (ideo.sources || []).map(s => `${s.label}（${s.path}）`);
  const orderText = sources.length ? sources.join(' → ') : '未找到可用的模型目录';
  const missingText = (ideo.missing || []).join('；') || '未知组件';

  const box = el(`<div class="col" style="gap:10px;width:min(1160px,97vw);max-height:93vh;overflow:auto">
    <div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">🎨 Ideogram 4.6（Tela · 文生图 / 多参考图编辑）</h3>
      <button type="button" class="btn small ghost" id="ids-rescan">重新扫描</button>
      <button type="button" class="btn small ghost" id="ids-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">固定使用 INT8 DiT + Qwen3-VL-8B 文本编码器 + Flux.2 VAE，12 步 euler、CFG-free。Ccc 按「设置里关联的 ComfyUI 模型目录 → 项目 models」查找，缺失时不会提交任务。生成结果保存到本项目 <code>images/</code>。</div>
    <div class="card col" style="gap:7px">
      <div class="row" style="align-items:center;gap:8px">
        <b class="grow">模型状态</b>
        <span class="muted">查找顺序：ComfyUI 优先 → 项目 models 回退</span>
      </div>
      <div id="ids-source-order" class="muted" style="line-height:1.5;word-break:break-all">实际查找：${escHtml(orderText)}</div>
      <div id="ids-components" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">${rows}</div>
      <div id="ids-model-note" style="line-height:1.55;font-size:12px"></div>
    </div>
    <div style="display:grid;grid-template-columns:minmax(0,1fr) 330px;gap:12px;align-items:start">
      <div class="col" style="gap:10px">
        <div class="card col" style="gap:6px">
          <label for="ids-prompt">提示词</label>
          <textarea id="ids-prompt" style="min-height:150px" placeholder="描述想要的画面或编辑要求：主体、构图、风格、光影…&#10;多参考图时可用 the first image / the second image 指代对应参考图"></textarea>
          <div class="muted">Ideogram 是 CFG-free 模型，不需要负面提示词；参考图按上传顺序编号，第一张通常作为主体/构图参考。</div>
        </div>
        <div class="card col" style="gap:6px">
          <b id="ids-ref-title">参考图（0/3）</b>
          <div id="ids-refs" class="row" style="flex-wrap:wrap;gap:6px"></div>
          <div class="row"><button type="button" class="btn small ghost" id="ids-add-ref">＋ 上传参考图</button><input type="file" id="ids-file" accept="image/*" multiple style="display:none"></div>
          <div class="muted">建议 1–3 张；第一张是编辑主体，第二/三张可作服装、道具或场景参考。留空则为纯文生图。</div>
        </div>
        <div class="card col" style="gap:8px">
          <div class="row" style="gap:8px;align-items:center">
            <b class="grow">项目图片</b>
            <button type="button" class="btn small ghost" id="ids-refresh">刷新</button>
            <button type="button" class="btn small ghost" id="ids-folder">打开文件夹</button>
          </div>
          <div id="ids-gallery" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px"><span class="muted">读取中…</span></div>
        </div>
      </div>
      <div class="card col" style="gap:8px">
        <label for="ids-size">分辨率</label>
        <select id="ids-size">${sizePresets.map(([v, l]) => `<option value="${v}">${escHtml(l)}</option>`).join('')}</select>
        <div id="ids-custom-wrap" style="display:none"><label for="ids-custom">自定义 WxH（宽高为 32 的倍数，256–4096）</label><input type="text" id="ids-custom" value="1024x1024" placeholder="1024x1024"></div>
        <label for="ids-seed">Seed（-1 随机）</label>
        <input type="number" id="ids-seed" value="-1">
        <label class="row" style="gap:7px;align-items:flex-start;font-weight:normal">
          <input type="checkbox" id="ids-snapback" checked style="margin-top:3px">
          <span>锁定参考图背景（<code>--snapback on</code>）<br><span class="muted" style="font-size:11px">局部修改推荐开启；整图换背景、昼夜重打光或风格重绘可关闭。</span></span>
        </label>
        <div class="muted" style="line-height:1.5">选择「跟随参考图自动尺寸」时，输出会匹配第一张参考图，这是 snapback 像素级保留背景的前提。显式尺寸请使用 32 的倍数。</div>
        <button type="button" class="btn ok" id="ids-go">🎨 生成 Ideogram 图片</button>
        <div class="muted" id="ids-status"></div>
      </div>
    </div>
  </div>`);
  openModal(box);
  const promptTa = box.querySelector('#ids-prompt');
  const sizeSel = box.querySelector('#ids-size');
  const customWrap = box.querySelector('#ids-custom-wrap');
  const customIn = box.querySelector('#ids-custom');
  const seedIn = box.querySelector('#ids-seed');
  const snapIn = box.querySelector('#ids-snapback');
  const refsWrap = box.querySelector('#ids-refs');
  const refTitle = box.querySelector('#ids-ref-title');
  const fileInput = box.querySelector('#ids-file');
  const gallery = box.querySelector('#ids-gallery');
  const status = box.querySelector('#ids-status');
  const goBtn = box.querySelector('#ids-go');
  const modelNote = box.querySelector('#ids-model-note');
  const state = { refs: [], items: [], pollToken: 0, sizeTouched: false };
  const ready = !!ideo.ready;
  if (ready) {
    modelNote.style.color = '#86efac';
    modelNote.textContent = '✓ DiT、文本编码器、VAE 均已找到，可以生成。';
  } else {
    modelNote.style.color = '#fca5a5';
    modelNote.innerHTML = `<b>暂不可生成，缺少：</b>${escHtml(missingText)}<br>`
      + '请将缺失文件放入上面任一模型目录的对应子目录（diffusion_models / text_encoders / vae），然后点「重新扫描」。';
    goBtn.disabled = true;
    status.textContent = '模型不完整，补全后重新扫描即可。';
  }
  const renderRefs = () => {
    refTitle.textContent = `参考图（${state.refs.length}/3）`;
    refsWrap.innerHTML = state.refs.length ? state.refs.map((r, i) => `<div class="ref-chip" data-ids-rm="${i}" title="${escHtml(r.path || '')}">
      <img src="${escHtml(r.url || mediaUrl(r.path))}" alt="">
      <span class="muted">参考 ${i + 1}</span>
      <span class="rm">✕</span>
    </div>`).join('') : '<span class="muted">还没有参考图（纯文生图）</span>';
  };
  const loadImages = async () => {
    gallery.innerHTML = '<span class="muted">读取中…</span>';
    let data = { items: [] };
    try { data = await api.images(pid); }
    catch (e) { gallery.innerHTML = `<span class="muted">读取失败：${escHtml(e.message)}</span>`; return; }
    state.items = data.items || [];
    if (!state.items.length) {
      gallery.innerHTML = '<span class="muted">还没有图片。生成一张后会自动出现在这里。</span>';
      return;
    }
    gallery.innerHTML = state.items.map((item, i) => `<div class="card col" style="padding:6px;gap:4px">
      <a href="${escHtml(item.url)}" target="_blank" rel="noopener" title="打开原图"><img src="${escHtml(item.url)}" alt="" loading="lazy" style="width:100%;height:108px;object-fit:cover;border-radius:6px;background:#0d141f"></a>
      <div class="muted" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${escHtml(item.title || item.name)}">${escHtml(item.title || item.name)}</div>
      <div class="row" style="gap:4px;flex-wrap:wrap">
        <button type="button" class="btn small ghost" data-ids-use="${i}">设为参考</button>
        <a class="btn small ghost" href="${escHtml(item.url)}" target="_blank" rel="noopener">查看原图</a>
      </div>
    </div>`).join('');
  };
  refsWrap.onclick = (ev) => {
    const chip = ev.target.closest('[data-ids-rm]');
    if (!chip) return;
    state.refs.splice(Number(chip.dataset.idsRm), 1);
    renderRefs();
  };
  box.querySelector('#ids-add-ref').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const files = Array.from(fileInput.files || []);
    for (const f of files) {
      if (state.refs.length >= 3) { toast('参考图最多 3 张', 'warn'); break; }
      status.textContent = `上传 ${f.name}…`;
      try {
        const up = await api.upload(f, pid, 'ref');
        state.refs.push({ path: up.path, url: up.url || mediaUrl(up.path), name: f.name });
        renderRefs();
        if (!state.sizeTouched) sizeSel.value = 'auto';
        customWrap.style.display = 'none';
      } catch (e) {
        toast(`上传失败：${e.message}`, 'err', 6000);
        break;
      }
    }
    fileInput.value = '';
    status.textContent = '';
  };
  sizeSel.onchange = () => {
    state.sizeTouched = true;
    customWrap.style.display = sizeSel.value === 'custom' ? '' : 'none';
  };
  box.querySelector('#ids-close').onclick = closeModal;
  box.querySelector('#ids-rescan').onclick = async () => {
    closeModal();
    await openIdeogramStudio();
  };
  box.querySelector('#ids-refresh').onclick = loadImages;
  box.querySelector('#ids-folder').onclick = async () => {
    try { await api.openProjectFolder(pid, 'images'); }
    catch (e) { toast(`打开文件夹失败：${e.message}`, 'err', 5000); }
  };
  gallery.onclick = (ev) => {
    const btn = ev.target.closest('button[data-ids-use]');
    if (!btn || !gallery.contains(btn)) return;
    const item = state.items[Number(btn.dataset.idsUse)];
    if (!item) return;
    if (state.refs.length >= 3) { toast('参考图最多 3 张', 'warn'); return; }
    if (state.refs.some(r => r.path === item.path)) { toast('这张图片已经在参考图里了', 'warn'); return; }
    state.refs.push({ path: item.path, url: item.url, name: item.name });
    renderRefs();
    if (!state.sizeTouched) sizeSel.value = 'auto';
    customWrap.style.display = 'none';
    toast('已设为参考图，可在左侧继续编辑或直接生成', 'ok', 2800);
  };
  goBtn.onclick = async () => {
    if (!ready) { status.textContent = `缺少模型：${missingText}`; return; }
    const prompt = promptTa.value.trim();
    if (!prompt) { status.textContent = '请先写提示词'; toast('请先写提示词', 'warn'); return; }
    let size = sizeSel.value === 'custom' ? customIn.value.trim() : sizeSel.value;
    if (size !== 'auto') {
      const mm = /^(\d+)\s*[xX]\s*(\d+)$/.exec(size);
      if (!mm) { status.textContent = '分辨率格式应为 WxH，例如 1024x1024'; return; }
      const w = Number(mm[1]), h = Number(mm[2]);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w < 256 || h < 256
          || w > 4096 || h > 4096 || w % 32 !== 0 || h % 32 !== 0) {
        status.textContent = 'Ideogram 分辨率宽高需为 256–4096，且是 32 的正整数倍';
        return;
      }
      size = `${w}x${h}`;
    }
    const seed = parseInt(seedIn.value, 10);
    const params = {
      prompt, size, seed: Number.isFinite(seed) ? seed : -1,
      image_family: 'ideogram', project_id: pid,
      snapback: snapIn.checked ? 'on' : 'off',
    };
    if (state.refs.length) params.refs = state.refs.map(r => ({ path: r.path }));
    goBtn.disabled = true;
    status.textContent = '提交中…';
    try {
      const j = await api.createJob({
        type: 'image', title: `🎨 Ideogram 4.6 · ${prompt.slice(0, 24)}`, params,
      });
      jobs = await api.jobs().catch(() => jobs);
      status.textContent = `已入队 ${j.id}；正在切换到 Ideogram 4.6 并生成…`;
      toast(`🎨 已加入队列：${j.id} — 点顶栏「队列」查看进度`, 'ok', 6000);
      const myToken = ++state.pollToken;
      const jid = j.id;
      (async () => {
        while (myToken === state.pollToken && document.body.contains(box)) {
          await new Promise(resolve => setTimeout(resolve, 1800));
          if (myToken !== state.pollToken || !document.body.contains(box)) return;
          let job;
          try { job = await api.getJob(jid); } catch { return; }
          status.textContent = `任务 ${jid} · ${job.status}${job.stage ? ' · ' + job.stage : ''}`;
          if (job.status === 'done') {
            status.textContent = `完成：${job.title || jid}`;
            await loadImages();
            return;
          }
          if (job.status === 'failed' || job.status === 'cancelled') {
            status.textContent = `任务${job.status}${job.error ? '：' + String(job.error).slice(0, 600) : ''}`;
            return;
          }
        }
      })();
    } catch (e) {
      status.textContent = `提交失败：${e.message}`;
      toast(`Ideogram 提交失败：${e.message}`, 'err', 7000);
    } finally {
      goBtn.disabled = !ready;
    }
  };
  renderRefs();
  await loadImages();
}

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
      <div class="grid2" style="margin-top:8px">
        <label class="rv-audio-opt" for="rs-prompt-only" title="Tela 的 :prompt：把视频只送给 Qwen3-VL 文本编码器，不进入 VAE/DiT 视觉参考；Remake 不支持 :prompt。">
          <input id="rs-prompt-only" type="checkbox" ${r.prompt_only ? 'checked' : ''}>
          <span>仅用于提示词编码（:prompt）</span></label>
        <div><label for="rs-scope">作用窗口 :w（如 0-2 或 0,2；留空=全部窗口）</label><input id="rs-scope" type="text" value="${escHtml(r.scope_windows || '')}" placeholder="0-2"></div>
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
    const promptOnlyOpt = modal.querySelector('#rs-prompt-only');
    const scopeIn = modal.querySelector('#rs-scope');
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
        r.prompt_only = !!promptOnlyOpt.checked;
        r.scope_windows = scopeIn.value.trim() || null;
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
  if (kind === 'image') {
    const po = el(`<label class="adv-check" style="margin-top:2px"><input type="checkbox" id="rs-prompt-only" ${r.prompt_only ? 'checked' : ''}> <span>仅用于提示词编码（:prompt，不进入 VAE/DiT 视觉参考）</span></label>`);
    po.title = 'Tela 的 :prompt：把这张图只送给 Qwen3-VL 文本编码器，不占用视觉参考/VAE；Remake 不支持 :prompt。';
    col.appendChild(po);
    col.appendChild(el(`<div><label>作用窗口 :w（如 0-2 或 0,2；留空=全部窗口）</label><input id="rs-scope" type="text" value="${escHtml(r.scope_windows || '')}" placeholder="0-2"></div>`));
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
    if (kind === 'image') {
      r.prompt_only = !!box.querySelector('#rs-prompt-only')?.checked;
      r.scope_windows = box.querySelector('#rs-scope')?.value.trim() || null;
    }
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
    saveProject({ settings: st() });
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

function _latentUpscalerInfo(p) {
  const spec = String(p?.latent_upscaler || '').trim();
  if (!spec || /^off(?::|$)/i.test(spec)) return null;
  const nearest32 = (v) => {
    const q = v / 32;
    const lo = Math.floor(q);
    const frac = q - lo;
    const n = frac < 0.5 ? lo : (frac > 0.5 ? lo + 1 : (lo % 2 === 0 ? lo : lo + 1));
    return Math.max(32, n * 32);
  };
  const sizeM = /^(\d+)x(\d+)$/i.exec(String(p?.size || '').trim());
  const baseName = spec.split(':')[0].trim().toLowerCase();
  const same = baseName === 'none' || baseName === 'same_size';
  const targetM = /(?:^|:)size=(\d+)x(\d+)(?=:|$)/i.exec(spec);
  const scaleM = /(?:^|:)x(\d+(?:\.\d+)?)(?=:|$)/i.exec(spec);
  const splitM = /(?:^|:)(\d+)\s*\+\s*(\d+)(?=:|$)/.exec(spec);
  let mode = 'upscale_only';
  if (same) mode = 'same_size';
  else if (splitM) mode = 'split';
  else if (/(?:^|:)(?:denoise|steps)=/.test(spec)) mode = 'refine';
  const modeLabel = ({ refine: '放大+精修', split: '两阶段拆分', upscale_only: '只放大', same_size: '同尺寸精修' })[mode] || mode;
  let out = null;
  let note = '';
  if (same) {
    if (sizeM) out = [Number(sizeM[1]), Number(sizeM[2])];
    note = '同尺寸精修';
  } else if (targetM) {
    out = [Number(targetM[1]), Number(targetM[2])];
    note = '目标尺寸';
  } else if (scaleM) {
    const factor = Number(scaleM[1]);
    if (sizeM && Number.isFinite(factor) && factor > 0) {
      out = [nearest32(Number(sizeM[1]) * factor), nearest32(Number(sizeM[2]) * factor)];
    }
    note = `×${Number.isInteger(factor) ? factor : factor.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}`;
  } else {
    if (sizeM) out = [nearest32(Number(sizeM[1]) * 2), nearest32(Number(sizeM[2]) * 2)];
    note = '默认 2×';
  }
  const baseLabel = sizeM ? `${Number(sizeM[1])}×${Number(sizeM[2])}` : '';
  return {
    spec, mode, modeLabel, out, baseLabel,
    outputLabel: out ? `${out[0]}×${out[1]}（${note}）` : note,
  };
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
  const latent = _latentUpscalerInfo(p);
  const resolutionRows = latent
    ? row('基础分辨率', latent.baseLabel || '未记录') +
      row('二采后输出', latent.outputLabel)
    : row('分辨率', size ? size.replace(/x/i, '×') : '未记录');
  return `<div class="tip-title">已提交生成参数</div><div class="job-tip-grid">
    ${resolutionRows}
    ${row('时长', duration)}
    ${row('画面比例', ratio)}
    ${row('模型', model)}
    ${row('LoRA', _jobLoraSummary(j))}
    ${row('采样器', sampler)}
    ${row('调度器', scheduler)}
    ${row('步数', String(steps))}
    ${isCustom && p.knots ? `<div class="job-tip-row job-tip-sig"><span class="job-tip-k">自定义 sigmas</span><code class="job-tip-v">${escHtml(p.knots)}</code></div>` : ''}
  </div>`;
}

function _jobLoraSummary(j) {
  const p = j?.params || {}, gm = p.generation_meta || {};
  const parts = [];
  const add = (path, strength, mode, label) => {
    if (!path) return;
    let s = `${_fileNameOf(path)} × ${strength ?? 1}`;
    if (mode) s += `（${mode}）`;
    if (label) s += ` · ${label}`;
    parts.push(s);
  };
  const specialOnly = !!(
    p.anyflow2 || p.pih3_dwd || p.fasth3_omni || p.refvsr_adapter || p.remake
  );
  if (!specialOnly) {
    add(gm.accel_lora?.path, gm.accel_lora?.strength ?? 1,
      gm.accel_lora?.mode || 'branch', '加速');
    for (const l of (Array.isArray(gm.other_loras) ? gm.other_loras : [])) {
      add(l?.path, l?.strength ?? 1, l?.mode || 'branch', '');
    }
  }
  if (p.anyflow2_adapter && p.anyflow2) {
    add(p.anyflow2_adapter, 1, 'fold', 'AnyFlow 2.0');
  }
  if (p.pih3_dwd_adapter && p.pih3_dwd) {
    add(p.pih3_dwd_adapter, 1, '', 'pi-H3 DWD 适配器');
  }
  if (p.refvsr_adapter) {
    add(p.refvsr_adapter, 1, '', 'TaoMate-RefVSR adapter');
  }
  if (!specialOnly) {
    const rt = String(p.ref_tokens || '').trim().toLowerCase();
    if (rt === 'codec' || rt.startsWith('codec:')) {
      parts.push('codecopsd_minimax_h3_ref2va.safetensors × 1.0（ref）· CodecOPSD');
    }
  }
  return parts.length ? parts.join('；') : '无 LoRA';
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

async function _openQueueVideoParams(job, path) {
  const item = {
    title: job.title || job.id,
    name: _fileNameOf(path),
    path,
  };
  const [info, size] = await Promise.all([
    api.probeVideo(path).catch(() => null),
    fetch(mediaUrl(path), { method: 'HEAD' })
      .then(r => r.ok ? Number(r.headers.get('content-length') || 0) : 0)
      .catch(() => 0),
  ]);
  if (size > 0) item.size = size;
  _showWorkParams(item, job, info);
}

function renderQueuePanel(box) {
  const pjJobs = jobs.filter(j => !pid || j.params?.project_id === pid || j.type === 'quantize' || j.type === 'hessian');
  const shown = pjJobs.slice(0, 30);
  // 数据没变就跳过重建（轮询每 4 秒触发一次；面板开着时按钮会被换掉，
  // 用户正要点击时可能落空）
  const sig = JSON.stringify([queuePaused, queueAutoFree,
    shown.map(j => [j.id, j.status, j.stage, j.progress, j.title, j.error, j.output_path, j.ended_at])]);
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
    const out = String(j.output_path || '');
    const videoOut = j.status === 'done' && /\.(mp4|mov|mkv|webm|m4v|avi|mts|m2ts)$/i.test(out)
      ? out : '';
    const title = escHtml(j.title || j.id);
    const stage = escHtml(j.stage || '');
    const errorText = j.error ? ' · ⚠ ' + escHtml(String(j.error).slice(0, 100)) : '';
    const row = el(`<div class="row card qjob" data-jobid="${escHtml(j.id)}"${tipAttr} style="margin-bottom:8px;padding:10px;gap:10px">
      <span class="status-chip st-${j.status}">${{ queued: '等待中', running: '生成中', done: '完成', failed: '失败', cancelled: '已取消' }[j.status] || j.status}</span>
      <div class="grow" style="min-width:0">
        <div style="font-size: calc(13px * var(--ui-scale, 1));overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${title}</div>
        ${j.status === 'running' ? `<div class="progress" style="margin-top:4px"><div style="width:${Math.round((j.progress || 0) * 100)}%"></div></div>` : ''}
        <div class="muted">${stage}${errorText} ${dur ? '· ⏱ ' + dur : ''}</div>
      </div>
      ${['queued', 'running'].includes(j.status) ? '<button class="btn small warn jcancel">取消</button>' : ''}
      ${j.status === 'failed' ? '<button class="btn small retry">重试</button>' : ''}
      ${videoOut ? '<button class="btn small ghost qparams" title="查看该视频的参数（模型 / 采样 / 提示词 / 种子 / 时长）" aria-label="查看作品参数">参数</button><button class="btn small ghost qplay" title="播放视频" aria-label="播放视频">▶</button><button class="btn small ghost qfolder" title="在资源管理器中打开并选中该视频" aria-label="打开所在文件夹并选中视频">📂</button>' : ''}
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
    if (videoOut) {
      row.querySelector('.qparams').onclick = (e) => {
        e.stopPropagation();
        _openQueueVideoParams(j, videoOut);
      };
      row.querySelector('.qplay').onclick = () => {
        const item = { title: j.title || _fileNameOf(videoOut), path: videoOut };
        _openLibraryVideoPreview(item, mediaUrl(videoOut), null, '✕ 关闭预览');
      };
      row.querySelector('.qfolder').onclick = async () => {
        try { await api.openFolder(videoOut); }
        catch (e) { toast(`打开文件夹失败：${e.message}`, 'err', 6000); }
      };
    }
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
  const hessian = j.type === 'hessian';
  const guides = j.type === 'guides';
  const guideCount = (j.outputs || []).length || j.batch_count || 0;
  const keepLabel = hessian ? 'Hessian 校准目录'
    : guides ? `${guideCount} 个批量视频`
    : (String(j.output_path || '').toLowerCase().endsWith('.safetensors') ? ' latent 文件' : '视频文件');
  const removeLabel = hessian
    ? 'Hessian 校准目录'
    : guides
      ? `${guideCount} 个批量视频`
    : (String(j.output_path || '').toLowerCase().endsWith('.safetensors')
      ? (j.preview_path ? ' latent 文件与早停预览' : ' latent 文件')
      : '视频文件');
  const box2 = el(`<div class="col"><h3>删除「${escHtml(j.title || j.id)}」</h3>
    <div class="col" style="gap:8px;margin-top:10px">
      <button class="btn ghost dm-rec">仅删除记录（保留${keepLabel}）</button>
      <button class="btn danger dm-both">删除记录并删除${removeLabel}</button>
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
  if (job?.type === 'guides') return '批量 Guide 视频';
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
  lines.push(`文件大小：${item.size ? _fmtBytes(item.size) : '未知'}`);
  if (info) {
    lines.push(`视频时长：${_workSecondsLabel(info.duration)}（${Number(info.duration || 0).toFixed(3)} 秒）`);
    lines.push(`帧率：${(Number(info.fps) || 0).toFixed(2).replace(/\.00$/, '')} fps`);
    lines.push(`成片实际分辨率：${info.width}×${info.height}`);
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
      lines.push(`基础生成分辨率：${p.size ? String(p.size).replace(/x/i, '×') : '未记录'}`);
      const latent = _latentUpscalerInfo(p);
      if (latent) {
        lines.push(`潜空间放大：${latent.modeLabel}`);
        lines.push(`二采后输出：${latent.outputLabel}`);
      }
      const ratio = gm.ratio || nearestRatioKey(p.size || `${info?.width || ''}x${info?.height || ''}`);
      lines.push(`画面比例：${ratio || '未记录'}${gm.ratio ? '' : '（按分辨率推断）'}`);
      lines.push(`音频模式：${p.audio ?? '未记录'}`);
      if (p.overlap_frames) lines.push(`无缝接力重叠：${p.overlap_frames} 帧`);
      if (p.extend) lines.push(`Extend：${Array.isArray(p.extend) ? p.extend.join(' ; ') : p.extend}`);
      lines.push('');
      const shotCount = Array.isArray(p.shots) ? p.shots.length : 0;
      lines.push('【提示词】');
      lines.push(shotCount
        ? `（多镜头任务，共 ${shotCount} 镜；逐镜提示词、帧数、Seed 和参考见下方 JSON 的 shots）`
        : (p.prompt || '（空）'));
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
    } else if (job.type === 'merge') {
      lines.push('【任务类型】合并成片');
      lines.push('这是剪辑/合并任务，没有单独的模型、采样器和提示词；完整剪辑/合并参数见下方 JSON。');
    } else if (job.type === 'upscale') {
      lines.push('【任务类型】超分结果');
      lines.push('这是超分任务，没有单独的主模型/采样提示词；超分引擎、模型与修饰符见下方 JSON。');
    } else if (job.type === 'guides') {
      lines.push('【任务类型】批量 Guide 视频');
      lines.push('这是批量 Guide 渲染任务；逐 guide 的完整参数见下方 JSON。');
    } else {
      lines.push(`【任务类型】${_workKindLabel(item, job)}`);
      lines.push('完整任务参数见下方 JSON。');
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

function _openLibraryVideoPreview(item, url, sourceVideo, closeText = '✕ 返回作品库') {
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
        <button class="btn small ghost lib-viewer-close" type="button" title="关闭预览">${escHtml(closeText)}</button>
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
      (modelData.missing_variants?.length
        ? `<span class="up-mchip missing">未就绪：${escHtml(modelData.missing_variants.join(' / '))}</span>` : '');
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

async function openRefmodModal() {
  let list = { items: [] };
  try { list = await api.refmods(); refmods = list; } catch (e) { /* show empty list */ }
  const items = list.items || [];
  const box = el(`<div class="col" style="gap:10px;width:min(840px,92vw);max-height:88vh;overflow:auto"></div>`);
  box.innerHTML = `<div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">🧩 RefMod 参考库（Tela 原生）</h3>
      <button type="button" class="btn small ghost rm-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">RefMod 会把图片/视频/音频参考预先编码成 latent，后续渲染用 <code>--refmod</code> 直接复用，省去重复编码。烘焙任务会进入当前任务队列并独占 GPU；生成中的任务请等完成或先暂停队列。烘焙完成后在每个生成组的「🧪 Tela 官方高级功能 → RefMod」里选择。</div>
    <div class="card col" style="gap:6px">
      <b>已有 RefMod</b>
      <div class="rm-list col" style="gap:4px">${items.length ? items.map(x =>
        `<div class="row" style="gap:8px;align-items:center"><span class="grow" title="${escHtml(x.path || '')}">${escHtml(x.name || x.id)} <span class="muted">(${escHtml(x.id)}${x.size_mb ? ' · ' + x.size_mb + ' MB' : ''}${x.concept ? ' · ' + escHtml(x.concept) : ''}${x.description ? ' · ' + escHtml(x.description) : ''})</span></span></div>`).join('')
        : '<span class="muted">还没有已烘焙的 RefMod。</span>'}</div>
    </div>
    <div class="card col" style="gap:6px">
      <b>烘焙新的 RefMod</b>
      <label>参考素材（可多选：图片 / 视频 / 音频）</label>
      <input type="file" id="rm-files" accept="image/*,video/*,audio/*" multiple>
      <div class="grid2">
        <div><label>显示名称（可中文）</label><input type="text" id="rm-name" placeholder="例如：女主定妆 / 场景咖啡厅"></div>
        <div><label>说明 description（可选）</label><input type="text" id="rm-description" placeholder="用于标注 / 检索的说明"></div>
        <div><label>概念类型</label><select id="rm-concept"><option value="character">character · 角色</option><option value="object">object · 物体</option><option value="scene">scene · 场景</option><option value="style">style · 风格</option><option value="voice">voice · 声音</option><option value="other">other</option></select></div>
        <div><label>保留程度</label><select id="rm-retention"><option value="fully_preserved">fully_preserved · 完整保留</option><option value="partially_preserved">partially_preserved</option><option value="attribute_transfer">attribute_transfer</option><option value="weak_reference">weak_reference</option></select></div>
        <div><label>精度 dtype</label><select id="rm-dtype"><option value="f32">f32（默认）</option><option value="f16">f16</option><option value="bf16">bf16</option></select></div>
        <div><label>可选：最多帧数 frames</label><input type="number" id="rm-frames" min="1" placeholder="留空默认"></div>
        <div><label>可选：音频最长秒数 max-seconds</label><input type="number" id="rm-seconds" step="0.5" min="0.5" placeholder="留空默认"></div>
        <div><label>可选：size（WxH 或 Xmp）</label><input type="text" id="rm-size" placeholder="如 1.0mp / 736x1024"></div>
      </div>
      <label>可选：参考保留遮罩 mask（图片，统一作用于本批所有视觉来源）</label>
      <input type="file" id="rm-mask" accept="image/*">
      <div class="row" style="gap:8px;align-items:center"><button type="button" class="btn ok" id="rm-bake">开始烘焙（加入队列）</button><span class="muted" id="rm-status"></span></div>
      <div class="muted" style="line-height:1.5">生成文件保存在 <code>models/refmods/</code>；<code>name</code> 自动转换为 ASCII 文件名。description / mask / size 为可选官方构建参数；mask 仅作用于图片/视频来源，纯音频来源不会使用。烘焙期间请不要删除正在使用的参考素材。</div>
    </div>`;
  openModal(box);
  box.querySelector('.rm-close').onclick = closeModal;
  const status = box.querySelector('#rm-status');
  const bakeBtn = box.querySelector('#rm-bake');
  bakeBtn.onclick = async () => {
    const files = Array.from(box.querySelector('#rm-files').files || []);
    if (!files.length) { toast('请先选择至少一个参考素材', 'warn'); return; }
    const maskFile = (box.querySelector('#rm-mask').files || [])[0] || null;
    const isVisual = (f) => /^(image|video)\//.test(f.type || '') || /\.(png|jpe?g|webp|bmp|gif|tiff?|avif|mp4|mov|mkv|webm|m4v|avi)$/i.test(f.name || '');
    if (maskFile && !files.some(isVisual)) { toast('遮罩 mask 只能用于图片/视频 RefMod 来源', 'warn', 6000); return; }
    const label = box.querySelector('#rm-name').value.trim() || ('RefMod ' + new Date().toLocaleString('zh-CN'));
    const description = box.querySelector('#rm-description').value.trim();
    const sizeVal = box.querySelector('#rm-size').value.trim();
    if (sizeVal && !/^(?:\d+(?:\.\d+)?mp|\d+x\d+)$/i.test(sizeVal)) {
      toast('size 格式应为 WxH 或 Xmp，例如 1.0mp / 736x1024', 'warn', 6000);
      return;
    }
    const slugBase = label.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'refmod';
    const slug = `${slugBase}_${Date.now().toString(36).slice(-4)}`;
    const params = {
      project_id: pid, sources: [], refmod_name: slug, name: label,
      concept: box.querySelector('#rm-concept').value,
      retention: box.querySelector('#rm-retention').value,
      dtype: box.querySelector('#rm-dtype').value,
    };
    const fr = parseInt(box.querySelector('#rm-frames').value, 10);
    const ms = parseFloat(box.querySelector('#rm-seconds').value);
    if (Number.isFinite(fr) && fr > 0) params.frames = fr;
    if (Number.isFinite(ms) && ms > 0) params.max_seconds = ms;
    if (description) params.description = description;
    if (sizeVal) params.size = sizeVal;
    bakeBtn.disabled = true;
    try {
      for (let i = 0; i < files.length; i++) {
        status.textContent = `上传参考素材 ${i + 1}/${files.length}…`;
        const up = await api.upload(files[i], pid, 'ref');
        params.sources.push({ path: up.path });
      }
      if (maskFile) {
        status.textContent = '上传遮罩…';
        const upMask = await api.upload(maskFile, pid, 'ref');
        params.mask = upMask.path;
      }
      status.textContent = '提交烘焙任务…';
      const job = await api.createJob({ type: 'refmod', title: `RefMod · ${label}`, params });
      status.textContent = `已入队 ${job.id}，等待烘焙…`;
      const deadline = Date.now() + 30 * 60 * 1000;
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 1500));
        const st = await api.getJob(job.id);
        if (st.status === 'running') status.textContent = `${st.stage || '烘焙中'} ${Math.round((st.progress || 0) * 100)}%`;
        if (st.status === 'done') {
          toast(`RefMod 烘焙完成：${label}，已保存到 models/refmods/${slug}.safetensors`, 'ok', 7000);
          await new Promise(r => setTimeout(r, 300));
          refmods = await api.refmods().catch(() => refmods);
          if (document.getElementById('pj-groups')) renderGroups();
          openRefmodModal();
          return;
        }
        if (['failed', 'cancelled', 'canceled', 'error'].includes(st.status)) {
          toast(`RefMod 烘焙失败：${String(st.error || st.stage || '').slice(0, 300)}`, 'err', 9000);
          bakeBtn.disabled = false;
          return;
        }
      }
      toast('RefMod 烘焙等待超时，请到队列查看任务状态', 'warn', 7000);
      bakeBtn.disabled = false;
    } catch (e) {
      toast(`RefMod 烘焙请求失败：${e.message}`, 'err', 7000);
      bakeBtn.disabled = false;
    }
  };
}

// ------------------------------------------- official model recipes (tela pull)

function _pullSizeLabel(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + ' MB';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + ' KB';
  return n + ' B';
}

async function openPullRecipesDialog() {
  const state = { data: null, selections: {}, task: null, timer: null, fetchArmed: false, error: '', closed: false };
  const box = el(`<div class="col" style="gap:10px;width:min(1040px,96vw);max-height:92vh;overflow:auto">
    <div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">📦 官方模型配方（tela pull）</h3>
      <button type="button" class="btn small ghost" id="pull-quantize" title="调用 tela quantize 烘焙 INT4/W4A8 或 NVFP4 checkpoint">🧪 量化烘焙</button>
      <button type="button" class="btn small ghost" id="pull-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">
      读取 Tela 内置 <code>presets/recipes.json</code>；本地状态只比较文件大小，“离线校验”按官方清单逐个计算 SHA256（不联网）。
      “补齐缺失/下载”会调用 <code>tela pull</code> 写入 Ccc 的 models 目录并可能占用数十 GB；建议先停止引擎，确认磁盘和网络后再操作。
    </div>
    <div id="pull-dir" class="muted"></div>
    <div id="pull-list" class="col" style="gap:10px"><div class="muted">正在读取 Tela 模型配方…</div></div>
    <div id="pull-task" class="card col" style="display:none;gap:6px">
      <div class="row" style="align-items:center;gap:8px;flex-wrap:wrap">
        <b id="pull-task-title">模型任务</b>
        <span id="pull-task-status" class="muted"></span>
        <button type="button" class="btn small ghost" id="pull-cancel" style="display:none">取消任务</button>
      </div>
      <pre id="pull-task-log" style="margin:0;max-height:260px;overflow:auto;white-space:pre-wrap;font-size:12px;line-height:1.45"></pre>
    </div>
  </div>`);
  const list = box.querySelector('#pull-list');
  const dirLine = box.querySelector('#pull-dir');

  function showTask() {
    const panel = box.querySelector('#pull-task');
    if (!state.task) { panel.style.display = 'none'; return; }
    const t = state.task;
    panel.style.display = '';
    const picks = Object.entries(t.quant || {}).map(([k, v]) => `${k}=${v}`).join(' / ');
    box.querySelector('#pull-task-title').textContent =
      `${t.mode === 'fetch' ? '下载/补齐' : '离线校验'} · ${t.recipe}${picks ? ' · ' + picks : ''}`;
    const map = { running: '运行中…', done: '完成', error: '失败', cancelled: '已取消' };
    const label = map[t.status] || t.status;
    box.querySelector('#pull-task-status').textContent =
      label + (t.error && t.error !== label ? '：' + t.error : '');
    const log = box.querySelector('#pull-task-log');
    log.textContent = (t.log || []).join('\n');
    log.scrollTop = log.scrollHeight;
    const running = t.status === 'running';
    box.querySelector('#pull-cancel').style.display = running ? '' : 'none';
    for (const b of box.querySelectorAll('.pull-verify-btn, .pull-fetch-btn')) b.disabled = running;
  }

  async function startTask(mode, rec) {
    if (!state.data || (state.task && state.task.status === 'running')) return;
    const quant = {};
    for (const comp of rec.components || []) {
      quant[comp.name] = state.selections[`${rec.name}:${comp.name}`] || comp.default;
    }
    try {
      const body = { recipe: rec.name, quant };
      if (mode === 'fetch') body.confirm = true;
      const task = mode === 'fetch' ? await api.pullFetch(body) : await api.pullVerify(body);
      state.task = task;
      showTask();
      if (task.status === 'running') schedulePoll();
    } catch (e) {
      toast(`模型任务启动失败：${e.message}`, 'err', 6500);
    }
  }

  function renderList() {
    state.fetchArmed = false;
    if (!state.data) {
      list.innerHTML = `<div class="muted">${state.error ? escHtml(state.error) : '正在读取 Tela 模型配方…'}</div>`;
      return;
    }
    dirLine.textContent = `本地模型目录：${state.data.models_dir || ''}`;
    list.innerHTML = '';
    const recipes = state.data.recipes || [];
    if (!recipes.length) {
      list.appendChild(el('<div class="muted">Tela 配方清单为空</div>'));
      return;
    }
    for (const rec of recipes) {
      const card = el('<div class="card col" style="gap:8px"></div>');
      const head = el('<div class="row" style="align-items:center;gap:8px;flex-wrap:wrap"></div>');
      head.appendChild(el(`<b>${escHtml(rec.name)}</b>`));
      const lic = rec.license || {};
      if (lic.name) {
        const licHtml = lic.url
          ? `<a href="${escHtml(lic.url)}" target="_blank" rel="noopener">${escHtml(lic.name)}</a>`
          : escHtml(lic.name);
        head.appendChild(el(`<span class="muted">许可：${licHtml}</span>`));
      }
      card.appendChild(head);
      if (rec.description) card.appendChild(el(`<div class="muted">${escHtml(rec.description)}</div>`));
      for (const comp of rec.components || []) {
        const variants = comp.variants || [];
        if (!variants.length) continue;
        const key = `${rec.name}:${comp.name}`;
        const selId = `pull-sel-${rec.name}-${comp.name}`;
        const sel = el(`<select id="${escHtml(selId)}"></select>`);
        sel.innerHTML = variants.map(v =>
          `<option value="${escHtml(v.format)}">${escHtml(v.format)} · ${escHtml(_pullSizeLabel(v.bytes))} · ${escHtml(v.dest)}</option>`).join('');
        sel.value = state.selections[key] || comp.default || variants[0].format;
        state.selections[key] = sel.value;
        const autoTxt = Object.keys(comp.auto || {}).length
          ? ` · auto: ${Object.entries(comp.auto || {}).map(([k, v]) => `${k}=${v}`).join(', ')}`
          : '';
        const row = el('<div class="col" style="gap:4px"></div>');
        row.appendChild(el(`<div class="row" style="align-items:center;gap:8px;flex-wrap:wrap"><label for="${escHtml(selId)}" style="min-width:120px"><b>${escHtml(comp.name)}</b></label><span class="muted">默认 ${escHtml(comp.default || '')}${escHtml(autoTxt)}</span></div>`));
        const info = el('<div class="muted" style="line-height:1.5"></div>');
        const apply = () => {
          state.selections[key] = sel.value;
          const v = variants.find(x => x.format === sel.value) || variants[0];
          const local = v.local || {};
          let st = '未安装';
          let color = 'inherit';
          if (local.exists && local.size_ok) { st = '已安装 · 大小匹配'; color = 'var(--ok, #3fb950)'; }
          else if (local.exists) { st = `本地文件大小不符（${_pullSizeLabel(local.bytes)}）`; color = 'var(--warn, #d29922)'; }
          info.innerHTML = `<span style="color:${color}">${escHtml(st)}</span> · 目标 <code>${escHtml(v.dest)}</code><br>` +
            `来源 <code>${escHtml(v.repo || '')}/${escHtml(v.path || '')}</code>${v.rev ? ' @ ' + escHtml(String(v.rev).slice(0, 10)) : ''} · ` +
            `SHA256 <code>${escHtml(String(v.sha256 || '').slice(0, 16))}…</code>`;
        };
        sel.onchange = apply;
        apply();
        row.appendChild(sel);
        row.appendChild(info);
        card.appendChild(row);
      }
      const actions = el('<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"></div>');
      const verifyBtn = el('<button type="button" class="btn small pull-verify-btn">🔍 离线校验 SHA256（不联网）</button>');
      const fetchBtn = el('<button type="button" class="btn small ghost pull-fetch-btn">⬇ 补齐缺失 / 下载</button>');
      verifyBtn.onclick = () => startTask('verify', rec);
      fetchBtn.onclick = async () => {
        if (state.task && state.task.status === 'running') return;
        if (state.fetchArmed) {
          state.fetchArmed = false;
          fetchBtn.textContent = '⬇ 补齐缺失 / 下载';
          await startTask('fetch', rec);
          return;
        }
        state.fetchArmed = true;
        fetchBtn.textContent = '⚠ 再点一次确认下载（可能数十 GB）';
        setTimeout(() => {
          state.fetchArmed = false;
          if (fetchBtn.isConnected) fetchBtn.textContent = '⬇ 补齐缺失 / 下载';
        }, 6000);
      };
      actions.append(verifyBtn, fetchBtn,
        el('<span class="muted">校验会读取全部所选文件，数十 GB 时可能需要数分钟</span>'));
      card.appendChild(actions);
      list.appendChild(card);
    }
    if (state.task) showTask();
  }

  function schedulePoll() {
    if (state.closed) return;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(pollTask, 1000);
  }

  async function pollTask() {
    state.timer = null;
    if (state.closed) return;
    if (!state.task || state.task.status !== 'running') return;
    try {
      const t = await api.pullTask(state.task.id);
      state.task = t;
      showTask();
      if (t.status === 'running') { schedulePoll(); return; }
      await refresh();
    } catch (e) {
      schedulePoll();
    }
  }

  async function refresh() {
    if (state.closed) return;
    try {
      const data = await api.modelRecipes();
      state.data = data;
      state.error = '';
      if (data.active_task) {
        state.task = data.active_task;
        if (data.active_task.status === 'running') schedulePoll();
      }
    } catch (e) {
      state.error = e.message;
    }
    renderList();
    if (state.task) showTask();
  }

  box.querySelector('#pull-close').onclick = () => {
    state.closed = true;
    if (state.timer) clearTimeout(state.timer);
    closeModal();
  };
  box.querySelector('#pull-quantize').onclick = () => {
    state.closed = true;
    if (state.timer) clearTimeout(state.timer);
    closeModal();
    openQuantizeDialog();
  };
  box.querySelector('#pull-cancel').onclick = async () => {
    if (!state.task || state.task.status !== 'running') return;
    try {
      state.task = await api.pullCancel(state.task.id);
      showTask();
      if (state.task.status === 'running') schedulePoll();
      else await refresh();
    } catch (e) {
      toast(`取消模型任务失败：${e.message}`, 'err', 6000);
    }
  };
  openModal(box);
  await refresh();
}

// ------------------------------------------- official quantize (tela quantize)

async function openQuantizeDialog() {
  const box = el(`<div class="col" style="gap:10px;width:min(880px,96vw);max-height:92vh;overflow:auto">
    <div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">🧪 Tela quantize 量化烘焙</h3>
      <button type="button" class="btn small ghost" id="qz-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">
      调用 Tela 官方 <code>tela quantize</code>，把原始 INT8/BF16 checkpoint 烘焙为 INT4/W4A8 或 NVFP4。
      Qwen3-VL 文本编码器导出到 <code>text_encoders/</code>，H3 DiT 导出到 <code>diffusion_models/</code>；任务进入 Ccc 队列，运行前会释放引擎显存。
      DiT 量化输出较大（约 11–13GB）且耗时较长；NVFP4 面向 Blackwell（RTX 50 系）优先，非 Blackwell 的可用性以 Tela 预检与加载结果为准。
    </div>
    <div class="card col" style="gap:8px">
      <div class="adv-field"><label for="qz-source">源 checkpoint（原始 INT8/BF16；Qwen3-VL 或 H3 DiT）</label><select id="qz-source"></select></div>
      <div id="qz-source-info" class="muted" style="line-height:1.5"></div>
      <div class="row" style="gap:12px;flex-wrap:wrap">
        <label>目标格式 <select id="qz-format" style="width:170px"><option value="int4">int4 / W4A8（通用）</option><option value="nvfp4">nvfp4（Blackwell 优先）</option></select></label>
        <label style="flex:1;min-width:260px">输出文件名 <input id="qz-name" type="text" style="width:100%"></label>
      </div>
      <div id="qz-target" class="muted" style="line-height:1.5"></div>
    </div>
    <div class="card col" style="gap:8px" id="qz-hessian-card">
      <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
        <b class="grow">Hessian 校准数据（可选，用于更高质量 INT4 / NVFP4）</b>
        <button type="button" class="btn small ghost" id="qz-hessian-refresh">刷新</button>
        <button type="button" class="btn small" id="qz-capture">采集 Hessian…</button>
      </div>
      <div class="adv-field"><label for="qz-hessians">校准目录（必须来自当前源 checkpoint）</label><select id="qz-hessians" style="width:100%"><option value="">不使用</option></select></div>
      <div id="qz-hessians-info" class="muted" style="line-height:1.5">采集由 Tela 官方 <code>--capture-hessians</code> 在渲染过程中实时累积；H3-Image 约 30.9GiB（video 单组），H3 视频约 61.7GiB（video+audio 两组）。</div>
    </div>
    <details class="adv-details">
      <summary>高级量化选项（可选）</summary>
      <div class="col" style="gap:8px;padding-top:8px">
        <div id="qz-had-row" class="adv-field"><label>Hadamard（仅 nvfp4）<select id="qz-hadamard" style="width:160px"><option value="">默认</option><option value="none">none</option><option value="16">16</option></select></label></div>
        <div id="qz-dit-only" class="col" style="gap:8px">
          <div class="row" style="gap:12px;flex-wrap:wrap">
            <label>av-lambda <input id="qz-av-lambda" type="number" step="0.01" min="0" placeholder="默认 0.25 / 0.35" style="width:140px"></label>
            <label>keep-int8-blocks <input id="qz-keep-blocks" type="text" placeholder="例如 0,3,7" style="width:180px"></label>
          </div>
          <label>LoRA spec（DiT，可选，例如 name.safetensors:1.0:branch）<input id="qz-lora" type="text" placeholder="仅 DiT 量化支持"></label>
        </div>
        <div class="row" style="gap:12px;flex-wrap:wrap">
          <label style="flex:1;min-width:260px">act-scales 文件（可选）<input id="qz-act-scales" type="text" placeholder="例如 models/.../qwen3vl-act-scales.safetensors"></label>
        </div>
      </div>
    </details>
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <button type="button" class="btn ok" id="qz-go" disabled>开始量化（加入队列）</button>
      <span id="qz-status" class="muted">正在读取可量化模型…</span>
    </div>
  </div>`);
  const sourceSel = box.querySelector('#qz-source');
  const formatSel = box.querySelector('#qz-format');
  const nameIn = box.querySelector('#qz-name');
  const srcInfo = box.querySelector('#qz-source-info');
  const targetLine = box.querySelector('#qz-target');
  const status = box.querySelector('#qz-status');
  const goBtn = box.querySelector('#qz-go');
  const hadRow = box.querySelector('#qz-had-row');
  const ditOnly = box.querySelector('#qz-dit-only');
  const hessCard = box.querySelector('#qz-hessian-card');
  const hessSel = box.querySelector('#qz-hessians');
  const hessInfo = box.querySelector('#qz-hessians-info');
  let data = null;
  let lastSuggested = '';
  box.querySelector('#qz-close').onclick = () => closeModal();

  function currentSource() {
    return (data && data.sources || []).find(s => s.path === sourceSel.value) || null;
  }
  function refreshTargetLine() {
    const s = currentSource();
    if (!s) { targetLine.textContent = ''; return; }
    const name = nameIn.value.trim() || '(未填写)';
    targetLine.textContent = `输出：${s.output_dir}\\${name}`;
  }
  function fillHessians(preferred = '') {
    const s = currentSource();
    hessSel.innerHTML = '<option value="">不使用</option>';
    if (!s || s.kind !== 'diffusion') {
      hessCard.style.display = 'none';
      hessSel.value = '';
      return;
    }
    hessCard.style.display = '';
    const relevant = (data?.hessians || []).filter(h => h.complete !== false && (!h.source || _samePath(h.source, s.path)));
    for (const h of relevant) {
      const opt = document.createElement('option');
      opt.value = h.path;
      opt.textContent = `${h.name || h.id} · ${h.size_gb ?? 0} GiB · ${(h.groups || []).join('+')}`;
      hessSel.appendChild(opt);
    }
    if (preferred && Array.from(hessSel.options).some(o => o.value === preferred)) hessSel.value = preferred;
    const picked = relevant.find(h => h.path === hessSel.value);
    if (picked) {
      hessInfo.innerHTML = `已选：<code>${escHtml(picked.path)}</code> · ${escHtml(picked.source_name || '未知源')} · ${escHtml((picked.groups || []).join('+'))} · ${picked.size_gb ?? 0} GiB`;
    } else {
      hessInfo.textContent = relevant.length
        ? '可选：使用同一源 checkpoint 的已采集 Hessian。跨微调/模型使用会被后端拒绝。'
        : '当前源还没有已完成的 Hessian 校准数据。点「采集 Hessian…」后等待任务完成，再刷新或重新打开本弹窗。';
    }
  }
  function updateUi(forceName) {
    const s = currentSource();
    if (!s) { goBtn.disabled = true; return; }
    const fmt = formatSel.value;
    const kindLabel = s.kind === 'text_encoder' ? 'Qwen3-VL 文本编码器' : 'DiT / 扩散模型';
    srcInfo.textContent = `${kindLabel} · ${s.rel} · ${_pullSizeLabel(s.bytes)}`;
    const suggested = (s.suggestions && s.suggestions[fmt]) ||
      `${s.name.replace(/\.safetensors$/i, '')}_${fmt}.safetensors`;
    if (forceName || !nameIn.value.trim() || nameIn.value === lastSuggested) nameIn.value = suggested;
    lastSuggested = suggested;
    hadRow.style.display = fmt === 'nvfp4' ? '' : 'none';
    ditOnly.style.display = s.kind === 'diffusion' ? '' : 'none';
    fillHessians(hessSel.value);
    goBtn.disabled = false;
    refreshTargetLine();
  }
  sourceSel.onchange = () => updateUi(false);
  formatSel.onchange = () => updateUi(false);
  nameIn.oninput = refreshTargetLine;
  hessSel.onchange = () => fillHessians(hessSel.value);
  box.querySelector('#qz-hessian-refresh').onclick = async () => {
    const keep = hessSel.value;
    try {
      data = await api.quantizeOptions();
      fillHessians(keep);
    } catch (e) {
      hessInfo.textContent = `刷新 Hessian 列表失败：${e.message}`;
    }
  };
  box.querySelector('#qz-capture').onclick = () => {
    const s = currentSource();
    openHessianCaptureDialog(s && s.kind === 'diffusion' ? s.path : '');
  };

  goBtn.onclick = async () => {
    const s = currentSource();
    if (!s) return;
    const name = nameIn.value.trim();
    if (!/^[A-Za-z0-9._-]+\.safetensors$/.test(name)) {
      status.textContent = '输出文件名只允许字母、数字、点、下划线、连字符，并以 .safetensors 结尾';
      return;
    }
    const fmt = formatSel.value;
    const params = {
      quantize_source: s.path,
      quantize_format: fmt,
      quantize_output_dir: s.output_dir,
      quantize_output_name: name,
    };
    const had = box.querySelector('#qz-hadamard').value;
    if (fmt === 'nvfp4' && had) params.quantize_hadamard = had;
    if (s.kind === 'diffusion') {
      const av = box.querySelector('#qz-av-lambda').value.trim();
      if (av) {
        const avn = Number(av);
        if (!Number.isFinite(avn) || avn < 0) { status.textContent = 'av-lambda 需要是非负数字'; return; }
        params.quantize_av_lambda = avn;
      }
      const keep = box.querySelector('#qz-keep-blocks').value.trim();
      if (keep) params.quantize_keep_int8_blocks = keep;
      const lora = box.querySelector('#qz-lora').value.trim();
      if (lora) params.quantize_lora = lora;
    }
    const act = box.querySelector('#qz-act-scales').value.trim();
    if (act) params.quantize_act_scales = act;
    const hess = hessSel.value.trim();
    if (hess) params.quantize_hessians = hess;
    try {
      goBtn.disabled = true;
      status.textContent = '提交量化任务…';
      const j = await api.createJob({ type: 'quantize', title: `量化烘焙 · ${s.name} → ${name}`, params });
      status.textContent = `已入队 ${j.id}；可在顶栏「队列」查看进度或取消。`;
      toast(`🧪 量化任务已入队：${j.id}`, 'ok', 5000);
    } catch (e) {
      goBtn.disabled = false;
      status.textContent = `提交失败：${e.message}`;
    }
  };
  openModal(box);
  try {
    data = await api.quantizeOptions();
    sourceSel.innerHTML = '';
    for (const [kind, label] of [['diffusion', '扩散模型 DiT'], ['text_encoder', '文本编码器']]) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const s of (data.sources || []).filter(x => x.kind === kind)) {
        const opt = document.createElement('option');
        opt.value = s.path;
        opt.textContent = `${s.name} · ${_pullSizeLabel(s.bytes)} · ${s.rel}`;
        group.appendChild(opt);
      }
      if (group.children.length) sourceSel.appendChild(group);
    }
    if (!sourceSel.options.length) {
      status.textContent = '未找到可量化的 .safetensors 源文件';
      return;
    }
    updateUi(true);
    status.textContent = '选择源 checkpoint 与目标格式后开始；任务会进入 Ccc 队列。';
  } catch (e) {
    status.textContent = `读取可量化模型失败：${e.message}`;
  }
}

async function openHessianCaptureDialog(preselectSource = '') {
  let data;
  try {
    data = await api.quantizeOptions();
  } catch (e) {
    toast(`读取 Hessian 可采集模型失败：${e.message}`, 'err', 6000);
    return;
  }
  const sources = (data.sources || []).filter(s =>
    s.kind === 'diffusion' && /h3|minimax/i.test(s.name || '') && /int8|bf16/i.test(s.name || ''));
  const box = el(`<div class="col" style="gap:10px;width:min(780px,94vw);max-height:90vh;overflow:auto">
    <div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">📊 Hessian 校准采集（Tela 官方 --capture-hessians）</h3>
      <button type="button" class="btn small ghost" id="hs-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">
      Tela 会在真实渲染的 200 层 DiT 上逐层累积 Hessian，随后可用于 <code>tela quantize --hessians</code> 烘焙 INT4 / NVFP4。
      采集目录自动写入 <code>models/hessians/&lt;任务ID&gt;/</code>，并附 <code>ccc-hessian.json</code> 元数据。
      H3-Image 只生成 <code>video</code> 单组（约 30.9GiB）；H3 视频生成 <code>video+audio</code> 双组（约 61.7GiB）。
      每条提示词都会独立完整采样，并累积到同一个校准目录的 manifest（clips 递增）；时间随提示词条数成倍增加。
      采集会停止当前引擎并独占 GPU，不能同时渲染；只支持 INT8/BF16 源 checkpoint，不使用 LoRA / 缓存 / ControlNet。
    </div>
    <div class="card col" style="gap:8px">
      <div class="adv-field"><label for="hs-source">H3 源 checkpoint（INT8 / BF16）</label><select id="hs-source" style="width:100%"></select></div>
      <div class="adv-field"><label for="hs-prompt">校准提示词（每行一条，最多 16 条；每条独立采样并累积到同一目录）</label><textarea id="hs-prompt" rows="5" style="width:100%"></textarea></div>
      <div id="hs-prompts-count" class="muted"></div>
      <div class="row" style="gap:12px;flex-wrap:wrap">
        <label>尺寸 size <input id="hs-size" type="text" placeholder="1024x1024" style="width:150px"></label>
        <label>Seed <input id="hs-seed" type="number" min="1" placeholder="424242" style="width:130px"></label>
        <label id="hs-frames-row">帧数 frames <input id="hs-frames" type="number" min="1" max="121" style="width:100px"></label>
        <label>采样步数 <input id="hs-steps" type="number" min="1" max="6" style="width:100px"></label>
      </div>
      <div id="hs-plan" class="muted" style="line-height:1.5"></div>
    </div>
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <button type="button" class="btn ok" id="hs-go">开始采集（加入队列）</button>
      <span id="hs-status" class="muted"></span>
    </div>
    <div class="muted" style="line-height:1.5">
      使用同一源 checkpoint 的校准数据量化；不同微调/模型之间迁移会被 Ccc 拒绝。多提示词会累积为同一目录的多个 clip，磁盘占用不随条数成倍增加但耗时增加。采集期间请确保磁盘空间充足且不要取消或终止任务，失败/取消会自动清理未完成的采集目录。
    </div>
  </div>`);
  const sourceSel = box.querySelector('#hs-source');
  const promptIn = box.querySelector('#hs-prompt');
  const sizeIn = box.querySelector('#hs-size');
  const seedIn = box.querySelector('#hs-seed');
  const framesIn = box.querySelector('#hs-frames');
  const framesRow = box.querySelector('#hs-frames-row');
  const stepsIn = box.querySelector('#hs-steps');
  const promptCount = box.querySelector('#hs-prompts-count');
  const plan = box.querySelector('#hs-plan');
  const status = box.querySelector('#hs-status');
  const goBtn = box.querySelector('#hs-go');
  const DEFAULT_PROMPT = 'A cinematic film still of a weathered stone workshop at dawn, warm window light, fine wood grain, 35mm lens, natural color.';
  promptIn.value = DEFAULT_PROMPT;
  seedIn.value = '424242';
  for (const s of sources) {
    const opt = document.createElement('option');
    opt.value = s.path;
    opt.textContent = `${s.name} · ${_pullSizeLabel(s.bytes)} · ${s.rel}`;
    sourceSel.appendChild(opt);
  }
  function currentSource() {
    return sources.find(s => s.path === sourceSel.value) || null;
  }
  function isImage(s) {
    return /image/i.test(s?.name || '');
  }
  function updatePlan(resetValues = false) {
    const s = currentSource();
    if (!s) {
      plan.textContent = '没有可用的 H3 INT8/BF16 DiT 源 checkpoint';
      goBtn.disabled = true;
      return;
    }
    const image = isImage(s);
    if (resetValues) {
      sizeIn.value = image ? '1024x1024' : '768x768';
      framesIn.value = image ? '1' : '5';
      stepsIn.value = image ? '6' : '25';
      stepsIn.max = image ? '6' : '25';
    }
    framesIn.disabled = image;
    framesIn.style.opacity = image ? '.55' : '';
    framesRow.title = image ? 'H3-Image 固定 frames=1' : 'H3 视频采集帧数 1..121';
    const prompts = promptIn.value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    promptCount.textContent = `已填写 ${prompts.length} 条提示词` + (prompts.length > 1 ? '；每条会独立完整采样，时间约为单条的 ' + prompts.length + ' 倍。' : '。');
    const steps = Number(stepsIn.value) || (image ? 6 : 25);
    plan.textContent = image
      ? `H3-Image：euler / ${steps} 步 / CFG 1 / shift 12-3 / spark off；只生成 video 单组，预计 30.9GiB；将累积 ${prompts.length} 个 clip。`
      : `H3 视频：euler / ${steps} 步 / CFG 1 / shift 12-3 / spark off；生成 video+audio 两组，预计 61.7GiB，耗时较长；将累积 ${prompts.length} 个 clip。`;
    goBtn.disabled = false;
  }
  sourceSel.onchange = () => updatePlan(true);
  promptIn.addEventListener('input', () => updatePlan(false));
  stepsIn.addEventListener('input', () => updatePlan(false));
  box.querySelector('#hs-close').onclick = () => closeModal();
  box.querySelector('#hs-go').onclick = async () => {
    const s = currentSource();
    if (!s) return;
    const prompts = promptIn.value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    if (!prompts.length) { status.textContent = '请填写至少一条校准提示词'; return; }
    if (prompts.length > 16) { status.textContent = '校准提示词最多 16 条'; return; }
    if (prompts.some(x => x.startsWith('@'))) { status.textContent = '提示词不能以 @ 开头（Tela 会当作 prompt 文件）'; return; }
    const defaultSteps = isImage(s) ? 6 : 25;
    const hessianSteps = Number(stepsIn.value);
    if (!Number.isInteger(hessianSteps) || hessianSteps < 1 || hessianSteps > defaultSteps) {
      status.textContent = `采样步数需为 1..${defaultSteps} 的整数`;
      return;
    }
    const size = sizeIn.value.trim();
    if (!/^(?:\d+x\d+|\d+(?:\.\d+)?mp)$/i.test(size)) {
      status.textContent = '尺寸格式应为 WxH（32 的倍数）或 Xmp，例如 768x768 / 1.0mp';
      return;
    }
    if (/x/i.test(size) && !/mp/i.test(size)) {
      const [w, h] = size.toLowerCase().split('x').map(Number);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w < 320 || h < 320 || w % 32 || h % 32) {
        status.textContent = 'WxH 的宽高需 ≥320 且为 32 的倍数';
        return;
      }
    }
    const seedText = seedIn.value.trim();
    const seed = seedText === '' ? -1 : Number(seedText);
    if (!Number.isInteger(seed) || (seed !== -1 && seed < 1)) {
      status.textContent = 'Seed 需为 >=1 的固定整数，留空表示随机';
      return;
    }
    let frames = 1;
    if (!isImage(s)) {
      frames = Number(framesIn.value);
      if (!Number.isInteger(frames) || frames < 1 || frames > 121) {
        status.textContent = '帧数需为 1..121 的整数';
        return;
      }
    }
    const params = {
      hessian_source: s.path,
      hessian_prompt: prompts[0],
      hessian_prompts: prompts,
      hessian_steps: hessianSteps,
      hessian_size: size,
      hessian_seed: seed,
      hessian_frames: frames,
    };
    try {
      goBtn.disabled = true;
      status.textContent = '提交 Hessian 采集任务…';
      const j = await api.createJob({ type: 'hessian', title: `Hessian 采集 · ${s.name}`, params });
      status.textContent = `已入队 ${j.id}；完成后在「🧪 量化烘焙」里刷新 Hessian 列表再选择。`;
      toast(`📊 Hessian 采集任务已入队：${j.id}`, 'ok', 6000);
    } catch (e) {
      goBtn.disabled = false;
      status.textContent = `提交失败：${e.message}`;
    }
  };
  if (!sources.length) {
    status.textContent = '未找到可采集的 H3 INT8/BF16 DiT 模型';
    goBtn.disabled = true;
  } else {
    if (preselectSource && sources.some(s => s.path === preselectSource)) sourceSel.value = preselectSource;
    updatePlan(true);
    status.textContent = '选择源 checkpoint、提示词与尺寸后开始；采集任务会进入 Ccc 队列。';
  }
  openModal(box);
}

function _batchGuideBlockReason(params) {
  const present = (v) => !(v === undefined || v === null || v === '' || v === false ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0));
  const checks = [
    ['first_frame', '首帧'], ['last_frame', '尾帧'], ['extend', 'Extend 续写'],
    ['shots', '多镜头'], ['windowing', '窗口化'], ['controlnet', 'ControlNet'],
    ['control', 'ControlNet 引导'], ['remake', 'Viggle Remake'],
    ['remake_checkpoint', 'Viggle Remake'], ['canvas', '画布 / 局部重绘'],
    ['mask', '遮罩 / 局部重绘'], ['facefix', 'FaceFix'], ['ref_mask', '参考遮罩'],
    ['latent_upscaler', '潜空间放大'], ['refvsr_adapter', 'TaoMate-RefVSR'],
    ['anyflow2', 'AnyFlow 2.0'], ['pih3_dwd', 'pi-H3 DWD'],
    ['fasth3_omni', 'FastH3 Omni'], ['plato_mode', 'Plato Keys'],
    ['dub', 'Dub 配音'], ['seamless', '无缝接力'], ['relay_source', '无缝接力'],
    ['save_request', 'Request 保存'], ['batch_save_request', 'Request 保存'],
  ];
  for (const [key, label] of checks) {
    if (present(params[key])) return `该组启用了「${label}」，Tela --guides 批处理暂不支持，请换用普通生成组或关闭该功能`;
  }
  const rt = String(params.ref_tokens || '').trim().toLowerCase();
  if (rt.startsWith('pcrg') || rt.startsWith('codec')) {
    return '该组启用了 ref-tokens pcrg / codec；批量 Guide 暂只支持 full 或留空，请关闭该组级覆盖';
  }
  return '';
}

async function openBatchGuidesDialog() {
  const groups = st().gen_groups || [];
  const box = el(`<div class="col" style="gap:10px;width:min(900px,96vw);max-height:92vh;overflow:auto">
    <div class="row" style="align-items:center;gap:8px">
      <h3 class="grow" style="margin:0">📚 批量 Guide 渲染（Tela 官方 --guides）</h3>
      <button type="button" class="btn small ghost" id="bg-close">关闭</button>
    </div>
    <div class="muted" style="line-height:1.6">
      选择一组合法的生成组作为模板；Ccc 会用该组的提示词、模型/采样设置、图片/音频参考和 RefMod 等，对每个选中的 guide 视频分别渲染一条输出。
      每个 guide 单独作为视频参考，不会把多个视频同时送进同一次渲染；一次任务只加载一次模型。
      输出自动写入本项目 <code>videos/</code>，并出现在作品库；Tela 默认文件名会包含 guide 名称。
    </div>
    <div class="card col" style="gap:8px">
      <div class="adv-field"><label for="bg-group">模板生成组</label><select id="bg-group" style="width:100%"></select></div>
      <div id="bg-summary" class="muted" style="line-height:1.5"></div>
      <div id="bg-warning" class="muted" style="line-height:1.5;color:var(--warn)"></div>
    </div>
    <div class="card col" style="gap:8px">
      <b>Guide 视频（可勾选组内视频参考，也可继续上传）</b>
      <div id="bg-guides" class="col" style="gap:6px"></div>
      <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
        <input type="file" id="bg-files" accept="video/*" multiple>
        <span class="muted">上传到本项目 refs/，仅用于本次批量 Guide</span>
      </div>
      <div id="bg-count" class="muted"></div>
    </div>
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <button type="button" class="btn ok" id="bg-go">开始批量渲染（加入队列）</button>
      <span id="bg-status" class="muted"></span>
    </div>
    <div class="muted" style="line-height:1.5">
      Tela --guides 不能与视频 --ref、首尾帧、多镜头、Request 保存或 stop-preview 同用；本工作台还限制窗口化、ControlNet、局部重绘/FaceFix、Remake、AnyFlow 2.0、pi-H3 DWD、FastH3 Omni、Plato Keys、潜空间放大、Dub 与无缝接力。组内已有视频参考会从普通 refs 中移除，改由 guide 列表逐条驱动。
    </div>
  </div>`);
  const groupSel = box.querySelector('#bg-group');
  const summary = box.querySelector('#bg-summary');
  const warning = box.querySelector('#bg-warning');
  const guideList = box.querySelector('#bg-guides');
  const fileIn = box.querySelector('#bg-files');
  const countEl = box.querySelector('#bg-count');
  const status = box.querySelector('#bg-status');
  const goBtn = box.querySelector('#bg-go');
  let currentParams = null;
  let currentError = '';
  let guideItems = [];
  let uploadSeq = 0;
  const uploaded = [];
  const VIDEO_RE = /\.(mp4|mov|mkv|webm|m4v|avi)$/i;

  for (const g of groups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = `${g.name || g.id} · ${g.size || ''} · ${g.frames || 73} 帧 · ${String(g.prompt || '').slice(0, 36)}`;
    groupSel.appendChild(opt);
  }

  function isVideoRef(r) {
    return String(r?.kind || '').toLowerCase() === 'video' || VIDEO_RE.test(String(r?.path || ''));
  }
  function refreshGuideList() {
    const old = new Map(guideItems.map(x => [x.key, x.checked]));
    const byKey = new Map();
    for (const r of (currentParams?.refs || [])) {
      if (!isVideoRef(r) || r.prompt_only) continue;
      const p = String(r.path || '');
      if (!p) continue;
      const key = 'ref:' + p.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, { key, path: p, name: _fileNameOf(p), source: '组内视频参考' });
    }
    for (const u of uploaded) {
      byKey.set(u.key, { key: u.key, file: u.file, name: u.file.name, source: '新上传' });
    }
    guideItems = Array.from(byKey.values()).map(x => ({
      ...x, checked: old.has(x.key) ? old.get(x.key) : true,
    }));
    if (!guideItems.length) {
      guideList.innerHTML = '<div class="muted">该组没有视频参考。可在下方上传一个或多个视频，每个视频会生成一条输出。</div>';
    } else {
      guideList.innerHTML = guideItems.map((x, i) =>
        `<label class="row" style="gap:8px;align-items:center" title="${escHtml(x.path || '')}">
          <input type="checkbox" data-bg-idx="${i}" ${x.checked ? 'checked' : ''}>
          <span class="grow" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(x.name)}</span>
          <span class="muted">${escHtml(x.source)}</span>
        </label>`).join('');
    }
    const n = guideItems.filter(x => x.checked).length;
    countEl.textContent = `已勾选 ${n} 个 guide；将生成 ${n} 条输出。`;
    goBtn.disabled = !!currentError || !currentParams || n === 0;
  }
  function updateGroup() {
    const g = groups.find(x => x.id === groupSel.value) || null;
    currentParams = null;
    currentError = '';
    if (!g) {
      summary.textContent = '当前项目没有可用的生成组。';
      warning.textContent = '';
      refreshGuideList();
      return;
    }
    try {
      currentParams = buildGroupParams(g);
      currentError = _batchGuideBlockReason(currentParams);
    } catch (e) {
      currentError = `读取该组参数失败：${e.message}`;
    }
    if (currentParams) {
      summary.innerHTML = `模板：<b>${escHtml(g.name || g.id)}</b> · ${escHtml(currentParams.size || '')} · ${currentParams.frames} 帧 · ${escHtml(String(currentParams.sampler || ''))} / ${currentParams.steps} 步 · Seed ${escHtml(String(currentParams.seed ?? -1))}<br>提示词：${escHtml(String(currentParams.prompt || '').slice(0, 180))}`;
    } else {
      summary.textContent = '';
    }
    warning.textContent = currentError;
    status.textContent = currentError ? '该组暂不能用于批量 Guide' : '选择/上传 guide 后开始；任务会进入 Ccc 队列。';
    refreshGuideList();
  }

  groupSel.onchange = updateGroup;
  guideList.addEventListener('change', (e) => {
    const cb = e.target.closest?.('input[data-bg-idx]');
    if (!cb) return;
    const item = guideItems[Number(cb.dataset.bgIdx)];
    if (item) item.checked = !!cb.checked;
    refreshGuideList();
  });
  fileIn.onchange = () => {
    for (const f of Array.from(fileIn.files || [])) {
      const key = `up_${uploadSeq++}_${f.name}_${f.size}_${f.lastModified}`;
      uploaded.push({ key, file: f });
    }
    fileIn.value = '';
    refreshGuideList();
  };
  box.querySelector('#bg-close').onclick = () => closeModal();
  goBtn.onclick = async () => {
    if (!currentParams || currentError) return;
    const chosen = guideItems.filter(x => x.checked);
    if (!chosen.length) {
      status.textContent = '请至少勾选或上传一个 guide 视频';
      return;
    }
    try {
      goBtn.disabled = true;
      status.textContent = '准备 guide 与参数…';
      const paths = [];
      for (const item of chosen) {
        let p = item.path || '';
        if (item.file) {
          status.textContent = `上传 ${item.file.name}…`;
          const up = await api.upload(item.file, pid, 'ref');
          p = up.path;
        }
        if (p) paths.push(String(p));
      }
      const params = { ...currentParams };
      const refs = (currentParams.refs || []).filter(r => !isVideoRef(r));
      if (refs.length) params.refs = refs;
      else delete params.refs;
      params.project_id = pid;
      params.batch_guides = Array.from(new Set(paths.map(p => p.toLowerCase()))).map(k => paths.find(p => p.toLowerCase() === k));
      params.preview = 'off';
      delete params.output_dir;
      status.textContent = '提交批量 Guide 任务…';
      const j = await api.createJob({
        type: 'guides',
        title: `批量 Guide · ${params.batch_guides.length} 个视频`,
        params,
      });
      status.textContent = `已入队 ${j.id}；输出将写入项目 videos/ 并在完成时出现于作品库。`;
      toast(`📚 批量 Guide 已入队：${j.id}`, 'ok', 6000);
    } catch (e) {
      status.textContent = `提交失败：${e.message}`;
      goBtn.disabled = false;
    }
  };
  if (!groups.length) {
    groupSel.innerHTML = '<option value="">没有生成组</option>';
    groupSel.disabled = true;
    goBtn.disabled = true;
    summary.textContent = '当前项目没有可用的生成组。';
  } else {
    groupSel.value = groups[0].id;
    updateGroup();
  }
  openModal(box);
}

// ------------------------------------------------------ boot
document.getElementById('btn-upscale').onclick = async () => {
  await openUpscaleModal();
};
document.getElementById('btn-refmod').onclick = async () => {
  await openRefmodModal();
};
document.getElementById('btn-model-pull').onclick = async () => {
  await openPullRecipesDialog();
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
