// Shared UI helpers: toasts, modal, small DOM utils.

export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function toast(msg, kind = 'info', ms = 3800) {
  const box = document.getElementById('toasts');
  const t = el(`<div class="toast ${kind}"></div>`);
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

export function openModal(contentNode) {
  const root = document.getElementById('modal-root');
  root.innerHTML = '';
  const wrap = el('<div class="modal"></div>');
  wrap.appendChild(contentNode);
  root.appendChild(wrap);
  root.classList.add('open');
  root.onclick = (e) => { if (e.target === root) closeModal(); };
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  root.classList.remove('open');
  root.innerHTML = '';
}

export function fmtBytes(n) {
  if (n < 0) return '—';
  if (n > 1 << 30) return (n / (1 << 30)).toFixed(1) + ' GB';
  if (n > 1 << 20) return (n / (1 << 20)).toFixed(0) + ' MB';
  return (n / 1024).toFixed(0) + ' KB';
}

export function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtDur(s) {
  if (!s) return '';
  const m = Math.floor(s / 60), sec = Math.round(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

// frames <-> seconds at 24fps with tela's 17k+5 snapping
export const FPS = 24;
export function snapFrames(frames) {
  if (frames <= 1) return 1;
  const k = Math.max(1, Math.ceil((frames - 5) / 17));
  return 17 * k + 5;
}
export function framesToSeconds(frames) { return frames / FPS; }
export function secondsToFrames(sec) { return snapFrames(Math.round(sec * FPS)); }


/** Absolute workspace file path -> web URL (/media for outputs, /pmedia for projects). */
export function mediaUrl(p) {
  if (!p) return '';
  const norm = String(p).replace(/\\/g, '/');
  let i = norm.indexOf('/outputs/');
  if (i >= 0) return '/media/' + norm.slice(i + '/outputs/'.length);
  i = norm.indexOf('/projects/');
  if (i >= 0) return '/pmedia/' + norm.slice(i + '/projects/'.length);
  return '/media/uploads/' + norm.split('/').pop();
}

export function download(url, name) {
  const a = document.createElement('a');
  a.href = url; a.download = name || '';
  document.body.appendChild(a); a.click(); a.remove();
}

// ---------------------------------------------- 调度器预设 → knots sigma 序列
// tela 没有命名调度器（ComfyUI 的 beta57/simple/karras 等），等价物是 knots：
// 一条严格递减、值域 [0,1]、以 0 结尾的 sigma 序列。这里把命名调度换算成 knots。

function _lgamma(z) {  // Lanczos 近似（Numerical Recipes gammln, g=5）
  const p = [76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let x = z, y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += p[j] / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}

function _betacf(a, b, x) {  // 不完全 β 函数连分式（Numerical Recipes betacf）
  const MAXIT = 200, EPS = 3e-12, FPMIN = 1e-300;
  let qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

function _betaCdf(x, a, b) {  // 正则化不完全 β 函数 I_x(a,b)
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(_lgamma(a + b) - _lgamma(a) - _lgamma(b)
    + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2)
    ? bt * _betacf(a, b, x) / a
    : 1 - bt * _betacf(b, a, 1 - x) / b;
}

function _betaQuantile(t, a, b) {  // 二分求 Beta 分布分位数
  let lo = 0, hi = 1;
  for (let k = 0; k < 80; k++) {
    const mid = (lo + hi) / 2;
    if (_betaCdf(mid, a, b) < t) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * 调度器预设 → knots CSV（n 步 → n+1 个 sigma，末尾 0）。
 * 返回 null 表示 preset 为空（用引擎默认 shift 曲线）。
 * 支持: 'simple'(均匀) | 'karras'(ρ=7) | 'exponential'(指数) | 'beta57' | 'beta'
 *       | 'h3_progressive_v2'(固定 15 步的 H3 V2 渐进曲线)
 */
export function computeKnots(preset, steps, shift = '12/3') {
  if (!preset) return null;
  const shiftValue = parseFloat(String(shift || '12/3').split('/')[0]);
  const videoShift = Number.isFinite(shiftValue) && shiftValue > 0 ? shiftValue : 12;
  // Cobijada 精炼模型在 TelaCanvas 0.0.7 的实测预设（15 步、16 个节点）。
  // 固定返回完整曲线，不能按步骤数缩放；调用方会用节点数-1 覆盖 steps。
  if (preset === 'h3_progressive_v2') {
    return '1,0.99,0.975,0.95,0.915,0.87,0.81,0.735,0.645,0.545,0.435,0.325,0.22,0.13,0.055,0';
  }
  const n = Math.max(2, Math.min(90, parseInt(steps) || 6));
  let roundDigits = 4;
  const r4 = (v) => +v.toFixed(roundDigits);
  const flowSigma = (t, s = videoShift) => s * t / (1 + (s - 1) * t);
  const arr = [];
  if (preset === 'simple') {
    // ComfyUI simple_scheduler: sample the shifted model_sampling grid at
    // indices len-1-floor(i * len / n) (1000 grid points for H3).
    for (let i = 0; i < n; i++) {
      const t = (1000 - Math.floor(i * 1000 / n)) / 1000;
      arr.push(r4(flowSigma(t)));
    }
    arr.push(0);
  } else if (preset === 'simple_shift6') {
    // ComfyUI simple_scheduler with fixed video shift=6 (not current Shift).
    // For n=8 this is exactly the shared 8-step curve (rounded to 6 digits).
    roundDigits = 6;
    for (let i = 0; i < n; i++) {
      const t = (1000 - Math.floor(i * 1000 / n)) / 1000;
      arr.push(r4(flowSigma(t, 6)));
    }
    arr.push(0);
  } else if (preset === 'karras') {
    // ComfyUI passes model_sampling.sigma_min/sigma_max (after SigmaShift).
    const rho = 7, smin = flowSigma(0.001), smax = 1;
    for (let i = 0; i < n; i++) {
      const t = i / Math.max(1, n - 1);
      arr.push(r4(Math.pow(Math.pow(smax, 1 / rho)
        + t * (Math.pow(smin, 1 / rho) - Math.pow(smax, 1 / rho)), rho)));
    }
    arr.push(0);
  } else if (preset === 'exponential') {
    const smin = flowSigma(0.001), smax = 1;
    for (let i = 0; i < n; i++) {
      const t = i / Math.max(1, n - 1);
      arr.push(r4(Math.exp(Math.log(smax) + t * (Math.log(smin) - Math.log(smax)))));
    }
    arr.push(0);
  } else if (preset === 'beta57') {
    // ComfyUI / RES4LYF 的 beta57 是 beta_scheduler(alpha=0.5, beta=0.7)，
    // 但它跑在 MiniMaxH3SigmaShift 处理后的 model_sampling 1000 格网格上：
    // miniMaxH3SigmaShift 设置 shift_video=12（或当前 Shift 的视频值），
    // beta_scheduler 再对 beta.ppf(1-i/n) × 999 取整，从 shift 后的 sigmas 取值。
    // 直接使用未 shift 的 beta 分位数会显著偏低，导致 Ccc 与 ComfyUI 完全不同。
    for (let i = 0; i < n; i++) {
      const q = Math.min(1, Math.max(0, _betaQuantile(1 - i / n, 0.5, 0.7)));
      const idx = Math.round(q * 999);
      const t = (idx + 1) / 1000;
      arr.push(r4(flowSigma(t)));
    }
    arr.push(0);
  } else if (preset === 'beta') {
    // ComfyUI beta scheduler: alpha=beta=0.6 on the shifted 1000-point grid.
    for (let i = 0; i < n; i++) {
      const q = Math.min(1, Math.max(0, _betaQuantile(1 - i / n, 0.6, 0.6)));
      const idx = Math.round(q * 999);
      const t = (idx + 1) / 1000;
      arr.push(r4(flowSigma(t)));
    }
    arr.push(0);
  } else {
    return null;
  }
  // 安全：强制严格递减、末尾 0（引擎硬约束）
  const out = [];
  let prev = 1.001;
  for (const v of arr) {
    const vv = Math.min(prev - 0.0005, v);
    out.push(r4(vv));
    prev = vv;
  }
  out[out.length - 1] = 0;
  return out.join(',');
}

/**
 * Wire HTML5 drag-to-reorder on `.ref-chip[data-idx]` elements inside `container`.
 * On drop, mutates `arr` to the new order and calls `onDone()` (re-render + save).
 * Displayed <Picture n> indices are derived from array order by the caller,
 * so renumbering happens automatically.
 */
export function wireRefDrag(container, arr, onDone) {
  let dragIdx = null;
  container.querySelectorAll('.ref-chip[data-idx]').forEach(chip => {
    const idx = parseInt(chip.dataset.idx);
    if (isNaN(idx)) return;
    chip.draggable = true;
    chip.title = (chip.title ? chip.title + ' · ' : '') + '可拖动排序';
    chip.addEventListener('dragstart', (e) => {
      dragIdx = idx;
      chip.style.opacity = '0.4';
      try { e.dataTransfer.setData('text/plain', String(idx)); } catch { /* */ }
    });
    chip.addEventListener('dragend', () => { chip.style.opacity = ''; });
    chip.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (dragIdx !== null && dragIdx !== idx) chip.style.borderColor = 'var(--acc2)';
    });
    chip.addEventListener('dragleave', () => { chip.style.borderColor = ''; });
    chip.addEventListener('drop', (e) => {
      e.preventDefault();
      chip.style.borderColor = '';
      if (dragIdx === null || dragIdx === idx) { dragIdx = null; return; }
      const [m] = arr.splice(dragIdx, 1);
      arr.splice(idx, 0, m);
      dragIdx = null;
      onDone();
    });
  });
}

/**
 * Optimistic upload bookkeeping: push an "uploading" placeholder immediately,
 * replace it with the real entry when done, remove on failure.
 * Returns the placeholder object.
 */
export function pushUploadingRef(arr, file) {
  const item = { uploading: true, name: file.name, _tok: 'u' + Date.now() + Math.random().toString(36).slice(2) };
  arr.push(item);
  return item;
}

export function finishUploadingRef(arr, tok, patch) {
  const i = arr.findIndex(x => x._tok === tok);
  if (i >= 0) {
    if (patch) arr[i] = { ...patch };
    else arr.splice(i, 1);
    return i;
  }
  if (patch) { arr.push({ ...patch }); return arr.length - 1; }
  return -1;
}
