// 任务队列 + 作品库: live preview, progress, cancel/retry, gallery with replay params.
import { api, jobEvents } from '../api.js?v=5';
import * as store from '../store.js?v=5';
import { el, toast, fmtTime, download, mediaUrl } from '../components.js?v=5';

const liveStreams = new Map();   // job_id -> EventSource

async function confirmDelete(job) {
  const hasFile = !!job.output_path;
  if (!hasFile) {
    if (!confirm(`删除记录「${job.title}」？`)) return;
  } else {
    const box = el(`<div class="col"><h3>删除「${job.title}」</h3>
      <div class="col" style="gap:8px">
        <button class="btn ghost" id="dm-rec">仅删除记录（保留视频文件）</button>
        <button class="btn danger" id="dm-both">删除记录并删除视频文件</button>
        <button class="btn ghost" id="dm-cancel">取消</button>
      </div></div>`);
    box.querySelector('#dm-cancel').onclick = () => window.__closeModal?.();
    box.querySelector('#dm-rec').onclick = () => { window.__closeModal?.(); doDelete(job, false); };
    box.querySelector('#dm-both').onclick = () => { window.__closeModal?.(); doDelete(job, true); };
    window.__openModal?.(box);
    return;
  }
  doDelete(job, false);
}

async function doDelete(job, alsoFile) {
  try {
    const r = await api.deleteRecord(job.id, alsoFile);
    if (!r.ok) { toast(r.error || '删除失败', 'err'); return; }
    toast(alsoFile ? '记录和文件已删除' : '记录已删除', 'ok');
    store.refreshJobs();
    render(document.getElementById('page-queue'));
  } catch (e) { toast(`删除失败: ${e.message}`, 'err'); }
}

function statusChip(st) {
  return `<span class="status-chip st-${st}">${
    { queued: '排队中', running: '渲染中', done: '完成', failed: '失败', cancelled: '已取消', postprocess: '后处理' }[st] || st}</span>`;
}

function livePreview(jobId, img) {
  if (liveStreams.has(jobId)) return;
  const es = jobEvents(jobId, (ev) => {
    if (ev.progress !== undefined) {
      const bar = img.closest('.queue-item')?.querySelector('.progress > div');
      if (bar) bar.style.width = `${Math.round(ev.progress * 100)}%`;
    }
    if (ev.preview_available) {
      img.src = `/api/jobs/${jobId}/preview?t=${Date.now()}`;
    }
    if (['done', 'failed', 'cancelled', 'deleted'].includes(ev.status)) {
      es.close(); liveStreams.delete(jobId);
      store.refreshJobs();
    }
  });
  liveStreams.set(jobId, es);
}

function durText(job) {
  const now = Date.now() / 1000;
  const s = (job.ended_at && job.started_at) ? (job.ended_at - job.started_at)
    : (job.started_at && ['running', 'postprocess'].includes(job.status)) ? (now - job.started_at)
    : null;
  if (s === null || s < 0) return '';
  const txt = s >= 60 ? `${Math.floor(s / 60)}分${String(Math.round(s % 60)).padStart(2, '0')}秒` : `${s.toFixed(1)}秒`;
  const live = ['running', 'postprocess'].includes(job.status) && !job.ended_at ? '…' : '';
  return `⏱ ${txt}${live}`;
}

function jobRow(job) {
  const row = el(`<div class="queue-item">
    <img class="q-preview" src="${job.type === 'merge' || job.type === 'upscale' ? '' : '/media/segments/' + job.id + '.mp4'}" onerror="this.style.visibility='hidden'">
    <div>
      <div class="row"><b style="font-size:13px">${job.title || job.id}</b> ${statusChip(job.status)} <span class="muted">${durText(job)}</span> <span class="muted">${fmtTime(job.created_at)}</span></div>
      <div class="progress" style="margin-top:6px"><div style="width:${Math.round((job.progress || 0) * 100)}%"></div></div>
      <div class="muted" style="margin-top:4px">${job.stage || ''} ${job.error ? '· ⚠ ' + job.error.slice(0, 120) : ''}</div>
    </div>
    <div class="muted" style="font-size:11px;word-break:break-all">${job.output_path ? job.output_path.split('/').pop() : ''}</div>
    <div class="row" style="gap:6px;flex-wrap:wrap">
      ${job.status === 'running' || job.status === 'queued' ? '<button class="btn small warn cancel">取消</button>' : ''}
      ${['failed', 'cancelled'].includes(job.status) ? '<button class="btn small retry">重试</button>' : ''}
      ${job.output_path ? `<button class="btn small ghost play">播放</button><button class="btn small ghost dl">下载</button><button class="btn small ghost folder" title="打开所在文件夹">📂</button>` : ''}
      ${['done', 'failed', 'cancelled'].includes(job.status) ? '<button class="btn small ghost danger del" title="删除记录">🗑</button>' : ''}
    </div>
  </div>`);
  const preview = row.querySelector('.q-preview');
  if (['queued', 'running'].includes(job.status)) {
    preview.style.visibility = 'visible';
    preview.src = '';  // live preview replaces it
    if (job.status === 'running') {
      const ph = el('<div class="q-preview" style="display:flex;align-items:center;justify-content:center">…</div>');
      preview.replaceWith(ph);
      liveStreams.get(job.id) || (function () {
        const img = document.createElement('img');
        img.className = 'q-preview';
        img.title = '实时预览';
        ph.replaceWith(img);
        img.src = `/api/jobs/${job.id}/preview?t=${Date.now()}`;
        img.onerror = () => { img.src = ''; };
        livePreview(job.id, img);
      })();
    }
  }
  row.querySelector('.cancel')?.addEventListener('click', async () => {
    try { await api.cancelJob(job.id); toast('已取消', 'ok'); store.refreshJobs(); }
    catch (e) { toast(e.message, 'err'); }
  });
  row.querySelector('.retry')?.addEventListener('click', async () => {
    try { await api.retryJob(job.id); toast('已重新排队', 'ok'); store.refreshJobs(); }
    catch (e) { toast(e.message, 'err'); }
  });
  row.querySelector('.play')?.addEventListener('click', () => {
    const url = `${mediaUrl(job.output_path)}`;
    const v = el(`<div class="col"><h3>${job.title}</h3><video class="small-vid" src="${url}" controls autoplay></video></div>`);
    window.__openModal?.(v);
  });
  row.querySelector('.dl')?.addEventListener('click', () =>
    download(`${mediaUrl(job.output_path)}`, job.output_path.split('/').pop()));
  row.querySelector('.folder')?.addEventListener('click', async () => {
    try { await api.openFolder(job.output_path); }
    catch (e) { toast(`打开失败: ${e.message}`, 'err'); }
  });
  row.querySelector('.del')?.addEventListener('click', () => confirmDelete(job));
  return row;
}

export async function render(page) {
  page.innerHTML = '';
  const jobs = store.get('jobs') || [];
  const deletable = jobs.filter(j => ['done', 'failed', 'cancelled'].includes(j.status)).length;
  const head = el(`<div class="row" style="margin-bottom:10px"><h2 class="grow">任务队列</h2>
    ${deletable ? '<button class="btn small ghost" id="q-clear">🧹 清空已完成/失败记录</button>' : ''}</div>`);
  head.querySelector('#q-clear')?.addEventListener('click', async () => {
    if (!confirm(`清空 ${deletable} 条已完成/失败记录？（不会删除已生成的视频文件）`)) return;
    try {
      const r = await api.clearFinished();
      toast(`已清除 ${r.removed} 条记录`, 'ok');
      store.refreshJobs();
      render(page);
    } catch (e) { toast(e.message, 'err'); }
  });
  page.appendChild(head);
  const box = el('<div></div>');
  if (!jobs.length) box.appendChild(el('<div class="card muted">暂无任务 — 去「分镜工作台」提交渲染</div>'));
  jobs.forEach(j => box.appendChild(jobRow(j)));
  page.appendChild(box);

  // gallery (done jobs)
  const done = jobs.filter(j => j.status === 'done' && j.output_path);
  if (done.length) {
    page.appendChild(el('<h2 style="margin-top:20px">作品库</h2>'));
    const g = el('<div class="gallery"></div>');
    for (const j of done) {
      const url = `${mediaUrl(j.output_path)}`;
      const isImg = j.type === 'image' || url.endsWith('.png');
      const it = el(`<div class="g-item">
        ${isImg ? `<img src="${url}" style="width:100%;height:130px;object-fit:cover;display:block">` : `<video src="${url}#t=0.5" preload="metadata"></video>`}
        <div class="g-body">
          <div class="g-title">${j.title}</div>
          <div class="muted">${j.type} · ${fmtTime(j.ended_at)} · <span style="color:var(--ok)">${durText(j)}</span></div>
          <div class="row" style="margin-top:6px;gap:6px">
            <button class="btn small ghost ed">送剪辑台</button>
            ${isImg ? '' : '<button class="btn small ghost up">超分</button>'}
            <button class="btn small ghost replay">复现参数</button>
            <button class="btn small ghost fd" title="打开所在文件夹">📂</button>
          </div>
        </div>
      </div>`);
      it.querySelector('.ed').onclick = () => {
        window.__editor_add?.(j.output_path);
        document.querySelector('.nav-btn[data-page="editor"]')?.click();
        toast('已加入剪辑台', 'ok');
      };
      it.querySelector('.up').onclick = async () => {
        try {
          await api.createJob({ type: 'upscale', params: { src: j.output_path, upscaler: 'relayvsr' } });
          toast('超分任务已排队 (relayvsr x2)', 'ok');
          store.refreshJobs();
        } catch (e) { toast(e.message, 'err'); }
      };
      it.querySelector('.replay').onclick = () => {
        const v = el(`<div class="col"><h3>任务参数（可复制复现）</h3><pre class="log">${JSON.stringify(j.params, null, 2)}</pre></div>`);
        window.__openModal?.(v);
      };
      it.querySelector('.fd').onclick = async () => {
        try { await api.openFolder(j.output_path); }
        catch (e) { toast(`打开失败: ${e.message}`, 'err'); }
      };
      g.appendChild(it);
    }
    page.appendChild(g);
  }
}
