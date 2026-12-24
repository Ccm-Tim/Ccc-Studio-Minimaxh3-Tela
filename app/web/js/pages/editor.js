// 剪辑台: clip list (from gallery or uploads) -> trim / transition / color match -> merge job.
import { api } from '../api.js?v=5';
import * as store from '../store.js?v=5';
import { el, toast, mediaUrl } from '../components.js?v=5';

let clips = [];   // {path, name, duration, trim_start, trim_end, color_match, transition_in, transition_seconds, probe}

export function addClip(path, name) {
  if (clips.some(c => c.path === path)) return;
  clips.push({
    path, name: name || path.split('/').pop(),
    trim_start: 0, trim_end: null,
    color_match: true, transition_in: 'fade', transition_seconds: 0.4,
    probe: null,
  });
  render(document.getElementById('page-editor'));
  // async probe duration
  api.probeVideo(path).then(p => {
    const c = clips.find(c => c.path === path);
    if (c) { c.probe = p; render(document.getElementById('page-editor')); }
  }).catch(() => { });
}

async function probeAll() {
  for (const c of clips) {
    try { c.probe = await api.probeVideo(c.path); } catch { c.probe = null; }
    render(document.getElementById('page-editor'));
  }
}

function clipRow(c, i) {
  const d = c.probe?.duration || 0;
  const row = el(`<div class="card">
    <div class="row">
      <span class="idx" style="font-weight:700;color:var(--acc);width:34px">#${i + 1}</span>
      <video class="small-vid" style="width:150px;height:84px" src="${mediaUrl(c.path)}#t=0.5" preload="metadata"></video>
      <div class="col grow">
        <div class="muted" style="word-break:break-all">${c.name} · ${d.toFixed(2)}s</div>
        <div class="grid3" style="margin-top:6px">
          <div><label>入点 (s)</label><input type="number" step="0.1" min="0" value="${c.trim_start}"></div>
          <div><label>出点 (s, 空=结尾)</label><input type="number" step="0.1" min="0" value="${c.trim_end ?? ''}"></div>
          <div><label>与上段过渡</label><select>
            ${['fade|交叉淡化', 'dissolve|溶解', 'fadeblack|黑场', 'fadewhite|白场', 'wipeleft|左擦除', 'slideleft|左滑入', 'smoothleft|平滑左', 'radial|径向', 'none|硬切'].map(o => {
    const [v, t] = o.split('|');
    return `<option value="${v}" ${c.transition_in === v ? 'selected' : ''}>${t}</option>`;
  }).join('')}
          </select></div>
        </div>
        <div class="row" style="margin-top:6px">
          <div style="width:130px"><label>过渡时长 (s)</label><input type="number" step="0.1" min="0" max="2" value="${c.transition_seconds}"></div>
          <label style="display:flex;gap:6px;align-items:center;margin-top:14px"><input type="checkbox" ${c.color_match ? 'checked' : ''}> 颜色匹配到第 1 段</label>
          <div class="grow"></div>
          <button class="btn small ghost danger rm">移除</button>
        </div>
      </div>
    </div>
  </div>`);
  const [tin, tout] = row.querySelectorAll('input[type=number]');
  tin.onchange = () => { c.trim_start = parseFloat(tin.value) || 0; };
  tout.onchange = () => { c.trim_end = tout.value === '' ? null : parseFloat(tout.value); };
  row.querySelector('select').onchange = (e) => { c.transition_in = e.target.value; };
  const tsel = row.querySelectorAll('input[type=number]')[2];
  tsel.onchange = () => { c.transition_seconds = parseFloat(tsel.value) || 0; };
  row.querySelector('input[type=checkbox]').onchange = (e) => { c.color_match = e.target.checked; };
  row.querySelector('.rm').onclick = () => { clips = clips.filter(x => x !== c); render(document.getElementById('page-editor')); };
  return row;
}

export async function render(page) {
  page.innerHTML = '';
  page.appendChild(el('<h2>剪辑台 — 拼接 · 过渡 · 调色</h2>'));

  const bar = el(`<div class="row" style="margin-bottom:12px">
    <button class="btn ghost addlib">＋ 从作品库添加</button>
    <button class="btn ghost addup">＋ 上传视频</button>
    <div class="grow"></div>
    <span class="muted">过渡作用于每段与其前一段之间；颜色匹配以第 1 段为基准</span>
  </div>`);
  bar.querySelector('.addlib').onclick = () => showLibraryPicker();
  bar.querySelector('.addup').onclick = () => {
    const input = el('<input type="file" accept="video/*">');
    input.onchange = async () => {
      if (!input.files[0]) return;
      const up = await api.upload(input.files[0]);
      addClip(up.path, up.name);
    };
    input.click();
  };
  page.appendChild(bar);

  const list = el('<div class="col"></div>');
  if (!clips.length) list.appendChild(el('<div class="card muted">还没有素材：从「任务队列 → 作品库」点「送剪辑台」，或点上方「上传视频」。从工作台「独立渲染」出的段落也在这里合成。</div>'));
  clips.forEach((c, i) => list.appendChild(clipRow(c, i)));
  page.appendChild(list);

  // merge settings + action
  const cfg = store.get('config');
  const edit = cfg?.edit || {};
  const foot = el(`<div class="card col" style="margin-top:14px">
    <div class="grid3">
      <div><label>颜色匹配模式</label><select id="cm-mode">
        <option value="base" ${(edit.color_match_mode || 'base') === 'base' ? 'selected' : ''}>基准段全片（第1段）</option>
        <option value="seam" ${edit.color_match_mode === 'seam' ? 'selected' : ''}>🔗 接缝（每段对上一段结尾）</option>
      </select></div>
      <div><label>颜色匹配强度</label><input id="cm-strength" type="number" min="0" max="1" step="0.05" value="${edit.color_match_strength ?? 0.6}"></div>
      <div><label>保护开头帧数 (不调色)</label><input id="cm-protect" type="number" min="0" max="120" value="${edit.color_protect_frames ?? 12}"></div>
      <div><label>输出帧率</label><input id="cm-fps" type="number" value="${edit.fps ?? 24}"></div>
    </div>
    <div class="row" style="margin-top:10px">
      <span class="muted grow">${clips.length ? `共 ${clips.length} 段，预计成片 ≈ ${estimate()}s` : ''}</span>
      <button class="btn ok merge">🎬 合并导出</button>
    </div>
  </div>`);
  foot.querySelector('.merge').onclick = async () => {
    if (clips.length < 2) { toast('至少需要两段素材', 'warn'); return; }
    const strength = parseFloat(foot.querySelector('#cm-strength').value) || 0.6;
    const protect = parseInt(foot.querySelector('#cm-protect').value) || 0;
    const mode = foot.querySelector('#cm-mode')?.value || 'base';
    try {
      const j = await api.createJob({
        type: 'merge', title: `合并 ${clips.length} 段`,
        params: {
          clips: clips.map(c => ({
            path: c.path, trim_start: c.trim_start, trim_end: c.trim_end,
            color_match: c.color_match, transition_in: c.transition_in,
            transition_seconds: c.transition_seconds,
          })),
          edit: { color_match_strength: strength, color_protect_frames: protect,
                  color_match_mode: mode },
        },
      });
      toast('合并任务已排队', 'ok');
      store.refreshJobs();
      document.querySelector('.nav-btn[data-page="queue"]')?.click();
    } catch (e) { toast(e.message, 'err'); }
  };
  page.appendChild(foot);

  window.__editor_add ||= addClip;
  if (clips.length && clips.some(c => !c.probe)) probeAll();
}

function estimate() {
  let total = 0;
  clips.forEach((c, i) => {
    const d = (c.probe?.duration || 0) - c.trim_start - (c.trim_end ? (c.probe?.duration || 0) - c.trim_end : 0);
    const td = (i > 0 && c.transition_in !== 'none') ? Math.min(c.transition_seconds, Math.max(0.2, d - 0.2)) : 0;
    total += Math.max(0.2, d) - td;
  });
  return total.toFixed(1);
}

function showLibraryPicker() {
  api.jobs().then(jobs => {
    const done = jobs.filter(j => j.status === 'done' && j.output_path?.endsWith('.mp4'));
    const box = el(`<div class="col" style="width:680px"><h3>从作品库选择（点缩略图添加）</h3>
      <div class="gallery" style="max-height:62vh;overflow:auto;grid-template-columns:repeat(auto-fill,minmax(190px,1fr))"></div></div>`);
    const grid = box.querySelector('.gallery');
    if (!done.length) grid.appendChild(el('<div class="muted">作品库为空</div>'));
    done.forEach(j => {
      const url = `${mediaUrl(j.output_path)}`;
      const it = el(`<div class="g-item" style="cursor:pointer">
        <video src="${url}#t=0.5" preload="metadata" muted style="width:100%;height:104px;object-fit:cover;display:block;background:#000"></video>
        <div class="g-body">
          <div class="g-title">${j.title}</div>
          <div class="muted" style="word-break:break-all">${j.output_path.split('/').pop()}</div>
        </div>
      </div>`);
      it.onmouseenter = () => { try { it.querySelector('video').play(); } catch { /* */ } };
      it.onmouseleave = () => { const v = it.querySelector('video'); try { v.pause(); v.currentTime = 0.5; } catch { /* */ } };
      it.onclick = () => { addClip(j.output_path, j.title); window.__closeModal?.(); };
      grid.appendChild(it);
    });
    window.__openModal?.(box);
  });
}
