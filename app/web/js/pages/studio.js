// 🎬 视频生成工作室 — 单镜头完整工作台
// 参考素材分区上传：图片参考×9 / 视频参考×3 / 音频参考×3（官方上限，总数≤12）
// 画面锚定（中间帧 AddGuide）：独立窗口，上传图 + 指定出现帧位
// 首帧/尾帧、提示词、参数、一键生成
import { api } from '../api.js?v=5';
import * as store from '../store.js?v=5';
import { el, toast, snapFrames, framesToSeconds, secondsToFrames, mediaUrl, computeKnots,
         wireRefDrag, pushUploadingRef, finishUploadingRef } from '../components.js?v=6';

const LIMITS = { image: 9, video: 3, audio: 3 };

const DRAFT_KEY = 'tela_studio_draft_v1';

function saveDraft() {
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(state)); } catch { /* */ }
}
// 只在页面首次渲染时恢复一次草稿；render() 会被上传/交互反复调用，
// 旧版每次 render 都 Object.assign 旧草稿 → 刚上传的锚定图/首尾帧被回写抹掉
// （用户点上传"没反应"的根因）。
let _draftLoaded = false;
function loadDraft() {
  if (_draftLoaded) return;
  _draftLoaded = true;
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (d && typeof d === 'object') Object.assign(state, d);
  } catch { /* corrupted draft ignored */ }
}

const state = {
  prompt: '', prompt_neg: '',
  refs: { image: [], video: [], audio: [] },   // {path, url, name, mp?, trim_start?, trim_end?, fps?, prep_path?, prep_url?}
  pins: [],                                    // {path, url, pin:int} 中间帧锚定
  first_frame: '', last_frame: '',
  frames: 73, ratio: '16:9', mp: 0.8, customSize: '', seed: -1,
  audio_mode: 'generate',
  sampler: 'lcm', steps: 4, shift: '12/3', cfg: 1.0,
  sched_preset: '',
  keyframe_until: 0,
  checkpoint: '',                              // 本单主模型（空=设置页默认）
  // advanced (per-request)
  spark: '', spark_topk: '', step_cache: '', knots: '',
  ref_tokens: '', ref_cache: '', facefix: false, preview: 'auto',
  // control / remake / inpaint
  remake: '', controlnet: false, control: '',
  canvas: '', mask: '', denoise: 0.75,
};

const RATIOS = { '自适应': null, '21:9': 21 / 9, '16:9': 16 / 9, '4:3': 4 / 3, '1:1': 1, '3:4': 3 / 4, '9:16': 9 / 16 };
const MP_LADDER = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.92, 1.0, 1.2, 1.5, 2.0];
const SAMPLERS = ['lcm', 'euler', 'piflow', 'res_2s', 'euler_ancestral', 'res_multistep',
  'dpmpp_2m', 'dpmpp_2m_sde', 'er_sde', 'dpmpp_3m_sde'];
const REF_MP_OPTS = ['', 'match', 'max', '0.23mp', '0.4mp', '0.6mp', '0.92mp'];

function computeSize() {
  const ratio = RATIOS[state.ratio];
  if (ratio === null || ratio === undefined) return `${state.mp}mp`;   // tela native auto-aspect
  let h = Math.sqrt((state.mp * 1e6) / ratio);
  let w = h * ratio;
  const snap = (v) => Math.max(320, Math.round(v / 32) * 32);
  return `${snap(w)}x${snap(h)}`;
}

function effSize() {
  return state.customSize.trim() || computeSize();
}

export function resetState() {
  state.prompt = ''; state.prompt_neg = '';
  state.refs = { image: [], video: [], audio: [] };
  state.pins = []; state.first_frame = ''; state.last_frame = '';
  state.frames = 73; state.seed = -1; state.keyframe_until = 0;
  saveDraft();
}

function totalRefs() { return state.refs.image.length + state.refs.video.length + state.refs.audio.length; }

// -------------------------------------------------------- ref card lists
function refSection(kind, label, hint, tag) {
  const box = el(`<div class="col" style="gap:6px">
    <label>${label} <span class="muted">(${state.refs[kind].length}/${LIMITS[kind]}) · ${hint}</span></label>
    <div class="reflist row" style="flex-wrap:wrap;gap:6px"></div>
  </div>`);
  const list = box.querySelector('.reflist');
  state.refs[kind].forEach((r, i) => {
    if (r.uploading) {
      const chip = el(`<div class="ref-chip" data-idx="${i}" style="opacity:.55"><span class="spin"></span>
        <span class="muted">上传中… ${r.name || ''}</span></div>`);
      list.appendChild(chip);
      return;
    }
    const thumb = kind === 'audio' ? '🎵'
      : kind === 'video'
        ? `<video src="${(r.prep_url || r.url)}#t=0.5" preload="metadata" muted style="width:52px;height:30px;object-fit:cover;border-radius:4px;background:#000;cursor:pointer" title="点击预览"></video>`
        : `<img src="${r.url}">`;
    const badges = [];
    if (r.mp) badges.push(r.mp);
    if (r.trim_start !== undefined && r.trim_start !== null) badges.push(`${r.trim_start}s~${r.trim_end ?? '末尾'}s`);
    if (r.fps) badges.push(`${r.fps}fps`);
    const chip = el(`<div class="ref-chip" data-idx="${i}" title="拖动可调整顺序，影响 <${tag} n> 编号">
      ${thumb}
      <span class="muted">&lt;${tag} ${i + 1}&gt;</span>
      ${badges.length ? `<span class="pin" style="color:var(--acc)">${badges.join(' · ')}</span>` : ''}
      <span class="cfgbtn" title="参考设置（分辨率/截取）" style="cursor:pointer;padding:0 2px">⚙</span>
      <span class="rm" title="移除">✕</span>
    </div>`);
    const v = chip.querySelector('video');
    if (v) {
      v.onclick = () => {
        window.__openModal?.(el(`<div class="col"><h3>参考预览</h3><video class="small-vid" src="${r.prep_url || r.url}" controls autoplay></video></div>`));
      };
    }
    chip.querySelector('.cfgbtn').onclick = () => refSettings(r, kind);
    chip.querySelector('.rm').onclick = () => {
      state.refs[kind].splice(i, 1);
      render(document.getElementById('page-studio'));
    };
    list.appendChild(chip);
  });
  wireRefDrag(list, state.refs[kind], () => render(document.getElementById('page-studio')));
  const dz = el(`<div class="dropzone" style="padding:6px 12px">＋ 上传${label.replace('参考', '')}</div>`);
  const input = el('<input type="file">');
  input.accept = kind === 'image' ? 'image/*' : kind === 'video' ? 'video/*' : 'audio/*';
  input.onchange = async () => {
    if (!input.files[0]) return;
    if (state.refs[kind].length >= LIMITS[kind]) { toast(`${label}最多 ${LIMITS[kind]} 个`, 'warn'); return; }
    if (totalRefs() >= 12) { toast('官方限制：混合文件总数 ≤ 12 个', 'warn'); return; }
    const ph = pushUploadingRef(state.refs[kind], input.files[0]);
    render(document.getElementById('page-studio'));
    try {
      const up = await api.upload(input.files[0]);
      finishUploadingRef(state.refs[kind], ph._tok, { path: up.path, url: up.url, name: up.name });
    } catch (e) {
      finishUploadingRef(state.refs[kind], ph._tok, null);
      toast(`上传失败: ${e.message}`, 'err');
    }
    saveDraft();
    render(document.getElementById('page-studio'));
  };
  dz.onclick = () => input.click();
  dz.appendChild(input);
  list.appendChild(dz);
  return box;
}

// per-ref settings modal: mp cap for image/video, trim+fps for video, trim for audio
function refSettings(r, kind) {
  const box = el(`<div class="col"><h3>参考设置</h3><div class="col" style="gap:10px"></div>
    <div class="row" style="margin-top:12px"><span class="muted grow" id="rs-msg"></span><button class="btn ok save">应用</button></div></div>`);
  const col = box.querySelector('.col');

  if (kind !== 'audio') {
    const mp = el(`<div><label>参考分辨率上限（决定参考被编码的精度，默认自适应）</label>
      <select>${REF_MP_OPTS.map(v => `<option value="${v}" ${(r.mp || '') === v ? 'selected' : ''}>${v || 'match（自适应到画布）'}</option>`).join('')}</select></div>`);
    mp.querySelector('select').onchange = (e) => { r.mp = e.target.value; };
    col.appendChild(mp);
  }
  if (kind !== 'image') {
    const st = el(`<div class="grid2">
      <div><label>起始秒（留空=从头）</label><input type="number" step="0.1" min="0" id="rs-start" value="${r.trim_start ?? ''}"></div>
      <div><label>结束秒（留空=到结尾）</label><input type="number" step="0.1" min="0" id="rs-end" value="${r.trim_end ?? ''}"></div>
    </div>`);
    col.appendChild(st);
    if (kind === 'video') {
      const fpsRow = el(`<div><label>帧率（tela 引导视频建议 24）</label><input type="number" id="rs-fps" placeholder="24" value="${r.fps ?? ''}"></div>`);
      col.appendChild(fpsRow);
    }
  }
  col.appendChild(el(`<div class="muted">截取/改帧率会在应用时于后台转码生成一份处理后的参考文件（不修改你的原文件）。</div>`));

  box.querySelector('.save').onclick = async () => {
    const start = box.querySelector('#rs-start')?.value;
    const end = box.querySelector('#rs-end')?.value;
    const fps = box.querySelector('#rs-fps')?.value;
    r.trim_start = start === '' || start === undefined ? null : Math.max(0, parseFloat(start));
    r.trim_end = end === '' || end === undefined ? null : parseFloat(end);
    if (kind === 'video') r.fps = fps === '' || fps === undefined ? null : parseFloat(fps);
    const needsPrep = (kind !== 'image') &&
      ((r.trim_start && r.trim_start > 0) || r.trim_end || (kind === 'video' && r.fps && r.fps !== 24));
    if (needsPrep) {
      const msg = box.querySelector('#rs-msg');
      msg.textContent = '处理中…';
      try {
        const up = await api.prepareRef({
          path: r.path, kind, start: r.trim_start, end: r.trim_end,
          fps: kind === 'video' ? r.fps : null,
        });
        r.prep_path = up.path; r.prep_url = up.url;
        msg.textContent = '';
      } catch (e) { msg.textContent = `处理失败: ${e.message}`; return; }
    } else {
      r.prep_path = null; r.prep_url = null;
    }
    window.__closeModal?.();
    render(document.getElementById('page-studio'));
  };
  window.__openModal?.(box);
}

// -------------------------------------------------------- anchor (pins)
function anchorSection() {
  const box = el(`<div class="card col" style="border-color:var(--warn)">
    <h3 style="color:var(--warn)">📌 画面锚定（中间帧）</h3>
    <div class="muted">上传图片并指定"第几帧出现该画面"（AddGuide 式）。锚定图与上方图片参考相互独立：锚定图在指定帧硬性出现，其余帧自然演化。需帧数≥5。</div>
    <div class="row" style="flex-wrap:wrap;gap:8px;margin-top:8px"></div>
  </div>`);
  const row = box.querySelector('.row');
  state.pins.forEach((p, i) => {
    const chip = el(`<div class="ref-chip" style="border-color:var(--warn)">
      <img src="${p.url}">
      <span class="pin">@帧${p.pin}</span>
      <span class="rm" title="移除">✕</span>
    </div>`);
    chip.querySelector('img').onclick = () => {
      const v = prompt('指定出现帧号（0=第一帧）:', p.pin);
      if (v === null) return;
      p.pin = Math.max(0, parseInt(v) || 0);
      render(document.getElementById('page-studio'));
    };
    chip.querySelector('.rm').onclick = () => { state.pins.splice(i, 1); render(document.getElementById('page-studio')); };
    row.appendChild(chip);
  });
  const dz = el('<div class="dropzone" style="padding:6px 12px;border-color:var(--warn)">＋ 上传锚定图（点图设帧位）</div>');
  const input = el('<input type="file" accept="image/*">');
  input.onchange = async () => {
    if (!input.files[0]) return;
    if (state.pins.length >= 8) { toast('锚定图最多 8 张（帧位不可重复）', 'warn'); return; }
    try {
      const up = await api.upload(input.files[0]);
      state.pins.push({ path: up.path, url: up.url, pin: 0 });
      saveDraft();
    } catch (e) { toast(`上传失败: ${e.message}`, 'err'); }
    render(document.getElementById('page-studio'));
  };
  dz.onclick = () => input.click();
  dz.appendChild(input);
  row.appendChild(dz);
  return box;
}

// -------------------------------------------------------- first/last
function singleFileDrop(field, label, accept = 'video/*') {
  const wrap = el('<div><label></label></div>');
  wrap.querySelector('label').textContent = label;
  if (state[field]) {
    const p = state[field];
    const web = mediaUrl(p);
    const isImg = /\.(png|jpe?g|webp)$/i.test(p);
    const isVid = /\.(mp4|mov|mkv|webm|m4v)$/i.test(p);
    const thumb = isImg ? `<img src="${web}" style="width:46px;height:30px">`
      : isVid ? `<video src="${web}#t=0.5" preload="metadata" muted style="width:52px;height:30px;object-fit:cover;border-radius:4px;background:#000"></video>`
      : '🎬';
    const chip = el(`<div class="ref-chip">${thumb}<span class="rm">✕</span></div>`);
    chip.querySelector('.rm').onclick = () => { state[field] = ''; saveDraft(); render(document.getElementById('page-studio')); };
    wrap.appendChild(chip);
  }
  const dz = el('<div class="dropzone" style="padding:6px 12px">＋ 上传</div>');
  const input = el(`<input type="file" accept="${accept}">`);
  input.onchange = async () => {
    if (!input.files[0]) return;
    try {
      const up = await api.upload(input.files[0]);
      state[field] = up.path;
      saveDraft();
    } catch (e) { toast(`上传失败: ${e.message}`, 'err'); }
    render(document.getElementById('page-studio'));
  };
  dz.onclick = () => input.click();
  dz.appendChild(input);
  wrap.appendChild(dz);
  return wrap;
}

function controlSection() {
  const box = el(`<details class="card col" style="border-color:var(--acc2)"><summary style="cursor:pointer;color:var(--acc2)">🎮 控制 / 换人 / 局部重绘（官方 Remake · ControlNet · Inpaint）</summary>
    <div class="col" style="margin-top:10px;gap:10px"></div></details>`);
  const body = box.querySelector('.col');
  body.appendChild(el('<div class="muted">① Viggle Remake 换人：上传"原视频"，配合图片参考放新角色（建议设置页选 remade/viggle 相关模型时效果最佳）。② ControlNet：上传控制视频/图（姿态/深度/线稿）控制运动。③ 局部重绘：画布 + 遮罩，仅重绘遮罩区域。</div>'));

  const g1 = el('<div class="grid2"></div>');
  g1.appendChild(singleFileDrop('remake', 'Remake 原视频（换人模式）', 'video/*'));
  g1.appendChild(singleFileDrop('control', 'ControlNet 控制视频/图', 'video/*,image/*'));
  body.appendChild(g1);
  const cnRow = el(`<div class="row"><label style="margin:0"><input type="checkbox" ${state.controlnet ? 'checked' : ''}> 启用 ControlNet（Fun-Union 模型，需在设置页确认已装）</label></div>`);
  cnRow.querySelector('input').onchange = (e) => { state.controlnet = e.target.checked; };
  body.appendChild(cnRow);

  const g2 = el('<div class="grid3"></div>');
  g2.appendChild(singleFileDrop('canvas', '重绘画布（图/视频）', 'video/*,image/*'));
  g2.appendChild(singleFileDrop('mask', '遮罩 mask', 'image/*'));
  const den = el(`<div><label>重绘强度 denoise</label><input type="number" step="0.05" min="0" max="1" value="${state.denoise}"></div>`);
  den.querySelector('input').onchange = (e) => { state.denoise = parseFloat(e.target.value) || 0.75; };
  g2.appendChild(den);
  body.appendChild(g2);
  return box;
}

function frameDrop(field, label) {
  const wrap = el('<div><label></label></div>');
  wrap.querySelector('label').textContent = label;
  if (state[field]) {
    // state 存磁盘 path（提交给引擎用），显示走 mediaUrl 换算
    const chip = el(`<div class="ref-chip"><img src="${mediaUrl(state[field])}" style="width:46px;height:30px"><span class="rm">✕</span></div>`);
    chip.querySelector('.rm').onclick = () => { state[field] = ''; saveDraft(); render(document.getElementById('page-studio')); };
    wrap.appendChild(chip);
  }
  const dz = el('<div class="dropzone" style="padding:6px 12px">＋ 上传</div>');
  const input = el('<input type="file" accept="image/*">');
  input.onchange = async () => {
    if (!input.files[0]) return;
    try {
      const up = await api.upload(input.files[0]);
      state[field] = up.path;
      saveDraft();
    } catch (e) { toast(`上传失败: ${e.message}`, 'err'); }
    render(document.getElementById('page-studio'));
  };
  dz.onclick = () => input.click();
  dz.appendChild(input);
  wrap.appendChild(dz);
  return wrap;
}

// -------------------------------------------------------- page render
let _draftTimer = null;

function scheduleDraft() {
  clearTimeout(_draftTimer);
  _draftTimer = setTimeout(saveDraft, 800);
}

export async function render(page) {
  loadDraft();
  if (!_draftTimer) {
    setInterval(scheduleDraft, 3000);
    window.addEventListener('beforeunload', saveDraft);
  }
  const cfg = store.get('config');
  if (cfg && !state.size) state.size = cfg.defaults?.size || '832x1216';

  page.innerHTML = '';
  const layout = el('<div style="display:grid;grid-template-columns:1fr 1fr 290px;gap:14px;align-items:start"></div>');

  // ---- col 1: prompt
  const colPrompt = el('<div class="col"></div>');
  const pc = el('<div class="card col" style="min-height:260px"><h3>提示词</h3></div>');
  const ta = el('<textarea style="min-height:170px" placeholder="描述画面内容、动作、镜头、台词…&#10;&#10;引用参考素材：<Picture 1> <Picture 2>（图片参考）&#10;               <Video 1>（视频参考）  <Audio 1>（音频参考）&#10;台词格式：<d>[中文]台词内容</d> (S1)"></textarea>');
  ta.value = state.prompt;
  ta.oninput = () => { state.prompt = ta.value; scheduleDraft(); };
  pc.appendChild(ta);
  const neg = el('<textarea style="min-height:44px" placeholder="负向提示词（可选）"></textarea>');
  neg.value = state.prompt_neg;
  neg.oninput = () => { state.prompt_neg = neg.value; scheduleDraft(); };
  pc.appendChild(neg);
  pc.appendChild(el('<div class="muted">六段式建议：主体外观 → 动作/表演 → 场景环境 → 镜头运动 → 光影氛围 → 音频描述（overall_soundscape / non_diegetic_music）</div>'));
  colPrompt.appendChild(pc);

  // anchor section under prompt
  colPrompt.appendChild(anchorSection());
  colPrompt.appendChild(controlSection());
  layout.appendChild(colPrompt);

  // ---- col 2: reference uploads
  const colRefs = el('<div class="col"></div>');
  const rc = el(`<div class="card col"><h3>参考素材 <span class="muted">已用 ${totalRefs()}/12</span></h3></div>`);
  rc.appendChild(refSection('image', '图片参考', '语义引导 <Picture n>', 'Picture'));
  rc.appendChild(refSection('video', '视频参考', '内容/动作参考 <Video n>', 'Video'));
  rc.appendChild(refSection('audio', '音频参考', '音色/音轨 <Audio n>', 'Audio'));
  colRefs.appendChild(rc);
  layout.appendChild(colRefs);

  // ---- col 3: params
  const colP = el('<div class="col"></div>');
  const prm = el('<div class="card col"><h3>出画参数</h3></div>');

  const dur = el(`<div><label>时长 @24fps</label>
    <div class="row">
      <input type="number" id="d-sec" step="0.1" min="0.5" value="${(state.frames / 24).toFixed(2)}" style="width:80px" title="秒">
      <span class="muted">秒 =</span>
      <input type="number" id="d-frames" min="5" value="${state.frames}" style="width:76px" title="帧数">
      <span class="muted">帧</span>
      <button class="btn small ghost snap" title="吸附到 17k+5 合法帧数">吸附</button>
    </div>
    <div class="frame-calc" style="margin-top:4px">合法帧数: 22, 39, 56, 73, 90… 当前 ≈ <b>${framesToSeconds(state.frames).toFixed(2)}s</b></div></div>`);
  const secIn = dur.querySelector('#d-sec');
  const frmIn = dur.querySelector('#d-frames');
  const syncFromSec = () => {
    const s = parseFloat(secIn.value) || 3;
    state.frames = secondsToFrames(s);
    frmIn.value = state.frames;
    dur.querySelector('.frame-calc b').textContent = `${framesToSeconds(state.frames).toFixed(2)}s`;
  };
  const syncFromFrames = () => {
    state.frames = Math.max(5, parseInt(frmIn.value) || 73);
    secIn.value = (state.frames / 24).toFixed(2);
    dur.querySelector('.frame-calc b').textContent = `${framesToSeconds(state.frames).toFixed(2)}s`;
  };
  secIn.onchange = syncFromSec;
  frmIn.onchange = syncFromFrames;
  dur.querySelector('.snap').onclick = () => {
    state.frames = snapFrames(state.frames);
    frmIn.value = state.frames;
    secIn.value = (state.frames / 24).toFixed(2);
    dur.querySelector('.frame-calc b').textContent = `${framesToSeconds(state.frames).toFixed(2)}s`;
  };
  prm.appendChild(dur);

  const size = el(`<div><label>分辨率</label>
    <div class="row">
      <select id="sz-ratio" style="width:90px">${Object.keys(RATIOS).map(k => `<option ${state.ratio === k ? 'selected' : ''}>${k}</option>`).join('')}</select>
      <select id="sz-mp" class="grow">${MP_LADDER.map(m => `<option value="${m}" ${state.mp === m ? 'selected' : ''}>${m} MP</option>`).join('')}</select>
    </div>
    <div class="muted" style="margin-top:4px">→ <b id="sz-out">${computeSize()}</b>（自适应=按参考比例自动定画幅）</div></div>`);
  const recalc = () => { document.getElementById('sz-out').textContent = computeSize(); };
  size.querySelector('#sz-ratio').onchange = (e) => { state.ratio = e.target.value; recalc(); };
  size.querySelector('#sz-mp').onchange = (e) => { state.mp = parseFloat(e.target.value); recalc(); };
  prm.appendChild(size);

  const seed = el(`<div><label>Seed（-1 随机）</label><input type="number" value="${state.seed}"></div>`);
  seed.querySelector('input').onchange = (e) => { state.seed = parseInt(e.target.value) || -1; };
  prm.appendChild(seed);

  const grid = el('<div class="grid2"></div>');
  grid.appendChild(frameDrop('first_frame', '首帧图（可选）'));
  grid.appendChild(frameDrop('last_frame', '尾帧图（可选）'));
  prm.appendChild(grid);

  const adv = el(`<details><summary class="muted" style="cursor:pointer">高级（Spark / 步缓存 / CFG…）</summary><div class="col" style="margin-top:8px">
    <div class="grid2">
      <div><label>sampler 采样器</label><select id="st-sampler">${SAMPLERS.map(s => `<option ${state.sampler === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div><label>steps 步数</label><input type="number" id="st-steps" value="${state.steps}"></div>
    </div>
    <div class="muted">tela 无 ComfyUI 式独立调度器：sigma 调度由 shift 控制（默认 12/3，越小越偏简单调度），knots 可完全自定义 sigma 序列（如 1.0,0.5,0.2,0.0），两者等效于"选调度器"。</div>
    <div><label>调度器预设（ComfyUI 式预设按当前 Shift 换算；Simple Shift6 固定）</label><select id="st-schedp">
      <option value="">默认（shift 曲线）</option>
      <option value="simple" ${state.sched_preset === 'simple' ? 'selected' : ''}>simple（均匀衰减）</option>
      <option value="simple_shift6" ${state.sched_preset === 'simple_shift6' ? 'selected' : ''}>Simple Shift6 (shift=6; steps=8)</option>
      <option value="karras" ${state.sched_preset === 'karras' ? 'selected' : ''}>karras（ρ=7）</option>
      <option value="exponential" ${state.sched_preset === 'exponential' ? 'selected' : ''}>exponential（指数）</option>
      <option value="beta57" ${state.sched_preset === 'beta57' ? 'selected' : ''}>beta57（ComfyUI：α0.5 / β0.7）</option>
      <option value="beta" ${state.sched_preset === 'beta' ? 'selected' : ''}>beta（β 0.6/0.6）</option>
    </select></div>
    <div class="grid2">
      <div><label>cfg（>1 需负向词）</label><input type="number" step="0.1" id="st-cfg" value="${state.cfg}"></div>
      <div><label>shift（视/音双时钟）</label><input id="st-shift" value="${state.shift}"></div>
    </div>
    <div class="grid3">
      <div><label>Spark 加速</label><select id="st-spark"><option value="">默认</option>${['on', 'off'].map(s => `<option ${state.spark === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div><label>spark-topk</label><input id="st-sparktopk" placeholder="0.2" value="${state.spark_topk}"></div>
      <div><label>步缓存 step-cache</label><select id="st-stepcache"><option value="">默认 off</option>${['reuse', 'tea', 'taylor', 'reuse+tea', 'reuse+taylor', 'liteca'].map(s => `<option ${state.step_cache === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    </div>
    <div class="grid3">
      <div><label>facefix 人脸修复</label><select id="st-facefix"><option value="">关</option><option ${state.facefix ? 'selected' : ''} value="1">开</option></select></div>
      <div><label>实时预览</label><select id="st-preview">${['auto', 'on', 'off', 'linear', 'vae'].map(s => `<option ${state.preview === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div><label>knots sigma 序列</label><input id="st-knots" placeholder="如 1.0,0.5,0.2,0.0" value="${state.knots}"></div>
    </div>
    <div><label>锚定释放 keyframe-until（0=全程锁定锚定帧）</label>
      <div class="row"><input type="range" id="st-kfu" min="0" max="0.95" step="0.05" value="${state.keyframe_until}" class="grow"><span class="muted" id="st-kfu-v">${state.keyframe_until}</span></div></div>
    <div><label>主模型（本单；留空=设置页默认）</label><select id="st-ckpt"><option value="">（默认）</option></select></div>
    <div><label>自定义分辨率覆盖（如 832x1216，留空=用上方预设）</label><input id="st-customsize" placeholder="WxH" value="${state.customSize}"></div>
  </div></details>`);
  adv.querySelector('#st-sampler').onchange = (e) => { state.sampler = e.target.value; };
  adv.querySelector('#st-schedp').onchange = (e) => {
    state.sched_preset = e.target.value;
    if (e.target.value === 'simple_shift6') {
      state.steps = 8;
      const si = adv.querySelector('#st-steps');
      if (si) si.value = 8;
    }
    scheduleDraft();
  };
  adv.querySelector('#st-steps').onchange = (e) => { state.steps = parseInt(e.target.value) || 4; };
  adv.querySelector('#st-cfg').onchange = (e) => { state.cfg = parseFloat(e.target.value) || 1.0; };
  adv.querySelector('#st-shift').onchange = (e) => { state.shift = e.target.value.trim() || '12/3'; };
  adv.querySelector('#st-spark').onchange = (e) => { state.spark = e.target.value; };
  adv.querySelector('#st-sparktopk').onchange = (e) => { state.spark_topk = e.target.value.trim(); };
  adv.querySelector('#st-stepcache').onchange = (e) => { state.step_cache = e.target.value; };
  adv.querySelector('#st-facefix').onchange = (e) => { state.facefix = e.target.value === '1'; };
  adv.querySelector('#st-preview').onchange = (e) => { state.preview = e.target.value; };
  adv.querySelector('#st-knots').onchange = (e) => { state.knots = e.target.value.trim(); };
  adv.querySelector('#st-kfu').oninput = (e) => { state.keyframe_until = parseFloat(e.target.value); document.getElementById('st-kfu-v').textContent = e.target.value; };
  const ckSel = adv.querySelector('#st-ckpt');
  const models = store.get('models');
  if (models) {
    const bundles = models.bundled?.diffusion_models || [];
    const rest = (models.h3_diffusion || []).filter(f => !bundles.some(b => b.name === f.name));
    bundles.forEach(f => ckSel.appendChild(el(`<option value="${f.path}">📦 ${f.name}</option>`)));
    rest.forEach(f => ckSel.appendChild(el(`<option value="${f.path}">${f.rel}</option>`)));
  }
  ckSel.onchange = (e) => { state.checkpoint = e.target.value; };
  adv.querySelector('#st-customsize').onchange = (e) => { state.customSize = e.target.value.trim(); };
  prm.appendChild(adv);
  colP.appendChild(prm);

  const go = el('<button class="btn ok" style="padding:12px;font-size:15px">🎬 生成视频</button>');
  go.onclick = () => submit();
  colP.appendChild(go);
  colP.appendChild(el('<div class="muted">提示：首尾帧插值建议在设置页换 📦 fl2va 主模型；锚定图需帧数≥5；渲染中可在「任务队列」看实时预览。</div>'));
  layout.appendChild(colP);

  page.appendChild(layout);
}

async function submit() {
  if (!state.prompt.trim()) { toast('请先写提示词', 'warn'); return; }
  if (state.pins.length && state.frames < 5) { toast('使用锚定图需帧数 ≥ 5', 'warn'); return; }
  const pins = state.pins.map(p => p.pin);
  if (pins.length !== new Set(pins).size) { toast('锚定帧号不能重复', 'warn'); return; }

  // refs: semantic (no pin) + pinned images; use prepared (trimmed) files when present
  const refs = [];
  state.refs.image.forEach(r => refs.push({ path: r.path, size_mod: r.mp || undefined }));
  state.refs.video.forEach(r => refs.push({ path: r.prep_path || r.path, size_mod: r.mp || undefined }));
  state.pins.forEach(p => refs.push({ path: p.path, pin: p.pin }));

  const params = {
    prompt: state.prompt, prompt_neg: state.prompt_neg || '',
    frames: state.frames, size: effSize(), seed: state.seed,
    audio: state.refs.audio.length ? undefined : state.audio_mode,
    preview: state.preview || 'auto',
    sampler: state.sampler, steps: state.steps, shift: state.shift, cfg: state.cfg,
  };
  // 调度器预设：换算成等效 knots（knots 定义步数，shift 让位）
  const knots = computeKnots(state.sched_preset, state.steps, state.shift);
  if (knots) {
    params.knots = knots;
    params.steps = knots.split(',').length - 1;
    // video 值用于换算 knots；audio 值仍需随请求传给 Tela。
    // 手填 knots 仍保留 Shift 做音频映射；只有固定曲线预设覆盖 Shift。
    if (!state.knots && !['simple', 'karras', 'exponential', 'beta57', 'beta'].includes(state.sched_preset)) delete params.shift;
  }
  if (state.spark) params.spark = state.spark;
  if (state.spark_topk) params.spark_topk = state.spark_topk;
  if (state.step_cache) params.step_cache = state.step_cache;
  if (state.knots) params.knots = state.knots;
  if (state.facefix) params.facefix = '1';
  if (state.refs.audio.length) params.audio_refs = state.refs.audio.map(a => a.path);
  if (refs.length) params.refs = refs;
  if (state.first_frame) params.first_frame = state.first_frame;
  if (state.last_frame) params.last_frame = state.last_frame;
  if (state.keyframe_until > 0) params.keyframe_until = state.keyframe_until;
  if (state.checkpoint) params.checkpoint_path = state.checkpoint;
  // control / remake / inpaint
  if (state.remake) params.remake = state.remake;
  if (state.controlnet && state.control) { params.control = state.control; params.controlnet = 'union'; }
  else if (state.control) params.control = state.control;
  if (state.canvas) {
    params.canvas = state.canvas;
    if (state.mask) params.mask = state.mask;
    params.denoise = state.denoise;
  }

  // audio refs: tela treats audio files inside refs as <Audio n>
  if (state.refs.audio.length) {
    params.refs = params.refs || [];
    state.refs.audio.forEach(a => params.refs.push({ path: a.prep_path || a.path }));
  }

  try {
    const j = await api.createJob({ type: 'render', title: state.prompt.slice(0, 20), params });
    toast(`已加入队列: ${j.id}`, 'ok');
    document.querySelector('.nav-btn[data-page="queue"]')?.click();
  } catch (e) { toast(`提交失败: ${e.message}`, 'err'); }
}
