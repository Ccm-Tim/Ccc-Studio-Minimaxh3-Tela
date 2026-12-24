// 悬停说明：鼠标在带 data-tip="<键>" 的标题上停留约 1 秒后弹出说明框，移开立即消失。
// 用事件委托实现，动态生成的面板（如 ⚙️ 引擎设置）里只要给标题加 data-tip 即可，无需单独绑定。
// 文案集中在 TIPS，键名与 config.defaults 的字段同名；内容依据 tela 官方文档
// https://github.com/sfumato-ai/tela 的 docs/cli.md 与 README（对应 v0.5.26）。

export const HOVER_MS = 1000;

// 选项列表：[[选项, 说明], ...]
const opts = (rows) => rows.map(([k, v]) => `<div class="tip-opt"><code>${k}</code><span>${v}</span></div>`).join('');
const note = (html) => `<div class="tip-note">${html}</div>`;

export const TIPS = {
  spark: {
    title: 'Spark 加速 · tela --spark',
    body: `
      <p>Spark-H3 块稀疏注意力：每一步只让每个 query 关注最相关的一部分视频块，而不是全部两两计算。视频越长、分辨率越高提速越明显。引擎的官方默认预设里就是开着的。</p>
      ${opts([
        ['on', '开启。开头几步“预热”仍按稠密注意力计算（默认占步数的 20%），之后切到稀疏。总行数少于 12288 的小任务会自动按稠密跑，开了也没有区别。'],
        ['off', '关闭，全程标准稠密注意力。最慢，只在需要和稀疏结果做对照时使用。'],
      ])}
      ${note('官方建议：视频生成和 800 万像素以上的图片都保持 on。')}`,
  },
  spark_topk: {
    title: 'spark-topk · tela --spark-topk',
    body: `
      <p>Spark 稀疏注意力的保留比例：每个 query 只路由到这一比例的视频块。留空 = 引擎默认 0.2。只在 Spark 加速为 on 时起作用。</p>
      ${opts([
        ['0.2', '默认值。每个 query 关注 20% 的视频块（实际块数 = round(比例 × 视频块总数)，限制在 1 到“总块数 − 1”之间）。'],
        ['调小', '如 0.15：更稀疏、更快，保留的注意力信息更少。官方的提速示例用 0.15 配合 TeaCache 步缓存。'],
        ['调大', '更接近稠密注意力，加速幅度相应变小。'],
      ])}
      ${note('必须是 (0, 1) 开区间内的数，不能填 0 或 1。')}`,
  },
  step_cache: {
    title: '步缓存 step-cache · tela --step-cache',
    body: `
      <p>跨采样步复用 DiT 的中间结果来省计算。正常每一步都要把整个 DiT 完整算一遍；开启后部分步骤直接沿用或推算前面的结果，所以更快，但画面不会和不开时逐像素一致。默认关闭。</p>
      ${opts([
        ['默认 off', '不缓存，每步完整计算（引擎默认）。'],
        ['reuse', '块级 KV 复用：后面的步骤沿用前面步骤中一部分 Transformer 块的 KV 缓存，不再重算（默认涉及 60% 的块）。'],
        ['tea', 'TeaCache 式跳步：相邻两步输出的相对变化足够小（低于阈值，默认 0.22）时，跳过这一步的 DiT 计算、沿用上一步结果。'],
        ['taylor', 'TaylorSeer 式外推：用前两步的结果推算当前步（prev + α × (prev − prev2)，α 默认 −0.15）。'],
        ['reuse+tea', '块级 KV 复用 + TeaCache 跳步。'],
        ['reuse+taylor', '块级 KV 复用 + Taylor 外推。'],
        ['liteca', 'LiteCa：为 10 步以上的确定性 ODE 采样设计（euler、dpmpp_2m、res_multistep、piflow），不需要再调别的参数。'],
      ])}
      ${note('<b>liteca 何时不生效</b>：步数少于 10，或使用 lcm / er_sde / euler_ancestral / dpmpp_*_sde 这类随机采样器时，引擎自动跳过 liteca。6–8 步加速 LoRA 配 lcm 的常见配置就属于这种情况。')}
      ${note('<b>其它限制</b>：窗口化长视频渲染会自动关闭步缓存；与 ControlNet 不能同用；res_2s 采样器会自动绕过 tea / taylor。')}
      ${note('<b>官方实测</b>：未蒸馏的基础模型 25 步 euler 上，liteca 的 DiT 提速约 1.56×–1.88×；Spark + TeaCache 的 15 秒口播示例总耗时 11 分 56 秒 → 7 分 21 秒。')}`,
  },
  spectral: {
    title: 'Spectral Tracing · tela --spectral',
    body: `
      <p>由粗到细的 DCT 扩散：前期噪声大的步骤先把生成画面按 0.65 倍的 latent 宽高来算，之后在 2D DCT 频域里抬回全分辨率，细节步再用全尺寸。不需要额外的模型文件，可与 Spark 叠加。默认关闭。</p>
      ${opts([
        ['默认', '不传参数，即引擎默认的 off。'],
        ['off', '关闭，全程全分辨率计算。'],
        ['on', '只把生成的画面在粗步骤缩小；参考图和引导视频每一步都保持全分辨率（多占 7–9 MiB 显存）。官方 4 个场景平均：DiT 耗时 −22.8%，总耗时 −18.8%。'],
        ['speed', '粗步骤里把参考图 / 引导视频也一起缩小（仅当密集参考占 10% 以上 token 时才触发；纯文生视频、首帧图生视频与 on 相同），比 on 再快 7%–10%。'],
      ])}
      ${note('<b>支持范围</b>：仅 lcm、euler、piflow、res_multistep、dpmpp_2m 这几种单阶段采样器。')}
      ${note('<b>不能同用</b>：窗口化长视频、Viggle Remake、--canvas / --mask 局部重绘、--facefix、ControlNet、潜空间放大、--guidance / --slg 等，引擎会直接拒绝任务。')}`,
  },
  ref_tokens: {
    title: 'ref-tokens · tela --ref-tokens',
    body: `
      <p>参考素材（参考图、引导视频）送进 DiT 时占用多少 token 的裁剪方式。只在带参考图 / 引导视频的任务上有意义，纯文生视频不受影响。默认 full。</p>
      ${opts([
        ['默认', '不传参数，即引擎默认的 full。'],
        ['full', '不裁剪，所有参考 token 全部保留。最稳妥；参考素材占比大时最慢。'],
        ['codec', 'CodecOPSD 裁剪：按 H.264 运动矢量和残差丢掉冗余的视频参考 token（默认丢 70%），适合给长引导视频提速。必须同时挂载 CodecOPSD 的 :ref LoRA，否则任务直接停止。'],
        ['pcrg', '免训练的裁剪：按首条引导视频的 VAE latents 打分来丢弃参考 token，不需要额外的 LoRA。'],
      ])}
      ${note('<b>限制</b>：窗口化长视频渲染不能用 codec / pcrg；同时有 2 个以上引导视频时不能用 pcrg；两者都不能和 ControlNet 同用。')}`,
  },
  ref_cache: {
    title: 'ref-cache · tela --ref-cache',
    body: `
      <p>DnA（Divide and Accelerate）参考 KV 缓存：把参考 token 的 KV 缓存跨去噪步复用，只在少数“刷新步”重新计算。叠加在 Spark 之上，参考素材占比越大提速越明显。默认关闭。</p>
      ${opts([
        ['默认', '不传参数，即引擎默认的 off。'],
        ['auto', '自动：参考 token 占整个序列 35% 以上时才启用，否则等同关闭。官方配方里的“免费提速”选项。'],
        ['dna', '始终启用：8 步及以下只在第 0 步刷新；超过 8 步时在第 0 步和中间一步刷新。'],
      ])}
      ${note('<b>限制</b>：窗口化长视频渲染会自动关闭；不能和 ControlNet 同用。')}
      ${note('<b>官方实测</b>（RTX 3090 · Ref2VA INT8 · 6 步 Pika · Spark 开）：参考占比 21% 时 DiT 提速 1.17×，45% 左右时 1.45×–1.47×。')}`,
  },
};

let box = null;
let timer = 0;
let anchor = null;
let wired = false;

function hide() {
  clearTimeout(timer);
  timer = 0;
  anchor = null;
  if (box) box.hidden = true;
}

function show(el) {
  const tip = TIPS[el.dataset.tip];
  if (!tip) return;
  if (!box) {
    box = document.createElement('div');
    box.id = 'tip-box';
    box.className = 'no-ui-i18n';   // 不参与界面英文化
    document.body.appendChild(box);
  }
  box.innerHTML = `<div class="tip-title">${tip.title}</div><div class="tip-body">${tip.body}</div>`;
  box.hidden = false;

  // 默认贴在标题下方；下方放不下就翻到上方；上下都放不下时改放到标题侧面，
  // 免得盖住正在悬停的标题；最后整体限制在视口内
  const r = el.getBoundingClientRect();
  const w = box.offsetWidth, h = box.offsetHeight;
  const below = r.bottom + 6, above = r.top - 6 - h;
  const fitsBelow = below + h <= innerHeight - 8, fitsAbove = above >= 8;
  let top = fitsBelow || !fitsAbove ? below : above;
  let left = r.left;
  if (!fitsBelow && !fitsAbove) left = r.right + 8 + w <= innerWidth - 8 ? r.right + 8 : r.left - w - 8;
  box.style.top = `${Math.max(8, Math.min(top, innerHeight - h - 8))}px`;
  box.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`;
}

export function initTips() {
  if (wired) return;
  wired = true;
  // mouseenter / mouseleave 不冒泡，这里用冒泡的 mouseover / mouseout 做委托
  const tipOf = (e) => e.target.closest?.('[data-tip]');
  document.addEventListener('mouseover', (e) => {
    const el = tipOf(e);
    if (!el || el.contains(e.relatedTarget)) return;   // 在标题内部移动不算
    clearTimeout(timer);
    anchor = el;
    timer = setTimeout(() => { if (anchor === el && el.isConnected) show(el); }, HOVER_MS);
  });
  document.addEventListener('mouseout', (e) => {
    const el = tipOf(e);
    if (el && !el.contains(e.relatedTarget)) hide();
  });
  // 滚动、点击、按键后面板可能已变位或关闭：一律收起
  for (const ev of ['scroll', 'resize', 'pointerdown', 'keydown'])
    document.addEventListener(ev, hide, ev === 'scroll');
}
