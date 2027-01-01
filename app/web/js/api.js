// Thin fetch wrappers around the backend REST API.

async function req(method, url, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(url, opts);
  if (!r.ok) {
    let msg = `${r.status}`;
    try {
      const j = await r.json();
      msg = j.detail || j.error?.message || JSON.stringify(j).slice(0, 300);
    } catch { /* plain text */ }
    throw new Error(msg);
  }
  return r.json();
}

export const api = {
  getStatus: () => req('GET', '/api/status'),
  getConfig: () => req('GET', '/api/config'),
  setConfig: (patch) => req('POST', '/api/config', patch),
  getOutputNaming: () => req('GET', '/api/output-naming'),
  setOutputNaming: (patch) => req('POST', '/api/output-naming', patch),
getModels: () => req('GET', '/api/models'),
refmods: () => req('GET', '/api/refmods'),
  modelRecipes: () => req('GET', '/api/models/pull'),
  quantizeOptions: () => req('GET', '/api/models/quantize'),
  pullVerify: (body) => req('POST', '/api/models/pull/verify', body),
  pullFetch: (body) => req('POST', '/api/models/pull/fetch', body),
  pullTask: (id) => req('GET', `/api/models/pull/task/${id}`),
  pullCancel: (id) => req('POST', '/api/models/pull/cancel', { id }),
  upscaleModels: () => req('GET', '/api/upscale/models'),
  doctor: () => req('POST', '/api/system/doctor'),
  cleanupRam: () => req('POST', '/api/system/cleanup', {}),
  engineLog: (n = 8000) => req('GET', `/api/engine/log?n=${n}`),

  engineStart: () => req('POST', '/api/engine/start'),
  engineStop: () => req('POST', '/api/engine/stop'),
  serviceStop: () => req('POST', '/api/service/stop'),
  engineFree: () => req('POST', '/api/engine/free'),
  engineRestart: (patch) => req('POST', '/api/engine/restart', patch),
  engineProfile: () => req('GET', '/api/engine/profile'),

  projects: () => req('GET', '/api/projects'),
  createProject: (body) => req('POST', '/api/projects', body),
  getProject: (id) => req('GET', `/api/projects/${id}`),
  saveProject: (id, patch) => req('POST', `/api/projects/${id}`, patch),
  deleteProject: (id) => req('DELETE', `/api/projects/${id}`),
  renderChain: (id) => req('POST', `/api/projects/${id}/render_chain`),
  projectMerged: (id) => req('GET', `/api/projects/${id}/merged`),
  projectWorks: (id) => req('GET', `/api/projects/${id}/works`),
  latents: (id) => req('GET', `/api/projects/${id}/latents`),
  requests: (id) => req('GET', `/api/projects/${id}/requests`),
  images: (id) => req('GET', `/api/projects/${id}/images`),

  jobs: () => req('GET', '/api/jobs'),
  createJob: (body) => req('POST', '/api/jobs', body),
  getJob: (id) => req('GET', `/api/jobs/${id}`),
  cancelJob: (id) => req('DELETE', `/api/jobs/${id}`),
  retryJob: (id) => req('POST', `/api/jobs/${id}/retry`),
  deleteRecord: (id, alsoFile = false) => req('DELETE', `/api/jobs/${id}/record?also_file=${alsoFile}`),
  clearFinished: () => req('POST', '/api/jobs/clear_finished'),
  library: () => req('GET', '/api/library'),

  probeVideo: (path, fps) => req('GET', `/api/probe_video?path=${encodeURIComponent(path)}${fps ? `&fps=${encodeURIComponent(fps)}` : ''}`),
  convertImage: (body) => req('POST', '/api/convert_image', body),
  clipDerive: (body) => req('POST', '/api/clip_derive', body),
  clipAdjust: (body) => req('POST', '/api/clip_adjust', body),
  telaFromInspect: (path) => req('POST', '/api/tela_from/inspect', { path }),
  prepareRef: (body) => req('POST', '/api/prepare_ref', body),
  pickVideoFile: (initialDir = '', projectId = '') => req('POST', '/api/dialog/open_file', { initial_dir: initialDir, project_id: projectId }),
  openFolder: (path, create = false) => req('POST', '/api/open_folder', { path, create }),
  openProjectFolder: (pid, kind) => req('POST', '/api/open_folder', { project_asset: [pid, kind] }),

  async upload(file, projectId = '', refKind = '') {
    const fd = new FormData();
    fd.append('file', file);
    if (projectId) fd.append('project_id', projectId);
    if (refKind) fd.append('ref_kind', refKind);
    const r = await fetch('/api/upload', { method: 'POST', body: fd });
    if (!r.ok) throw new Error(`upload failed ${r.status}`);
    return r.json();
  },

  async importProject(file) {
    const fd = new FormData();
    fd.append('file', file);
    const r = await fetch('/api/projects_import', { method: 'POST', body: fd });
    if (!r.ok) {
      let msg = `import failed ${r.status}`;
      try { msg = (await r.json()).detail || msg; } catch { /* plain */ }
      throw new Error(msg);
    }
    return r.json();
  },
};

// EventSource helper for job progress (auto-reconnects natively).
export function jobEvents(jobId, onData) {
  const es = new EventSource(`/api/jobs/${jobId}/events`);
  es.onmessage = (e) => {
    try { onData(JSON.parse(e.data)); } catch { /* ignore */ }
  };
  return es;
}
