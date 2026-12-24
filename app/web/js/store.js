// Tiny central store with pub/sub — keeps pages in sync (status bar, queue badge).
import { api } from './api.js?v=5';

const state = {
  status: null,        // /api/status snapshot
  config: null,        // /api/config
  models: null,        // /api/models scan
  jobs: [],            // recent jobs
  activeJobId: null,   // job currently rendering (for live preview)
  route: 'workbench',
};

const subs = new Map();  // key -> Set<fn>

export function on(key, fn) {
  if (!subs.has(key)) subs.set(key, new Set());
  subs.get(key).add(fn);
  if (state[key] !== null && state[key] !== undefined) {
    try { fn(state[key]); } catch { /* listener errors are their own */ }
  }
  return () => subs.get(key)?.delete(fn);
}

function emit(key) {
  subs.get(key)?.forEach(fn => { try { fn(state[key]); } catch { /* */ } });
}

export function get(key) { return state[key]; }
export function set(key, value) { state[key] = value; emit(key); }

// ---- periodic status polling (engine badge / vram / queue count)
let timer = null;
export async function refreshStatus() {
  try {
    const s = await api.getStatus();
    set('status', s);
  } catch { /* backend down */ }
}

export function startPolling(intervalMs = 4000) {
  if (timer) return;
  refreshStatus();
  timer = setInterval(refreshStatus, intervalMs);
}

export async function refreshJobs() {
  try {
    const jobs = await api.jobs();
    set('jobs', jobs);
    const active = jobs.find(j => j.status === 'running');
    set('activeJobId', active ? active.id : null);
  } catch { /* */ }
}

export async function refreshConfig() {
  try { set('config', await api.getConfig()); } catch { /* */ }
}

export async function refreshModels() {
  try { set('models', await api.getModels()); } catch { /* */ }
}
