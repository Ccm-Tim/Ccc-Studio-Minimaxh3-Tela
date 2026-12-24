// Global appearance preferences shared by the project workbench and legacy UI.
// Preferences live in localStorage; language covers the main interface chrome
// (detailed help text and user-authored prompt text stay in their original form).

const KEY = 'ccc.studio.prefs.v1';
const DEFAULTS = { lang: 'zh', theme: 'dark', fontSize: 14 };
const FONT_SIZES = [12, 13, 14, 15, 16, 17, 18, 20];
let prefs = { ...DEFAULTS };
let media = null;
let observer = null;
let layer = null;
let dialog = null;
let btn = null;
let modalOpen = false;
let textSeq = [];
let attrSeq = [];
let modifying = false;
let extraRenderer = null;

const EN = {
  '通用设置': 'General settings',
  '常规': 'General',
  '语言': 'Language',
  '外观': 'Appearance',
  '浅色': 'Light',
  '深色': 'Dark',
  '跟随系统': 'Follow system',
  '字号大小': 'Font size',
  '仅影响界面显示的字号': 'Changes interface text size only',
  '设置自动保存在此浏览器': 'Saved automatically in this browser',
  '外观偏好自动保存在此浏览器；模型来源与引擎设置保存到本机': 'Appearance is saved in this browser; model sources and engine settings are saved locally',
  '恢复默认': 'Restore defaults',
  '完成': 'Done',
  '简体中文': '简体中文',
  '语言说明': 'English covers the main navigation, module titles and common controls. Detailed help text and your content stay unchanged.',
  '💾 保存当前设置': '💾 Save settings',
  '↺ 一键还原布局': '↺ Restore default layout',
  '← 项目列表': '← Projects',
  '已保存': 'Saved',
  '保存中…': 'Saving…',
  '正在保存…': 'Saving…',
  '有改动待保存': 'Unsaved changes',
  '保存失败，可重试': 'Save failed · retry',
  '重试保存当前设置': 'Retry saving settings',
  '模型与采样设置': 'Model & sampling',
  '视频生成组': 'Video generation groups',
  '剪辑台': 'Timeline editor',
  '合并成片': 'Merged videos',
  '⚡ 一键生成': '⚡ Generate all',
  '＋ 添加生成组': '＋ Add group',
  '＋ 从作品库添加': '＋ Add from library',
  '合并输出（MP4）': 'Merge output (MP4)',
  '生成本组视频（加入队列）': 'Generate this group (add to queue)',
  '刷新提示词': 'Refresh prompt',
  '删除组': 'Delete group',
  '图片参考': 'Image refs',
  '视频参考': 'Video refs',
  '音频参考': 'Audio refs',
  '主模型': 'Main model',
  '画面比例': 'Aspect ratio',
  '分辨率（H3 常用）': 'Resolution (H3 presets)',
  '时长（秒，建议 ≤15）': 'Duration (sec, ≤15 suggested)',
  'Seed（-1 随机）': 'Seed (-1 random)',
  'K采样器': 'Sampler',
  '调度（shift 预设）': 'Scheduler (shift preset)',
  '应用模型设置': 'Apply model settings',
  '加速 LoRA（单选）+ 强度': 'Accelerated LoRA + strength',
  '其它 LoRA（选择后点添加，可逐条调强度）': 'Other LoRAs (select, add, then tune strength)',
  '添加': 'Add',
  '上传': 'Upload',
  '删除': 'Delete',
  '取消': 'Cancel',
  '保存': 'Save',
  '关闭': 'Close',
  '我的项目': 'My projects',
  '新项目名称…': 'New project name…',
  '📥 导入项目': '📥 Import project',
  '＋ 创建新项目': '＋ Create project',
  '进入项目 →': 'Open project →',
  '改名': 'Rename',
  '导出': 'Export',
  '删除项目': 'Delete project',
  '导入中…': 'Importing…',
  '还没有项目 — 上方输入名称创建第一个项目': 'No projects yet — enter a name above to create your first project.',
  '超分对比 — RelayVSR / SeedVR2': 'Upscale Compare — RelayVSR / SeedVR2',
  '超分对比': 'Upscale compare',
  '超分引擎': 'Upscale engine',
  '修饰符（可选）': 'Modifier (optional)',
  '开始超分': 'Start upscale',
  '📂 浏览本机视频…': '📂 Browse local video…',
  '选择成片（作品库 / 当前项目）': 'Select video (library / current project)',
  '或选择／输入视频完整路径（优先于上方下拉；支持任意本机视频并内嵌预览）': 'Or choose/type a complete video path (takes priority; local videos can be previewed).',
  '引擎离线': 'Engine offline',
  '引擎加载中…': 'Loading engine…',
  '引擎启动中…': 'Starting engine…',
  '引擎待机': 'Engine idle',
  '引擎就绪': 'Engine ready',
  '启动引擎': 'Start engine',
  '重启引擎': 'Restart engine',
  '加载中…': 'Loading…',
  '性能优先': 'Performance priority',
  '队列': 'Queue',
  '引擎设置': 'Engine settings',
  '内存': 'RAM',
  '显存': 'VRAM',
  '释放内存': 'Free RAM',
  '清理中…': 'Cleaning…',
  '释放显存': 'Free VRAM',
  '停止服务': 'Stop service',
  '旧WebUI ↗': 'Legacy WebUI ↗',
  '任务队列': 'Task queue',
  '生成组': 'Group',
  '保存失败': 'Save failed',
  '项目视频工作台': 'Project video studio',
};

// Longest keys first so 视频生成组 wins over 生成组, 保存当前设置 over 保存, etc.
const EN_KEYS = Object.keys(EN).sort((a, b) => b.length - a.length);
const SKIP_TEXT = 'script,style,textarea,select,option,input,[contenteditable="true"],.prompt-editor,.no-ui-i18n,.ui-pref-dialog,.project-title h2,.ghead > .grow,.mhi-name,.up-pname,.lib-title,.lib-file,.merged-now-name,.g-title,.pv,.pv-title';

function clampFont(v) {
  const n = Number(v);
  return FONT_SIZES.includes(n) ? n : DEFAULTS.fontSize;
}
function sanitize(p) {
  return {
    lang: p.lang === 'en' ? 'en' : 'zh',
    theme: ['light', 'dark', 'system'].includes(p.theme) ? p.theme : DEFAULTS.theme,
    fontSize: clampFont(p.fontSize),
  };
}
function readPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return sanitize({ ...DEFAULTS, ...raw });
  } catch { return { ...DEFAULTS }; }
}
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
}
function t(zh) {
  return prefs.lang === 'en' ? (EN[zh] || zh) : zh;
}
function resolvedTheme(theme = prefs.theme) {
  if (theme === 'system') {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return theme === 'light' ? 'light' : 'dark';
}
export function getUiPrefs() { return { ...prefs }; }
export function registerUiPrefsExtension(fn) {
  extraRenderer = typeof fn === 'function' ? fn : null;
}

export function applyUiPrefs() {
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme();
  root.dataset.themePref = prefs.theme;
  root.dataset.lang = prefs.lang;
  root.lang = prefs.lang === 'en' ? 'en' : 'zh-CN';
  root.style.setProperty('--ui-scale', String(prefs.fontSize / DEFAULTS.fontSize));
  if (btn) {
    btn.title = t('通用设置');
    btn.setAttribute('aria-label', t('通用设置'));
  }
}

function canTranslate(node) {
  const pe = node.parentElement;
  return !!(pe && !pe.closest(SKIP_TEXT));
}
const PHRASE_CONTEXT = 'button,a,label,option,h1,h2,h3,.badge,.project-kicker,.project-topbar,.module-head,.up-kicker,.ui-pref-section';
function translated(s, allowPhrase = false) {
  let out = String(s || '');
  // Dynamic headings and counters first.
  out = out.replace(/^已保存\s*·\s*/, 'Saved · ');
  out = out.replace(/^(\d+)\s*个生成视频\s*·\s*(\d+)\s*已入列$/, '$1 generated videos · $2 in timeline');
  out = out.replace(/^生成组\s*(\d+)$/, 'Group $1');
  out = out.replace(/^共\s*(\d+)\s*段$/, '$1 clips');
  out = out.replace(/^剪辑台（(\d+)）— 拖拽\/箭头排序$/, 'Timeline editor ($1) — drag or use arrows to reorder');
  out = out.replace(/^🎬\s*合并成片（(\d+)）$/, '🎬 Merged videos ($1)');
  if (out !== s) return out;
  if (Object.prototype.hasOwnProperty.call(EN, out)) return EN[out];
  if (!allowPhrase) return out;
  for (const k of EN_KEYS) {
    if (out.includes(k)) out = out.split(k).join(EN[k]);
  }
  return out;
}
function translateTextNode(node) {
  if (prefs.lang !== 'en' || !node.isConnected || !canTranslate(node)) return;
  if (node.__cccZh === undefined) node.__cccZh = node.nodeValue;
  const raw = node.__cccZh;
  if (!raw || !raw.trim()) return;
  const lead = raw.match(/^\s*/)[0];
  const tail = raw.match(/\s*$/)[0];
  const pe = node.parentElement;
  const allowPhrase = !!(pe && pe.closest(PHRASE_CONTEXT));
  const mapped = translated(raw.trim(), allowPhrase);
  if (mapped === raw.trim()) return;
  const next = lead + mapped + tail;
  modifying = true;
  node.nodeValue = next;
  node.__cccLast = next;
  modifying = false;
  if (!textSeq.includes(node)) textSeq.push(node);
}
function localizeTree(root) {
  if (prefs.lang !== 'en' || !root) return;
  if (root.nodeType === Node.TEXT_NODE) { translateTextNode(root); return; }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      return n.nodeValue && n.nodeValue.trim() && canTranslate(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  let n;
  while ((n = walker.nextNode())) translateTextNode(n);
}

function restoreChinese() {
  modifying = true;
  for (const n of textSeq) {
    if (n.isConnected && n.__cccZh !== undefined) {
      n.nodeValue = n.__cccZh;
      n.__cccLast = n.__cccZh;
    }
  }
  textSeq = [];
  modifying = false;
}

function startLanguageObserver() {
  if (observer) return;
  observer = new MutationObserver((mutations) => {
    if (prefs.lang !== 'en') return;
    for (const m of mutations) {
      if (m.type === 'characterData') {
        const n = m.target;
        if (n.nodeValue === n.__cccLast) continue;
        delete n.__cccZh;             // the app replaced the text itself
        translateTextNode(n);
      } else {
        for (const n of m.addedNodes) localizeTree(n);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  localizeTree(document.body);
}

function localizeNow() {
  if (prefs.lang === 'en') startLanguageObserver();
  else restoreChinese();
}

function themeIcon(kind) {
  if (kind === 'light') return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
  if (kind === 'dark') return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5 8.5 8.5 0 1 0 20.5 14.5Z"/></svg>';
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
}

function prefsMarkup() {
  const themes = [['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']];
  return `<div class="ui-pref-dialog${extraRenderer ? ' ui-pref-dialog-wide' : ''}" role="dialog" aria-modal="true" aria-label="${t('通用设置')}">
    <div class="ui-pref-head"><h3>${t('通用设置')}</h3><button class="ui-pref-close" type="button" aria-label="${t('关闭')}" title="${t('关闭')}">✕</button></div>
    <div class="ui-pref-section">${t('常规')}</div>
    <div class="ui-pref-box">
      <div class="ui-pref-row"><div class="ui-pref-label">${t('语言')}</div>
        <select id="ui-pref-lang" class="ui-pref-select" aria-label="${t('语言')}">
          <option value="zh" ${prefs.lang === 'zh' ? 'selected' : ''}>简体中文</option>
          <option value="en" ${prefs.lang === 'en' ? 'selected' : ''}>English (beta)</option>
        </select></div>
      <div class="ui-pref-hint ui-pref-langhint">${prefs.lang === 'en' ? EN['语言说明'] : 'English 覆盖主要导航、模块标题与常用按钮；详细说明文本和作品内容保持原文。'}</div>
      <div class="ui-pref-sep"></div>
      <div class="ui-pref-block"><div class="ui-pref-label">${t('外观')}</div>
        <div class="ui-theme-grid">${themes.map(([k, zh]) => `<button type="button" class="ui-theme-btn ${prefs.theme === k ? 'active' : ''}" data-theme-choice="${k}" aria-pressed="${prefs.theme === k}">${themeIcon(k)}<span>${t(zh)}</span></button>`).join('')}</div>
        <div class="ui-pref-hint">${prefs.theme === 'system' ? (prefs.lang === 'en' ? 'Currently follows the system setting.' : '当前跟随系统外观。') : ''}</div>
      </div>
      <div class="ui-pref-sep"></div>
      <div class="ui-pref-row"><div><div class="ui-pref-label">${t('字号大小')}</div><div class="ui-pref-hint">${t('仅影响界面显示的字号')}</div></div>
        <div class="ui-pref-fontwrap"><select id="ui-pref-font" class="ui-pref-select" aria-label="${t('字号大小')}">${FONT_SIZES.map(n => `<option value="${n}" ${n === prefs.fontSize ? 'selected' : ''}>${n}</option>`).join('')}</select><span>px</span></div>
      </div>
    </div>
    <div id="ui-pref-extra" class="ui-pref-extra"></div>
    <div class="ui-pref-foot"><span>${t('外观偏好自动保存在此浏览器；模型来源与引擎设置保存到本机')}</span><button type="button" class="btn small ghost" id="ui-pref-reset">${t('恢复默认')}</button></div>
  </div>`;
}

function bindDialog() {
  if (!dialog) return;
  dialog.querySelector('.ui-pref-close').onclick = closePrefs;
  dialog.querySelector('#ui-pref-lang').onchange = (e) => setUiPreferences({ lang: e.target.value });
  dialog.querySelectorAll('[data-theme-choice]').forEach(b => {
    b.onclick = () => setUiPreferences({ theme: b.dataset.themeChoice });
  });
  dialog.querySelector('#ui-pref-font').onchange = (e) => setUiPreferences({ fontSize: e.target.value });
  dialog.querySelector('#ui-pref-reset').onclick = () => {
    setUiPreferences({ lang: DEFAULTS.lang, theme: DEFAULTS.theme, fontSize: DEFAULTS.fontSize });
  };
}

function renderDialog() {
  if (!layer) return;
  layer.innerHTML = prefsMarkup();
  dialog = layer.firstElementChild;
  bindDialog();
  const extraHost = dialog.querySelector('#ui-pref-extra');
  if (extraHost && extraRenderer) {
    Promise.resolve()
      .then(() => extraRenderer(extraHost))
      .catch((e) => {
        if (!extraHost.isConnected) return;
        extraHost.textContent = '';
        const err = document.createElement('div');
        err.className = 'ui-pref-error';
        err.textContent = `读取扩展设置失败：${e?.message || e}`;
        extraHost.appendChild(err);
      });
  }
}

export function setUiPreferences(patch) {
  prefs = sanitize({ ...prefs, ...patch });
  persist();
  applyUiPrefs();
  if (prefs.lang === 'en') { localizeNow(); if (dialog) renderDialog(); }
  else { restoreChinese(); if (dialog) renderDialog(); }
  if (modalOpen) layer.classList.add('open');
}

function openPrefs() {
  if (!layer) return;
  modalOpen = true;
  renderDialog();
  layer.classList.add('open');
  layer.querySelector('.ui-pref-close')?.focus();
}
export function closePrefs() {
  if (!layer) return;
  modalOpen = false;
  layer.classList.remove('open');
  btn?.focus();
}

export function initUiPrefs() {
  if (document.getElementById('ui-pref-btn')) return;
  prefs = readPrefs();
  applyUiPrefs();
  btn = document.createElement('button');
  btn.id = 'ui-pref-btn';
  btn.type = 'button';
  btn.className = 'ui-pref-btn';
  btn.innerHTML = '<span class="ui-pref-gear" aria-hidden="true">⚙</span>';
  btn.title = t('通用设置');
  btn.setAttribute('aria-label', t('通用设置'));
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.onclick = openPrefs;
  document.body.appendChild(btn);
  layer = document.createElement('div');
  layer.id = 'ui-pref-layer';
  layer.className = 'ui-pref-layer';
  layer.addEventListener('click', (e) => { if (e.target === layer) closePrefs(); });
  document.body.appendChild(layer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modalOpen) closePrefs(); });
  media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener?.('change', () => {
    if (prefs.theme === 'system') {
      applyUiPrefs();
      if (dialog) renderDialog();
    }
  });
  localizeNow();
  applyUiPrefs();
}
