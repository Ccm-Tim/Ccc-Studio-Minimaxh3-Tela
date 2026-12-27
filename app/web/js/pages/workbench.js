// 分镜工作台: project list | segment cards | global settings.
// AddGuide-style anchoring: each segment holds refs[] with a pin frame number.
import { api } from '../api.js?v=5';
import * as store from '../store.js?v=5';
import { el, toast, snapFrames, framesToSeconds, secondsToFrames, mediaUrl, computeKnots,
         wireRefDrag, pushUploadingRef, finishUploadingRef } from '../components.js?v=6';

let proj = null;         // current project doc
let openSegId = null;
let saveTimer = null;

const RATIOS = { '自适应': null, '21:9': 21 / 9, '16:9': 16 / 9, '4:3': 4 / 3, '1:1': 1, '3:4': 3 / 4, '9:16': 9 / 16 };
const MP_LADDER = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.92, 1.0, 1.2, 1.5, 2.0];
const SAMPLERS = ['lcm', 'euler', 'piflow', 'res_2s', 'euler_ancestral', 'res_multistep',
  'dpmpp_2m', 'dpmpp_2m_sde', 'er_sde', 'dpmpp_3m_sde'];

function computeSizeFor(st) {
  const ratio = RATIOS[st.ratio ?? '16:9'];
  const mp = st.mp ?? 0.8;
  if (ratio === null || ratio === undefined) return `${mp}mp`;
  let h = Math.sqrt((mp * 1e6) / ratio);
  let w = h * ratio;
  const snap = (v) => Math.max(320, Math.round(v / 32) * 32);
  return `${snap(w)}x${snap(h)}`;
}

function newSegment() {
  const s = store.get('status');
  const cfg = store.get('config');
  return {
    id: `s${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`,
    prompt: '', prompt_neg: '',
    frames: 73, seed: -1, cfg: 1.0,
    first_frame: '', last_frame: '',    // '' | '__chain__' | media url path
    keyframe_until: 0,
    refs: [],                            // {path, url, pin:''|int, name}
    audio_refs: [],
  };
}

async function loadProject(id) {
  proj = await api.getProject(id);
  openSegId = proj.segments?.[0]?.id || null;
  render(document.getElementById('page-workbench'));
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!proj) return;
    // NOTE: 绝不能把响应回写进 proj —— 服务器返回的是全新对象图，而所有
    // 段落卡片的 UI 闭包仍持有旧 seg 对象引用；回写后用户的所有后续修改
    // （提示词/上传首尾帧/锚定图）都会写进孤儿对象，表现为"点了没反应"。
    // 与 projects.js 的同名修复保持一致。
    try { await api.saveProject(proj.id, { name: proj.name, mode: proj.mode, segments: proj.segments, settings: proj.settings }); }
    catch (e) { toast(`保存失败: ${e.message}`, 'err'); }
  }, 600);
}

// ------------------------------------------------------------ project list
async function renderProjectList(box) {
  const list = await api.projects();
  box.innerHTML = '';
  box.appendChild(el('<h3>工程</h3>'));
  const items = el('<div class="proj-list"></div>');
  for (const p of list) {
    const it = el(`<div class="proj-item ${proj && p.id === proj.id ? 'active' : ''}">
      <div>${p.name}</div><div class="muted">${(p.segments || []).length} 段 · ${p.mode === 'chain' ? '整链续接' : '独立渲染'}</div>
    </div>`);
    it.onclick = () => loadProject(p.id);
    items.appendChild(it);
  }
  if (!list.length) items.appendChild(el('<div class="muted">还没有工程，点击下方创建</div>'));
  box.appendChild(items);
  const btns = el('<div class="col" style="margin-top:10px"></div>');
  const create = el('<button class="btn ghost">＋ 新建工程</button>');
  create.onclick = async () => {
    const p = await api.createProject({ name: `工程 ${new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`, segments: [], settings: {} });
    await loadProject(p.id);
  };
  btns.appendChild(create);
  if (proj) {
    const del = el('<button class="btn ghost danger">删除当前工程</button>');
    del.onclick = async () => {
      if (!confirm(`删除工程「${proj.name}」？`)) return;
      await api.deleteProject(proj.id);
      proj = null;
      render(document.getElementById('page-workbench'));
    };
    btns.appendChild(del);
  }
  box.appendChild(btns);
}

// ------------------------------------------------------------ ref chips
function refChip(rf, seg, idx) {
  const chip = el(`<div class="ref-chip" data-idx="${idx}" title="拖动排序；点击图片设置锚定帧号（编号按顺序自动重排）">
    <img src="${rf.url}" alt="">
    <span class="${rf.pin !== '' && rf.pin !== undefined ? 'pin' : 'muted'}">${rf.pin !== '' && rf.pin !== undefined ? `@帧${rf.pin}` : '参考'}</span>
    <span class="rm" title="移除">✕</span>
  </div>`);
  const img = chip.querySelector('img');
  img.onclick = () => {
    const v = prompt('锚定帧号 (0 = 第一帧，留空则仅作语义参考):', rf.pin ?? '');
    if (v === null) return;
    rf.pin = v === '' ? '' : Math.max(0, parseInt(v) || 0);
    scheduleSave();
    render(document.getElementById('page-workbench'));
  };
  chip.querySelector('.rm').onclick = () => {
    seg.refs = seg.refs.filter(x => x !== rf);
    scheduleSave();
    render(document.getElementById('page-workbench'));
  };
  return chip;
}

function makeDrop(seg, kind) {
  const dz = el(`<div class="dropzone">${kind === 'audio' ? '＋ 音频' : '＋ 图片 (点击上传，再点图设置锚定帧)'}</div>`);
  const input = el('<input type="file">');
  if (kind === 'audio') input.accept = 'audio/*'; else input.accept = 'image/*';
  input.onchange = async () => {
    if (!input.files[0]) return;
    if (kind === 'audio') {
      try {
        const up = await api.upload(input.files[0]);
        seg.audio_refs.push(up.path);
        scheduleSave();
        render(document.getElementById('page-workbench'));
      } catch (e) { toast(`上传失败: ${e.message}`, 'err'); }
      return;
    }
    seg.refs ||= [];
    const ph = pushUploadingRef(seg.refs, input.files[0]);
    render(document.getElementById('page-workbench'));
    try {
      const up = await api.upload(input.files[0]);
      finishUploadingRef(seg.refs, ph._tok, { path: up.path, url: up.url, pin: '', name: up.name });
    } catch (e) {
      finishUploadingRef(seg.refs, ph._tok, null);
      toast(`上传失败: ${e.message}`, 'err');
    }
    scheduleSave();
    render(document.getElementById('page-workbench'));
  };
  dz.onclick = () => input.click();
  dz.appendChild(input);
  return dz;
}

function frameDrop(seg, field, label) {
  const wrap = el('<div></div>');
  wrap.appendChild(el(`<label>${label}</label>`));
  const cur = seg[field];
  if (cur && cur !== '__chain__') {
    // seg[field] 存磁盘 path（提交给引擎用），缩略图用 mediaUrl 换算显示
    const chip = el(`<div class="ref-chip"><img src="${mediaUrl(cur)}" style="width:46px;height:30px"><span class="rm">✕</span></div>`);
    chip.querySelector('.rm').onclick = () => { seg[field] = ''; scheduleSave(); render(document.getElementById('page-workbench')); };
    wrap.appendChild(chip);
  }
  if (field === 'first_frame' && proj.mode === 'chain') {
    const l2 = el(`<label style="margin-top:6px;display:flex;gap:6px;align-items:center"><input type="checkbox" ${cur === '__chain__' ? 'checked' : ''}> 接上一段末帧 (chain)</label>`);
    l2.querySelector('input').onchange = (e) => {
      seg[field] = e.target.checked ? '__chain__' : '';
      scheduleSave(); render(document.getElementById('page-workbench'));
    };
    wrap.appendChild(l2);
  }
  wrap.appendChild(makeDrop(seg, 'image'));
  wrap.querySelector('.dropzone').onclick = () => {
    const input = wrap.querySelector('input[type=file]');
    input.onchange = async () => {
      if (!input.files[0]) return;
      try {
        const up = await api.upload(input.files[0]);
        seg[field] = up.path;
        scheduleSave();
      } catch (e) { toast(`上传失败: ${e.message}`, 'err'); }
      render(document.getElementById('page-workbench'));
    };
    input.click();
  };
  return wrap;
}

// ------------------------------------------------------------ segment card
function segCard(seg, idx, total) {
  const card = el(`<div class="seg-card ${seg.id === openSegId ? 'open' : ''}"></div>`);
  const title = seg.prompt ? seg.prompt.slice(0, 40) : '(未写提示词)';
  const head = el(`<div class="seg-head">
    <span class="idx">#${idx + 1}</span>
    <span class="title">${title}</span>
    <span class="muted">${seg.frames}f · ${(seg.refs || []).filter(r => r.pin !== '' && r.pin !== undefined).length} 锚定</span>
    <span class="arrow">▶</span>
  </div>`);
  head.onclick = () => { openSegId = openSegId === seg.id ? null : seg.id; render(document.getElementById('page-workbench')); };
  card.appendChild(head);

  const body = el('<div class="seg-body col"></div>');

  const ta = el('<textarea placeholder="提示词：可用 <Picture 1> <Picture 2> 引用下方图片，<Audio 1> 引用音频；台词用 <d>[语言]台词</d> (S1) 格式"></textarea>');
  ta.value = seg.prompt || '';
  ta.oninput = () => { seg.prompt = ta.value; scheduleSave(); };
  body.appendChild(ta);

  const neg = el('<textarea style="min-height:36px" placeholder="负向提示词（可选）"></textarea>');
  neg.value = seg.prompt_neg || '';
  neg.oninput = () => { seg.prompt_neg = neg.value; scheduleSave(); };
  body.appendChild(neg);

  // duration row: seconds <-> frames two-way
  const dur = el(`<div><label>时长 @24fps（秒与帧双向同步）</label>
    <div class="row">
      <input type="number" step="0.1" min="0.5" value="${(seg.frames / 24).toFixed(2)}" style="width:80px" title="秒">
      <span class="muted">秒 =</span>
      <input type="number" min="5" value="${seg.frames}" style="width:76px" title="帧数">
      <span class="muted">帧</span>
      <button class="btn small ghost snap">吸附</button>
      <span class="frame-calc grow">≈ <b>${framesToSeconds(seg.frames).toFixed(2)}s</b></span>
    </div></div>`);
  const secIn = dur.querySelectorAll('input')[0];
  const frmIn = dur.querySelectorAll('input')[1];
  const sync = (fromSec) => {
    if (fromSec) {
      seg.frames = secondsToFrames(parseFloat(secIn.value) || 3);
      frmIn.value = seg.frames;
    } else {
      seg.frames = Math.max(5, parseInt(frmIn.value) || 73);
      secIn.value = (seg.frames / 24).toFixed(2);
    }
    dur.querySelector('.frame-calc b').textContent = `${framesToSeconds(seg.frames).toFixed(2)}s`;
    scheduleSave();
  };
  secIn.onchange = () => sync(true);
  frmIn.onchange = () => sync(false);
  dur.querySelector('.snap').onclick = () => {
    seg.frames = snapFrames(seg.frames);
    frmIn.value = seg.frames;
    secIn.value = (seg.frames / 24).toFixed(2);
    dur.querySelector('.frame-calc b').textContent = `${framesToSeconds(seg.frames).toFixed(2)}s`;
    scheduleSave();
  };
  body.appendChild(dur);

  // refs (AddGuide)
  const refsBox = el('<div><label>参考图 / 锚定图（点击缩略图上的 @帧N 设置出现帧位）</label><div class="reflist"></div></div>');
  const reflist = refsBox.querySelector('.reflist');
  (seg.refs || []).forEach((rf, i) => {
    if (rf.uploading) {
      reflist.appendChild(el(`<div class="ref-chip" data-idx="${i}" style="opacity:.55"><span class="spin"></span><span class="muted">上传中… ${rf.name || ''}</span></div>`));
      return;
    }
    reflist.appendChild(refChip(rf, seg, i));
  });
  wireRefDrag(reflist, seg.refs ||= [], () => { scheduleSave(); render(document.getElementById('page-workbench')); });
  reflist.appendChild(makeDrop(seg, 'image'));
  body.appendChild(refsBox);

  // keyframe-until
  const kf = el(`<div class="row"><div style="width:220px"><label>锚定释放 keyframe-until (0=全程锁定)</label>
    <input type="range" min="0" max="0.95" step="0.05" value="${seg.keyframe_until || 0}"></div>
    <span class="muted">${seg.keyframe_until || 0}</span></div>`);
  const kfr = kf.querySelector('input');
  kfr.oninput = () => { seg.keyframe_until = parseFloat(kfr.value); kf.querySelector('.muted').textContent = kfr.value; scheduleSave(); };
  body.appendChild(kf);

  // first/last frame
  const grid = el('<div class="grid2"></div>');
  grid.appendChild(frameDrop(seg, 'first_frame', '首帧图'));
  grid.appendChild(frameDrop(seg, 'last_frame', '尾帧图'));
  body.appendChild(grid);

  // seed + actions
  const act = el(`<div class="row">
    <div style="width:140px"><label>Seed (-1 随机)</label><input type="number" value="${seg.seed ?? -1}"></div>
    <div class="grow"></div>
    <button class="btn small render1">▶ 渲染本段</button>
    <button class="btn small ghost del">删除</button>
  </div>`);
  act.querySelector('input').onchange = (e) => { seg.seed = parseInt(e.target.value) || -1; scheduleSave(); };
  act.querySelector('.render1').onclick = () => renderOne(seg);
  act.querySelector('.del').onclick = () => {
    if (!confirm('删除本段？')) return;
    proj.segments = proj.segments.filter(x => x.id !== seg.id);
    scheduleSave(); render(document.getElementById('page-workbench'));
  };
  body.appendChild(act);

  card.appendChild(body);
  return card;
}

async function renderOne(seg) {
  if (!seg.prompt) { toast('请先写提示词', 'warn'); return; }
  const st = proj.settings || {};
  const pinned = (seg.refs || []).some(r => r.pin !== '' && r.pin !== undefined);
  if (pinned && seg.frames < 5) { toast('锚定帧需要 frames ≥ 5', 'warn'); return; }
  try {
    const params = {
      prompt: seg.prompt, prompt_neg: seg.prompt_neg || st.prompt_neg || '',
      frames: seg.frames, size: st.size || '832x1216',
      seed: seg.seed ?? -1, audio: st.audio || 'generate',
      preview: 'auto',
      sampler: st.sampler, step_cache: st.step_cache || undefined, spark: st.spark || undefined,
      shift: st.shift || '12/3',
      refs: (seg.refs || []).map(r => ({ path: r.path, pin: (r.pin === '' || r.pin === undefined) ? null : r.pin })),
    };
    // 调度器预设：换算成等效 knots（knots 定义步数，shift 让位；对齐引擎默认 8 步）
    const knots = computeKnots(st.scheduler_preset, 8, st.shift || '12/3');
    if (knots) {
      params.knots = knots;
      params.steps = knots.split(',').length - 1;
      // video 值用于换算 knots；audio 值仍需随请求传给 Tela。
      if (!['simple', 'karras', 'exponential', 'beta57', 'beta'].includes(st.scheduler_preset)) delete params.shift;
    }
    if (seg.first_frame && seg.first_frame !== '__chain__') params.first_frame = seg.first_frame;
    if (seg.last_frame) params.last_frame = seg.last_frame;
    if (seg.keyframe_until > 0) params.keyframe_until = seg.keyframe_until;
    const j = await api.createJob({ type: 'render', title: `#${(proj.segments.indexOf(seg) + 1)} ${seg.prompt.slice(0, 16)}`, params });
    toast(`已加入队列: ${j.id}`, 'ok');
  } catch (e) { toast(`提交失败: ${e.message}`, 'err'); }
}

// ------------------------------------------------------------ settings col
function renderSettingsCol(box) {
  const st = proj.settings ||= {};
  box.innerHTML = '';
  box.appendChild(el('<h3>渲染设置</h3>'));
  const card = el('<div class="card col"></div>');

  const mode = el(`<div><label>多段模式</label><select>
    <option value="chain" ${proj.mode === 'chain' ? 'selected' : ''}>整链续接（latent 连贯，原生拼接）</option>
    <option value="independent" ${proj.mode === 'independent' ? 'selected' : ''}>独立渲染（后接过渡+调色合并）</option>
  </select></div>`);
  mode.querySelector('select').onchange = (e) => { proj.mode = e.target.value; scheduleSave(); render(document.getElementById('page-workbench')); };
  card.appendChild(mode);

  // resolution: ratio × MP presets (stored as computed st.size for chain/独立渲染)
  if (st.ratio === undefined) { st.ratio = '自适应'; st.mp = 0.8; }
  const size = el(`<div><label>分辨率</label>
    <div class="row">
      <select id="wb-ratio" style="width:96px">${Object.keys(RATIOS).map(k => `<option ${st.ratio === k ? 'selected' : ''}>${k}</option>`).join('')}</select>
      <select id="wb-mp" class="grow">${MP_LADDER.map(m => `<option value="${m}" ${st.mp === m ? 'selected' : ''}>${m} MP</option>`).join('')}</select>
    </div>
    <div class="muted" style="margin-top:4px">→ <b id="wb-sizeout">${st.size || computeSizeFor(st)}</b>（自适应=按参考比例自动定画幅）</div></div>`);
  const syncSize = () => {
    st.size = computeSizeFor(st);
    document.getElementById('wb-sizeout').textContent = st.size;
    scheduleSave();
  };
  size.querySelector('#wb-ratio').onchange = (e) => { st.ratio = e.target.value; syncSize(); };
  size.querySelector('#wb-mp').onchange = (e) => { st.mp = parseFloat(e.target.value); syncSize(); };
  card.appendChild(size);

  const audio = el(`<div><label>音频</label><select>
    ${['generate', 'none'].map(v => `<option ${((st.audio || 'generate') === v) ? 'selected' : ''}>${v}</option>`).join('')}
  </select></div>`);
  audio.querySelector('select').onchange = (e) => { st.audio = e.target.value; scheduleSave(); };
  card.appendChild(audio);

  const adv = el(`<details><summary class="muted" style="cursor:pointer">高级（采样器 / 步缓存 / 窗口化）</summary><div class="col" style="margin-top:8px">
    <div class="grid2">
      <div><label>sampler 采样器</label><select id="wb-sampler">${SAMPLERS.map(s => `<option ${((st.sampler || 'lcm') === s) ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div><label>shift（等效调度参数）</label><input id="wb-shift" value="${st.shift || '12/3'}"></div>
    </div>
    <div><label>调度器预设（ComfyUI 式预设按当前 Shift 换算；Simple Shift6 固定）</label><select id="wb-schedp">
      <option value="">默认（shift 曲线）</option>
      <option value="simple" ${st.scheduler_preset === 'simple' ? 'selected' : ''}>simple（均匀衰减）</option>
      <option value="simple_shift6" ${st.scheduler_preset === 'simple_shift6' ? 'selected' : ''}>Simple Shift6 (shift=6; steps=8)</option>
      <option value="karras" ${st.scheduler_preset === 'karras' ? 'selected' : ''}>karras（ρ=7）</option>
      <option value="exponential" ${st.scheduler_preset === 'exponential' ? 'selected' : ''}>exponential（指数）</option>
      <option value="beta57" ${st.scheduler_preset === 'beta57' ? 'selected' : ''}>beta57（ComfyUI：α0.5 / β0.7）</option>
      <option value="beta" ${st.scheduler_preset === 'beta' ? 'selected' : ''}>beta（β 0.6/0.6）</option>
    </select></div>
    <div class="grid2">
      <div><label>步缓存 step-cache</label><select id="wb-stepcache">${['', 'reuse', 'tea', 'taylor', 'reuse+tea', 'reuse+taylor', 'liteca'].map(v => `<option value="${v}" ${(st.step_cache || '') === v ? 'selected' : ''}>${v || 'off'}</option>`).join('')}</select></div>
      <div><label>Spark</label><select id="wb-spark">${['', 'on', 'off'].map(v => `<option value="${v}" ${(st.spark || '') === v ? 'selected' : ''}>${v || '(默认 on)'}</option>`).join('')}</select></div>
    </div>
    <div class="grid2">
      <div><label>window-frames (0=自动)</label><input type="number" id="wb-wf" value="${st.window_frames || 0}"></div>
      <div><label>window-overlap</label><input type="number" id="wb-wo" value="${st.window_overlap || 0}"></div>
    </div>
    <div class="muted">tela 无独立调度器概念：sigma 调度由 shift 控制，knots 可自定义调度序列。整链渲染时以上设置作用于全部段落。</div>
  </div></details>`);
  adv.querySelector('#wb-sampler').onchange = (e) => { st.sampler = e.target.value; scheduleSave(); };
  adv.querySelector('#wb-schedp').onchange = (e) => { st.scheduler_preset = e.target.value; scheduleSave(); };
  adv.querySelector('#wb-shift').onchange = (e) => { st.shift = e.target.value.trim(); scheduleSave(); };
  adv.querySelector('#wb-stepcache').onchange = (e) => { st.step_cache = e.target.value; scheduleSave(); };
  adv.querySelector('#wb-spark').onchange = (e) => { st.spark = e.target.value; scheduleSave(); };
  adv.querySelector('#wb-wf').onchange = (e) => { st.window_frames = parseInt(e.target.value) || 0; scheduleSave(); };
  adv.querySelector('#wb-wo').onchange = (e) => { st.window_overlap = parseInt(e.target.value) || 0; scheduleSave(); };
  card.appendChild(adv);

  box.appendChild(card);

  const actions = el('<div class="col"></div>');
  const bChain = el('<button class="btn ok">▶▶ 整链渲染全部段落</button>');
  bChain.onclick = async () => {
    if (!proj.segments?.length) { toast('没有段落', 'warn'); return; }
    try {
      const j = await api.renderChain(proj.id);
      toast(`整链任务已排队: ${j.id}`, 'ok');
    } catch (e) { toast(`失败: ${e.message}`, 'err'); }
  };
  actions.appendChild(bChain);

  const bIndep = el('<button class="btn">▶ 逐段独立渲染（每段一个任务）</button>');
  bIndep.onclick = async () => {
    if (!proj.segments?.length) { toast('没有段落', 'warn'); return; }
    for (const [i, seg] of proj.segments.entries()) {
      const p = { ...seg };
      try {
        await api.createJob({ type: 'render', title: `#${i + 1} ${seg.prompt.slice(0, 16)}`, params: {
          prompt: seg.prompt, prompt_neg: seg.prompt_neg || '', frames: seg.frames,
          size: st.size || '832x1216', seed: seg.seed ?? -1, audio: st.audio || 'generate', preview: 'auto',
          sampler: st.sampler, step_cache: st.step_cache || undefined, spark: st.spark || undefined,
          refs: (seg.refs || []).map(r => ({ path: r.path, pin: (r.pin === '' || r.pin === undefined) ? null : r.pin })),
        } });
      } catch (e) { toast(`#${i + 1} 提交失败: ${e.message}`, 'err'); }
    }
    toast('全部段落已排队', 'ok');
  };
  actions.appendChild(bIndep);
  const hint = el('<div class="muted">提示：整链模式锚定图作用于各自段落；独立渲染模式支持任意帧锚定（pins），渲染完到「剪辑台」合并。</div>');
  actions.appendChild(hint);
  box.appendChild(actions);
}

// ------------------------------------------------------------ main render
export async function render(page) {
  page.innerHTML = '';
  const layout = el('<div class="wb-layout"></div>');

  const colL = el('<div></div>');
  await renderProjectList(colL);

  const colM = el('<div class="col"></div>');
  if (!proj) {
    colM.appendChild(el('<div class="card muted">← 选择或创建一个工程开始</div>'));
  } else {
    const head = el(`<div class="row"><h2 class="grow">${proj.name}</h2>
      <button class="btn small ghost addseg">＋ 添加分镜</button></div>`);
    head.querySelector('.addseg').onclick = () => {
      proj.segments.push(newSegment());
      openSegId = proj.segments[proj.segments.length - 1].id;
      scheduleSave(); render(page);
    };
    colM.appendChild(head);
    const list = el('<div class="seg-list"></div>');
    proj.segments.forEach((s, i) => list.appendChild(segCard(s, i, proj.segments.length)));
    colM.appendChild(list);
    if (!proj.segments.length) colM.appendChild(el('<div class="card muted">还没有分镜，点「＋ 添加分镜」。每段可放多张锚定图并指定出现帧位。</div>'));
  }

  const colR = el('<div></div>');
  if (proj) renderSettingsCol(colR);

  layout.appendChild(colL);
  layout.appendChild(colM);
  layout.appendChild(colR);
  page.appendChild(layout);
}
