// 🖼 图片生成 — H3-Image 模块
// 提交时后端自动切换到图片主模型（checkpoint guard），渲染完自动切回由后续任务决定
import { api } from '../api.js?v=5';
import * as store from '../store.js?v=5';
import { el, toast, wireRefDrag, pushUploadingRef, finishUploadingRef } from '../components.js?v=5';

const state = {
  prompt: '', prompt_neg: '',
  refs: [],           // 参考图（走 /v1/images/edits）
  size: '1024x1024',
  seed: -1,
  checkpoint: '',     // 图片主模型；空 = 自动挑内置 image 模型
};

const SIZE_PRESETS = ['1024x1024', '832x1216', '1216x832', '768x1344', '1344x768', '1536x1536', '2048x2048'];

export async function render(page) {
  const models = store.get('models') || await api.getModels().catch(() => null);
  if (models) store.set('models', models);

  page.innerHTML = '';
  const layout = el('<div style="display:grid;grid-template-columns:1fr 340px;gap:14px;align-items:start"></div>');

  // prompt + refs
  const left = el('<div class="col"></div>');
  const pc = el('<div class="card col"><h3>提示词</h3></div>');
  const ta = el('<textarea style="min-height:150px" placeholder="描述想要的图片：主体、构图、风格、光影…&#10;有参考图时可用 <Picture 1> 引用"></textarea>');
  ta.value = state.prompt;
  ta.oninput = () => { state.prompt = ta.value; };
  pc.appendChild(ta);
  const neg = el('<textarea style="min-height:40px" placeholder="负向提示词（可选）"></textarea>');
  neg.value = state.prompt_neg;
  neg.oninput = () => { state.prompt_neg = neg.value; };
  pc.appendChild(neg);
  left.appendChild(pc);

  const rc = el(`<div class="card col"><h3>参考图 <span class="muted">(${state.refs.length}/9) — 有参考图走图生图/编辑通道</span></h3>
    <div class="row" style="flex-wrap:wrap;gap:6px"></div></div>`);
  const rlist = rc.querySelector('.row');
  state.refs.forEach((r, i) => {
    if (r.uploading) {
      rlist.appendChild(el(`<div class="ref-chip" data-idx="${i}" style="opacity:.55"><span class="spin"></span><span class="muted">上传中… ${r.name || ''}</span></div>`));
      return;
    }
    const chip = el(`<div class="ref-chip" data-idx="${i}" title="拖动可调整顺序，影响 <Picture n> 编号"><img src="${r.url}"><span class="muted">&lt;Picture ${i + 1}&gt;</span><span class="rm">✕</span></div>`);
    chip.querySelector('.rm').onclick = () => { state.refs.splice(i, 1); render(page); };
    rlist.appendChild(chip);
  });
  wireRefDrag(rlist, state.refs, () => render(page));
  const dz = el('<div class="dropzone" style="padding:6px 12px">＋ 上传参考图</div>');
  const input = el('<input type="file" accept="image/*">');
  input.onchange = async () => {
    if (!input.files[0]) return;
    if (state.refs.length >= 9) { toast('参考图最多 9 张', 'warn'); return; }
    const ph = pushUploadingRef(state.refs, input.files[0]);
    render(page);
    try {
      const up = await api.upload(input.files[0]);
      finishUploadingRef(state.refs, ph._tok, { path: up.path, url: up.url });
    } catch (e) {
      finishUploadingRef(state.refs, ph._tok, null);
      toast(`上传失败: ${e.message}`, 'err');
    }
    render(page);
  };
  dz.onclick = () => input.click();
  dz.appendChild(input);
  rlist.appendChild(dz);
  left.appendChild(rc);
  layout.appendChild(left);

  // params
  const right = el('<div class="col"></div>');
  const prm = el('<div class="card col"><h3>出图参数</h3></div>');
  const size = el(`<div><label>分辨率</label><select>${SIZE_PRESETS.map(s => `<option ${state.size === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>`);
  size.querySelector('select').onchange = (e) => { state.size = e.target.value; };
  prm.appendChild(size);
  const seed = el(`<div><label>Seed（-1 随机）</label><input type="number" value="${state.seed}"></div>`);
  seed.querySelector('input').onchange = (e) => { state.seed = parseInt(e.target.value) || -1; };
  prm.appendChild(seed);
  const ck = el('<div><label>图片主模型（默认自动选内置 image 模型）</label><select id="im-ckpt"><option value="">（自动）</option></select></div>');
  const ckSel = ck.querySelector('#im-ckpt');
  if (models) {
    const bundledImg = (models.bundled?.diffusion_models || []).filter(f => /image/i.test(f.name));
    const restImg = (models.h3_diffusion || []).filter(f => /image/i.test(f.name) && !bundledImg.some(b => b.name === f.name));
    bundledImg.forEach(f => ckSel.appendChild(el(`<option value="${f.path}">📦 ${f.name}</option>`)));
    restImg.forEach(f => ckSel.appendChild(el(`<option value="${f.path}">${f.rel}</option>`)));
  }
  ckSel.onchange = (e) => { state.checkpoint = e.target.value; };
  prm.appendChild(ck);
  right.appendChild(prm);

  const go = el('<button class="btn ok" style="padding:12px;font-size:15px">🖼 生成图片</button>');
  go.onclick = () => submit(page);
  right.appendChild(go);
  right.appendChild(el('<div class="muted">首次生成图片会自动切换到图片主模型（引擎重载权重约 1 分钟），之后视频任务会再切回来——队列自动调度，无需手动操作。</div>'));
  layout.appendChild(right);
  page.appendChild(layout);
}

async function submit(page) {
  if (!state.prompt.trim()) { toast('请先写提示词', 'warn'); return; }
  const models = store.get('models');
  let ckpt = state.checkpoint;
  if (!ckpt && models) {
    const img = (models.bundled?.diffusion_models || []).find(f => /image/i.test(f.name))
      || (models.h3_diffusion || []).find(f => /image/i.test(f.name));
    ckpt = img?.path || '';
  }
  if (!ckpt) { toast('未找到图片主模型（minimax_h3_image_*）', 'err'); return; }
  try {
    const j = await api.createJob({
      type: 'image', title: state.prompt.slice(0, 20),
      params: {
        prompt: state.prompt, prompt_neg: state.prompt_neg || '',
        size: state.size, seed: state.seed, checkpoint_path: ckpt,
        refs: state.refs.map(r => ({ path: r.path })),
      },
    });
    toast(`已加入队列: ${j.id}`, 'ok');
    document.querySelector('.nav-btn[data-page="queue"]')?.click();
  } catch (e) { toast(`提交失败: ${e.message}`, 'err'); }
}
