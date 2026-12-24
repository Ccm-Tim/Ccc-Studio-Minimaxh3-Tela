// 超分对比: pick a clip, run relayvsr/seedvr2, A/B slider + synchronized players.
import { api } from '../api.js?v=5';
import * as store from '../store.js?v=5';
import { el, toast, mediaUrl } from '../components.js?v=5';

let pair = { a: null, b: null, nameA: '原始', nameB: '超分' };

export async function render(page) {
  page.innerHTML = '';
  page.appendChild(el('<h2>超分对比 — RelayVSR / SeedVR2</h2>'));

  const sel = el(`<div class="card col" style="margin-bottom:14px">
    <div class="row">
      <div class="grow"><label>选择成片（作品库）</label><select id="cmp-src"></select></div>
      <div style="width:170px"><label>超分引擎</label><select id="cmp-engine">
        <option value="relayvsr">RelayVSR x2</option>
        <option value="relayvsr-x4">RelayVSR x4</option>
        <option value="seedvr2">SeedVR2 3B</option>
        <option value="seedvr2-7b">SeedVR2 7B</option>
      </select></div>
      <div style="width:200px"><label>修饰符（可选）</label><input id="cmp-mod" placeholder=":detail=0.5 或 :color-fix=lab"></div>
      <button class="btn ok" style="align-self:flex-end" id="cmp-run">🔬 开始超分</button>
    </div>
    <div class="row" style="margin-top:8px">
      <div class="grow"><label>或输入本机任意视频的完整路径（优先于上方下拉）</label><input id="cmp-localpath" placeholder="例如 D:/videos/my_clip.mp4"></div>
    </div>
  </div>`);
  page.appendChild(sel);

  const select = sel.querySelector('#cmp-src');
  const localInput = sel.querySelector('#cmp-localpath');
  const jobs = store.get('jobs') || [];
  const done = jobs.filter(j => j.status === 'done' && j.output_path?.endsWith('.mp4'));
  if (!done.length) select.appendChild(el('<option>作品库为空 — 先渲染一段</option>'));
  done.forEach(j => {
    const o = el(`<option value="${j.output_path}">${j.title} (${j.output_path.split('/').pop()})</option>`);
    select.appendChild(o);
  });
  // auto pair: if selected clip has an upscaled sibling, load it
  select.onchange = () => autoPair(select.value);

  sel.querySelector('#cmp-run').onclick = async () => {
    const localPath = localInput.value.trim();
    const src = localPath || select.value;
    if (!src) { toast('请选择成片或填写视频路径', 'warn'); return; }
    const mod = sel.querySelector('#cmp-mod').value.trim();
    const engine = sel.querySelector('#cmp-engine').value;
    try {
      await api.createJob({ type: 'upscale', params: { src, upscaler: engine + mod } });
      toast('超分任务已排队（GPU 空闲时自动执行）', 'ok');
      store.refreshJobs();
    } catch (e) { toast(e.message, 'err'); }
  };

  // pair viewer
  if (pair.a && pair.b) {
    page.appendChild(buildCompare(pair));
  } else if (pair.a) {
    page.appendChild(el('<div class="card muted">选择一个已超分的成片作为 B 侧，或先点「开始超分」。</div>'));
  } else {
    page.appendChild(el('<div class="card muted">流程：选择成片 → 开始超分 → 完成后成对加载对比。也可直接从下方「已完成的超分对」选择。</div>'));
  }

  // list of done upscale jobs for quick pairing
  const ups = jobs.filter(j => j.type === 'upscale' && j.status === 'done' && j.output_path);
  if (ups.length) {
    page.appendChild(el('<h3 style="margin-top:16px">已完成的超分</h3>'));
    const box = el('<div></div>');
    ups.forEach(j => {
      const src = j.params?.src;
      const it = el(`<div class="proj-item">A: ${src?.split('/').pop()} ⇄ B: ${j.output_path.split('/').pop()} <span class="muted">对比 →</span></div>`);
      it.onclick = () => { pair = { a: src, b: j.output_path, nameA: '原始', nameB: '超分' }; render(page); };
      box.appendChild(it);
    });
    page.appendChild(box);
  }

  function autoPair(src) {
    const up = ups.find(j => j.params?.src === src);
    if (up) { pair = { a: src, b: up.output_path, nameA: '原始', nameB: '超分' }; render(page); }
  }
}

function buildCompare(pair) {
  const urlA = `${mediaUrl(pair.a)}`;
  const urlB = `${mediaUrl(pair.b)}`;
  const wrap = el(`<div class="card col">
    <div class="row"><b>A ${pair.nameA}</b><span class="muted grow">⇄ 拖动滑杆对比</span><b>B ${pair.nameB}</b></div>
    <div class="cmp-wrap" id="cmp-wrap">
      <video id="cmp-a" src="${urlA}" loop muted playsinline></video>
      <div class="cmp-handle" id="cmp-handle" style="left:50%"></div>
      <div class="cmp-label" style="left:10px">A</div>
      <div class="cmp-label" style="right:10px">B</div>
      <video id="cmp-b" src="${urlB}" loop muted playsinline style="position:absolute;inset:0;width:100%;object-fit:cover;overflow:hidden"></video>
    </div>
    <div class="row">
      <button class="btn small ghost" id="cmp-play">▶ 同步播放</button>
      <span class="muted">A/B 同尺寸显示；B 为超分结果，细节放大观察</span>
    </div>
  </div>`);

  const wrapDiv = wrap.querySelector('.cmp-wrap');
  const va = wrap.querySelector('#cmp-a');
  const vb = wrap.querySelectorAll('video')[1];
  const handle = wrap.querySelector('.cmp-handle');

  // B shown as right-side clipped overlay
  function setSplit(pct) {
    pct = Math.max(0, Math.min(100, pct));
    handle.style.left = `${pct}%`;
    vb.style.clipPath = `inset(0 0 0 ${pct}%)`;
    vb.style.width = '100%';
  }
  setSplit(50);

  let dragging = false;
  wrapDiv.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const rect = wrapDiv.getBoundingClientRect();
    setSplit(((e.clientX - rect.left) / rect.width) * 100);
  });
  handle.addEventListener('mousedown', () => dragging = true);
  window.addEventListener('mouseup', () => dragging = false);
  wrapDiv.addEventListener('click', (e) => {
    if (e.target === va) {
      const rect = wrapDiv.getBoundingClientRect();
      setSplit(((e.clientX - rect.left) / rect.width) * 100);
    }
  });

  wrap.querySelector('#cmp-play').onclick = () => {
    if (va.paused) { va.currentTime = 0; vb.currentTime = 0; va.play(); vb.play(); }
    else { va.pause(); vb.pause(); }
  };
  va.addEventListener('seeked', () => { vb.currentTime = va.currentTime; });
  return wrap;
}
