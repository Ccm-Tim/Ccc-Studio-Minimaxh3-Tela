// App bootstrap: topbar wiring, router, page lifecycle.
import { api } from './api.js?v=5';
import * as store from './store.js?v=5';
import { toast, openModal, closeModal } from './components.js?v=5';
import { render as renderStudio } from './pages/studio.js?v=5';
import { render as renderImage } from './pages/image.js?v=5';
import { render as renderWorkbench } from './pages/workbench.js?v=5';
import { render as renderQueue } from './pages/queue.js?v=5';
import { render as renderEditor } from './pages/editor.js?v=5';
import { render as renderCompare } from './pages/compare.js?v=5';
import { render as renderSettings } from './pages/settings.js?v=5';
import { initUiPrefs } from './ui_prefs.js?v=5';

initUiPrefs();

// modal access for pages
window.__openModal = openModal;
window.__closeModal = closeModal;

const pages = {
  studio: renderStudio,
  image: renderImage,
  workbench: renderWorkbench,
  queue: renderQueue,
  editor: renderEditor,
  compare: renderCompare,
  settings: renderSettings,
};

function navigate(name) {
  store.set('route', name);
  document.querySelectorAll('.nav-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.page === name));
  document.querySelectorAll('.page').forEach(p =>
    p.classList.toggle('active', p.id === `page-${name}`));
  pages[name]?.(document.getElementById(`page-${name}`));
}

// ---- topbar status rendering
store.on('status', (s) => {
  const eng = document.getElementById('engine-badge');
  const gpu = document.getElementById('gpu-badge');
  const q = document.getElementById('queue-badge');
  const btn = document.getElementById('btn-engine');
  if (!s) return;
  if (s.running && s.ready) {
    eng.textContent = '引擎就绪';
    eng.className = 'badge on';
    btn.textContent = '重启引擎';
  } else if (s.running) {
    eng.textContent = '引擎加载中…';
    eng.className = 'badge busy';
    btn.textContent = '加载中…';
    btn.disabled = true;
  } else {
    eng.textContent = '引擎离线';
    eng.className = 'badge off';
    btn.textContent = '启动引擎';
  }
  const g = s.gpu;
  gpu.textContent = g ? `${g.name} · ${g.vram_free_mb}/${g.vram_total_mb}MB` : 'GPU —';
  gpu.className = 'badge dim';
  const qc = s.queue || {};
  const active = (qc.queued || 0) + (qc.running || 0);
  q.textContent = `队列 ${active}`;
  q.className = `badge ${active ? 'busy' : 'dim'}`;
  store.refreshJobs();
});

store.on('jobs', (jobs) => {
  const s = store.get('status');
  if (!s) return;
  const qc = { queued: jobs.filter(j => j.status === 'queued').length,
               running: jobs.filter(j => j.status === 'running').length };
  document.getElementById('queue-badge').textContent = `队列 ${qc.queued + qc.running}`;
});

// ---- buttons
document.getElementById('btn-engine').onclick = async () => {
  const s = store.get('status');
  if (s?.running && !s.ready) { toast('引擎正在加载权重，请稍候…'); return; }
  try {
    if (s?.running) {
      await api.engineStop();
      toast('引擎已停止', 'ok');
    } else {
      toast('引擎启动中（首次需加载权重，数分钟）…', 'info', 8000);
      // non-blocking: badge state is driven by status polling
      api.engineStart().then((r) => {
        toast(r.started ? '引擎已就绪' : `启动失败: ${String(r.error || '').slice(0, 160)}`, r.started ? 'ok' : 'err', 6000);
        store.refreshStatus();
      }).catch((e) => toast(`启动请求失败: ${e.message}`, 'err'));
      return;
    }
    store.refreshStatus();
  } catch (e) { toast(`操作失败: ${e.message}`, 'err'); }
};

document.getElementById('btn-free').onclick = async () => {
  try {
    const r = await api.engineFree();
    toast(r.ok ? '显存已释放（权重已卸载）' : '释放失败（引擎可能未运行）', r.ok ? 'ok' : 'warn');
    store.refreshStatus();
  } catch (e) { toast(`失败: ${e.message}`, 'err'); }
};

// 🧹 释放内存：引擎权重卸载 + GC + 工作集修剪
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
    store.refreshStatus();
  } catch (e) { toast(`清理失败: ${e.message}`, 'err'); }
  btn.disabled = false;
  btn.textContent = '🧹 释放内存';
};

// ---- nav
document.querySelectorAll('.nav-btn').forEach(b =>
  b.addEventListener('click', () => navigate(b.dataset.page)));

// ---- perf strip polling (system + GPU)
function updatePerfStrip(m) {
  const set = (id, v) => { const elx = document.getElementById(id); if (elx) elx.querySelector('b').textContent = v; };
  if (!m) return;
  set('pf-cpu', (m.cpu_percent ?? 0) + '%');
  set('pf-ram', (m.ram_percent ?? 0) + '%');
  const vp = m.vram_total_mb ? Math.round(100 * (m.vram_used_mb || 0) / m.vram_total_mb) : 0;
  set('pf-vram', vp + '%');
  set('pf-temp', (m.gpu_temp ?? 0) + '°C');
}

async function pollMetrics() {
  try { updatePerfStrip(await (await fetch('/api/metrics')).json()); } catch { /* */ }
}

// ---- boot
store.startPolling(4000);
pollMetrics();
setInterval(pollMetrics, 3000);
navigate('studio');
setInterval(() => { if (store.get('route') === 'queue') renderQueue(document.getElementById('page-queue')); }, 3000);
