// Prompt editor with inline asset-preview chips.
//
// The group's `g.prompt` stays plain text (`<Picture 1>`, `<Video 1>`, ...).
// In the DOM each resolved tag is rendered as a contenteditable=false chip.
// Copy/cut always writes the raw tags back to the clipboard as text/plain.
import { mediaUrl } from '../components.js';

const TAG_RE = /<(Picture|Video|Audio)\s*(\d+)>/gi;
const editors = new WeakMap();   // group object -> editor root
const lastRanges = new WeakMap(); // group object -> last caret/selection Range
const KIND_LABEL = { image: 'Picture', video: 'Video', audio: 'Audio' };
const KIND_FOR_WORD = { picture: 'image', video: 'video', audio: 'audio' };

function resolveRef(g, kind, number) {
  const arr = (g.refs && g.refs[kind]) || [];
  const ref = arr[number - 1];
  if (!ref || ref.uploading || !(ref.path || ref.url)) return null;
  return ref;
}
function refUrl(kind, ref) {
  if (kind === 'audio') return '';
  const u = ref.prep_url || ref.url || '';
  if (u && String(u).startsWith('/')) return u;
  return mediaUrl(ref.prep_path || ref.path || u);
}
function chipFor(g, rawTag, word, number) {
  const kind = KIND_FOR_WORD[String(word).toLowerCase()];
  if (!kind) return null;
  const ref = resolveRef(g, kind, Number(number));
  if (!ref) return null;
  const chip = document.createElement('span');
  chip.className = `prompt-chip prompt-chip-${kind}`;
  chip.contentEditable = 'false';
  chip.dataset.tag = rawTag;
  chip.title = `${rawTag} · 复制时输出原始标签`;
  let thumb;
  if (kind === 'audio') {
    thumb = document.createElement('span');
    thumb.className = 'prompt-chip-audio';
    thumb.textContent = '♫';
  } else if (kind === 'video') {
    thumb = document.createElement('video');
    thumb.muted = true;
    thumb.playsInline = true;
    thumb.preload = 'metadata';
    thumb.src = refUrl(kind, ref) + '#t=0.2';
  } else {
    thumb = document.createElement('img');
    thumb.src = refUrl(kind, ref);
    thumb.alt = '';
  }
  const label = document.createElement('span');
  label.className = 'prompt-chip-tag';
  label.textContent = rawTag;
  chip.append(thumb, label);
  return chip;
}
function serialize(node) {
  let out = '';
  function walk(n) {
    if (n.nodeType === 3) { out += n.nodeValue.replace(/\u00a0/g, ' '); return; }
    if (n.nodeType !== 1 && n.nodeType !== 11) return;
    if (n.nodeType === 1) {
      if (n.classList && n.classList.contains('prompt-chip')) { out += n.dataset.tag || ''; return; }
      if (n.tagName === 'BR') { out += '\n'; return; }
      const block = n.tagName === 'DIV' || n.tagName === 'P' || n.tagName === 'LI';
      if (block && out && !out.endsWith('\n')) out += '\n';
      for (const c of n.childNodes) walk(c);
      if (block && !n.childNodes.length) out += '\n';
      return;
    }
    for (const c of n.childNodes) walk(c);
  }
  walk(node);
  return out.replace(/\r\n?/g, '\n');
}
function fragmentFor(g, raw) {
  const frag = document.createDocumentFragment();
  let last = 0, m;
  const re = new RegExp(TAG_RE.source, 'gi');
  while ((m = re.exec(raw))) {
    if (m.index > last) frag.append(document.createTextNode(raw.slice(last, m.index)));
    const chip = chipFor(g, m[0], m[1], m[2]);
    frag.append(chip || document.createTextNode(m[0]));
    last = re.lastIndex;
  }
  if (last < raw.length) frag.append(document.createTextNode(raw.slice(last)));
  return frag;
}
function rawOffset(root, range) {
  const pre = document.createRange();
  pre.selectNodeContents(root);
  pre.setEnd(range.startContainer, range.startOffset);
  return serialize(pre.cloneContents()).length;
}
function caretByRawOffset(root, offset) {
  let remaining = Math.max(0, offset), placed = false;
  const range = document.createRange();
  function walk(node) {
    if (placed) return;
    if (node.nodeType === 3) {
      if (remaining <= node.nodeValue.length) { range.setStart(node, remaining); placed = true; }
      else remaining -= node.nodeValue.length;
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.classList && node.classList.contains('prompt-chip')) {
      const len = (node.dataset.tag || '').length;
      if (remaining <= len) { range.setStartAfter(node); range.collapse(true); placed = true; }
      else remaining -= len;
      return;
    }
    for (const c of [...node.childNodes]) walk(c);
  }
  walk(root);
  if (!placed) { range.selectNodeContents(root); range.collapse(false); }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return range.cloneRange();
}
function currentRangeIn(root) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  return root.contains(r.commonAncestorContainer) ? r : null;
}
function rememberRange(g, root) {
  const r = currentRangeIn(root);
  if (r) lastRanges.set(g, r.cloneRange());
}
function convertTextTags(root, g) {
  const live = currentRangeIn(root);
  const rawPos = live ? rawOffset(root, live) : null;
  const nodes = [];
  (function collect(n) {
    for (const c of [...n.childNodes]) {
      if (c.nodeType === 3) nodes.push(c);
      else if (c.nodeType === 1 && !c.classList.contains('prompt-chip')) collect(c);
    }
  })(root);
  let changed = false;
  for (const tn of nodes) {
    const text = tn.nodeValue;
    const re = new RegExp(TAG_RE.source, 'gi');
    let m, last = 0, frag = null;
    while ((m = re.exec(text))) {
      const chip = chipFor(g, m[0], m[1], m[2]);
      if (!chip) continue;
      if (!frag) frag = document.createDocumentFragment();
      if (m.index > last) frag.append(document.createTextNode(text.slice(last, m.index)));
      frag.append(chip);
      last = re.lastIndex;
      changed = true;
    }
    if (!frag) continue;
    if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
    tn.parentNode.replaceChild(frag, tn);
  }
  if (changed && rawPos !== null) {
    const r = caretByRawOffset(root, rawPos);
    lastRanges.set(g, r);
  }
  return changed;
}
function commit(root, g, onChange) {
  g.prompt = serialize(root);
  if (onChange) onChange(g.prompt);
}
function saveSelection(g, root) { rememberRange(g, root); }

function insertText(root, g, text, onChange) {
  let range = currentRangeIn(root);
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
  } else range = range.cloneRange();
  range.deleteContents();
  const node = document.createTextNode(String(text).replace(/\r\n?/g, '\n'));
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  g.prompt = serialize(root);
  convertTextTags(root, g);
  commit(root, g, onChange);
  rememberRange(g, root);
}

function render(root, g, raw) {
  root.replaceChildren(fragmentFor(g, raw || ''));
  lastRanges.delete(g);
}

export function createPromptEditor(g, { placeholder = '', onChange = null } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'prompt-editor-wrap';
  const root = document.createElement('div');
  root.className = 'prompt-editor';
  root.contentEditable = 'true';
  root.spellcheck = false;
  root.setAttribute('role', 'textbox');
  root.setAttribute('aria-multiline', 'true');
  root.setAttribute('aria-label', '提示词（素材标签显示为预览，复制时输出原始标签）');
  root.dataset.placeholder = placeholder;
  root._promptGroup = g;   // used by the single document selectionchange listener
  wrap.appendChild(root);
  editors.set(g, root);
  g.prompt ||= '';
  render(root, g, g.prompt);

  let composing = false;
  const afterEdit = () => {
    g.prompt = serialize(root);
    if (!composing) convertTextTags(root, g);
    commit(root, g, onChange);
    rememberRange(g, root);
  };
  root.addEventListener('compositionstart', () => { composing = true; });
  root.addEventListener('compositionend', () => {
    composing = false;
    afterEdit();
  });
  root.addEventListener('input', (e) => {
    if (e.isComposing || composing) { commit(root, g, onChange); return; }
    afterEdit();
  });
  root.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      insertText(root, g, '\n', onChange);
    }
  });
  root.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    insertText(root, g, text, onChange);
  });
  root.addEventListener('copy', (e) => {
    const r = currentRangeIn(root);
    const raw = r ? serialize(r.cloneContents()) : (g.prompt || '');
    e.preventDefault();
    e.clipboardData.setData('text/plain', raw);
  });
  root.addEventListener('cut', (e) => {
    const r = currentRangeIn(root);
    if (!r) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', serialize(r.cloneContents()));
    r.deleteContents();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r.cloneRange());
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    afterEdit();
  });
  for (const ev of ['focus', 'blur', 'mouseup', 'keyup']) {
    root.addEventListener(ev, () => saveSelection(g, root));
  }
  return wrap;
}

/** Re-render an existing editor from g.prompt, resolving any newly uploaded assets. */
export function refreshPromptEditor(g) {
  const root = editors.get(g);
  if (!root) return 0;
  render(root, g, g.prompt || '');
  return root.querySelectorAll('.prompt-chip').length;
}

export function syncPromptEditor(g) {
  const root = editors.get(g);
  if (!root) return g.prompt || '';
  g.prompt = serialize(root);
  return g.prompt;
}

/** Insert `<Picture n>` / `<Video n>` / `<Audio n>` at the last prompt caret. */
export function insertPromptAsset(g, kind, number) {
  const root = editors.get(g);
  const word = KIND_LABEL[kind];
  if (!root || !word || !resolveRef(g, kind, number)) return false;
  root.focus({ preventScroll: true });
  let range = lastRanges.get(g);
  if (!range || !root.contains(range.commonAncestorContainer)) {
    range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
  } else range = range.cloneRange();
  const tag = `<${word} ${number}>`;
  const chip = chipFor(g, tag, word, number);
  if (!chip) return false;
  range.deleteContents();
  range.insertNode(chip);
  const space = document.createTextNode(' ');
  chip.parentNode.insertBefore(space, chip.nextSibling);
  const after = document.createRange();
  after.setStartAfter(space);
  after.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(after);
  g.prompt = serialize(root);
  lastRanges.set(g, after.cloneRange());
  const ev = new Event('input', { bubbles: true });
  root.dispatchEvent(ev);
  return true;
}

// Track caret even after the user clicks a "material name" button outside the editor.
if (typeof document !== 'undefined') {
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const node = sel.anchorNode;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const root = el && el.closest && el.closest('.prompt-editor');
    const g = root && root._promptGroup;
    if (g) lastRanges.set(g, sel.getRangeAt(0).cloneRange());
  });
}
