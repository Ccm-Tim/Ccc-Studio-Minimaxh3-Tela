// 设置页: paths / models scan / engine controls / doctor diagnostics.
import { api } from '../api.js?v=5';
import * as store from '../store.js?v=5';
import { el, toast, fmtBytes } from '../components.js?v=5';

export async function render(page) {
  page.innerHTML = '';
  page.appendChild(el('<h2>设置</h2>'));

  const cfg = store.get('config') || await api.getConfig();
  const models = store.get('models') || await api.getModels();
  const st = store.get('status');

  const grid = el('<div class="set-grid"></div>');

  // ---- left column: paths + models
  const left = el('<div class="col"></div>');
  const paths = el(`<div class="card col">
    <h3>模型来源</h3>
    <div class="kv" style="margin-bottom:8px">
      <span class="k">📦 内置模型库</span><span><b>models/</b>（本平台文件夹内）— 引擎首选，随包分发，解压即用${models.bundled?.exists ? ` · ✓ 就绪（主模型×${models.bundled.diffusion_models.length} · LoRA×${models.bundled.loras.length}）` : ' · ✗ 缺失'}</span>
      <span class="k">查找顺序</span><span>内置 models/ → 下方 ComfyUI 目录（可选回退）→ HF 缓存</span>
    </div>
    <div><label>ComfyUI 模型目录（可选回退：零拷贝复用你已有的其他模型，不影响内置库）</label>
      <div class="row"><input id="p-models" value="${cfg.comfyui_models_dir || ''}" placeholder="留空 = 只用内置模型库"><button class="btn small" id="p-models-save">保存</button></div>
      <div class="muted" style="margin-top:4px">${models.exists ? `✓ 已连上 · ${Object.keys(models.categories).length} 类额外模型可在下拉中选择（标📦的来自内置库）` : '未连接（可选 — 没有它平台也能完整运行）'}</div>
    </div>
    <div class="muted">引擎: engine\\bin\\tela.exe（官方预编译包） · ffmpeg: tools\\ffmpeg · 运行时: runtime（嵌入式 Python，免安装）</div>
  </div>`);
  paths.querySelector('#p-models-save').onclick = async () => {
    const v = paths.querySelector('#p-models').value.trim();
    await api.setConfig({ comfyui_models_dir: v });
    toast('已保存，模型清单已重新扫描', 'ok');
    store.refreshModels();
    render(page);
  };
  left.appendChild(paths);

  // model pickers
  const picks = el(`<div class="card col"><h3>模型组合（更改后需重启引擎）</h3>
    <div><label>主模型 (DiT)</label><select id="m-ckpt"></select></div>
    <div><label>文本编码器</label><select id="m-text"></select></div>
    <div><label>底模量化（随主模型文件自动匹配）</label><select id="m-ditq">${['int8', 'bf16', 'w4a8', 'nvfp4', 'nvfp4a8'].map(q => `<option ${cfg.defaults?.dit_quant === q ? 'selected' : ''}>${q}</option>`).join('')}</select></div>
    <div><label>编码器量化（随编码器文件自动匹配）</label><select id="m-textq">${['nvfp4', 'int8', 'bf16', 'w4a8'].map(q => `<option ${cfg.defaults?.text_quant === q ? 'selected' : ''}>${q}</option>`).join('')}</select></div>
    <div><label>LoRA（全量，Ctrl 多选）</label><select id="m-lora" multiple style="height:150px"></select>
      <div class="muted">⚠ = 中文路径，启动时自动转存 ASCII 硬链接；选中后点应用，下方列表可逐条调强度</div>
      <div id="m-lorastr" class="col" style="gap:4px;margin-top:6px"></div></div>
    <button class="btn warn" id="m-apply">应用并重启引擎</button>
    <div class="muted">重启会重新加载权重（数分钟），队列中任务会等待</div>
  </div>`);

  const ckptSel = picks.querySelector('#m-ckpt');
  const bDiff = models.bundled?.diffusion_models || [];
  const restDiff = (models.h3_diffusion || []).filter(f => !bDiff.some(b => b.name === f.name));
  const curCk = cfg.defaults?.checkpoint_path || '';
  [...bDiff.map(f => ({ ...f, tag: '📦 ' })), ...restDiff.map(f => ({ ...f, tag: '' }))].forEach(f => {
    ckptSel.appendChild(el(`<option value="${f.path}" ${curCk.endsWith(f.name) ? 'selected' : ''}>${f.tag}${f.rel} (${f.size_mb}MB)</option>`));
  });
  const textSel = picks.querySelector('#m-text');
  const bText = models.bundled?.text_encoders || [];
  const restText = (models.h3_text_encoders || []).filter(f => !bText.some(b => b.name === f.name));
  [...bText.map(f => ({ ...f, tag: '📦 ' })), ...restText.map(f => ({ ...f, tag: '' }))].forEach(f => {
    textSel.appendChild(el(`<option value="${f.name}" ${cfg.defaults?.text_encoder === f.name ? 'selected' : ''}>${f.tag}${f.rel} (${f.size_mb}MB)</option>`));
  });
  const loraSel = picks.querySelector('#m-lora');
  // auto-match quant to the chosen file's format (int8_convrot -> int8, nvfp4_awq -> nvfp4 ...)
  const quantFor = (name) => {
    const n = (name || '').toLowerCase();
    if (n.includes('nvfp4')) return 'nvfp4';
    if (n.includes('w4a8')) return 'w4a8';
    if (n.includes('int8')) return 'int8';
    if (n.includes('bf16') || n.includes('fp16')) return 'bf16';
    return null;
  };
  textSel.onchange = (e) => {
    const q = quantFor(e.target.value);
    if (q) picks.querySelector('#m-textq').value = q;
  };
  ckptSel.onchange = (e) => {
    const q = quantFor(e.target.value);
    if (q) picks.querySelector('#m-ditq').value = q;
  };
  const bLora = models.bundled?.loras || [];
  const allLoras = [...bLora.map(f => ({ ...f, tag: '📦 ', rel: '内置/' + f.name })),
                    ...(models.all_loras || models.h3_loras || []).filter(f => !bLora.some(b => b.name === f.name)).map(f => ({ ...f, tag: '' }))];
  allLoras.forEach(f => {
    const sel = (cfg.defaults?.loras || []).some(l => l.path === f.path);
    const flag = f.ascii === false ? '⚠' : '';
    loraSel.appendChild(el(`<option value="${f.path}" ${sel ? 'selected' : ''} title="${f.ascii === false ? '中文路径 — 启动引擎时将自动转存为 ASCII 硬链接' : ''}">${f.tag}${flag}${f.rel} (${f.size_mb}MB)</option>`));
  });
  function renderLoraStrengths() {
    const wrap = picks.querySelector('#m-lorastr');
    wrap.innerHTML = '';
    const loras = cfg.defaults?.loras || [];
    if (!loras.length) { wrap.appendChild(el('<div class="muted">未启用 LoRA（当前引擎组合可在项目工作台设置）</div>')); return; }
    loras.forEach((l, i) => {
      const row = el(`<div class="row ref-chip" style="width:100%;gap:6px">
        <span class="muted grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${l.path.split('/').pop()}</span>
        <input type="number" step="0.05" min="0" max="3" value="${l.strength ?? 1.0}" data-i="${i}" style="width:64px" title="强度">
        <span class="rm" style="cursor:pointer;color:var(--err)" title="移除">✕</span></div>`);
      row.querySelector('input').onchange = (e) => { loras[i].strength = Math.max(0, parseFloat(e.target.value) || 1.0); };
      row.querySelector('.rm').onclick = () => { cfg.defaults.loras.splice(i, 1); renderLoraStrengths(); };
      wrap.appendChild(row);
    });
  }
  renderLoraStrengths();

  picks.querySelector('#m-apply').onclick = async () => {
    const loras = [...loraSel.selectedOptions].map(o => ({ path: o.value, strength: 1.0, mode: 'branch' }));
    const prevStr = Object.fromEntries((cfg.defaults?.loras || []).map(l => [l.path, l.strength]));
    loras.forEach(l => { if (prevStr[l.path] !== undefined) l.strength = prevStr[l.path]; });
    await api.setConfig({ defaults: {
      checkpoint_path: ckptSel.value,
      checkpoint: ckptSel.value.split('/').pop(),
      text_encoder: textSel.value,
      dit_quant: picks.querySelector('#m-ditq').value,
      text_quant: picks.querySelector('#m-textq').value,
      loras,
    } });
    toast('配置已保存，重启引擎中…');
    try {
      await api.engineRestart();
      toast('引擎已重启并就绪', 'ok', 6000);
    } catch (e) { toast(`重启结果: ${e.message}`, 'warn', 6000); }
    store.refreshStatus();
  };
  left.appendChild(picks);

  // engine acceleration / output defaults (serve-level, restart to apply)
  const d = cfg.defaults || {};
  const accel = el(`<div class="card col"><h3>引擎加速与输出默认（serve 级）</h3>
    <div class="grid3">
      <div><label>Spark 加速</label><select id="a-spark">${['', 'on', 'off'].map(v => `<option value="${v}" ${(d.spark || '') === v ? 'selected' : ''}>${v || '(默认 on)'}</option>`).join('')}</select></div>
      <div><label>spark-topk</label><input id="a-sparktopk" placeholder="如 0.2" value="${d.spark_topk || ''}"></div>
      <div><label>步缓存 step-cache</label><select id="a-stepcache">${['', 'reuse', 'tea', 'taylor', 'reuse+tea', 'reuse+taylor', 'liteca'].map(v => `<option value="${v}" ${(d.step_cache || '') === v ? 'selected' : ''}>${v || 'off'}</option>`).join('')}</select></div>
    </div>
    <div class="grid3">
      <div><label>Spectral Tracing</label><select id="a-spectral">${['', 'on', 'speed'].map(v => `<option value="${v}" ${(d.spectral || '') === v ? 'selected' : ''}>${v || 'off'}</option>`).join('')}</select></div>
      <div><label>ref-tokens</label><input id="a-reftokens" placeholder="默认" value="${d.ref_tokens || ''}"></div>
      <div><label>ref-cache</label><select id="a-refcache">${['', 'on', 'off'].map(v => `<option value="${v}" ${(d.ref_cache || '') === v ? 'selected' : ''}>${v || '(默认)'}</option>`).join('')}</select></div>
    </div>
    <div class="grid3">
      <div><label>CRF（输出质量，默认 16）</label><input id="a-crf" placeholder="16" value="${d.crf || ''}"></div>
      <div><label>像素格式</label><select id="a-pixfmt"><option value="" ${(d.pix_fmt || '') === '' ? 'selected' : ''}>(默认 yuv420p)</option><option ${d.pix_fmt === 'yuv420p' ? 'selected' : ''}>yuv420p</option><option ${d.pix_fmt === 'yuv444p' ? 'selected' : ''}>yuv444p</option></select></div>
      <div><label>主机内存预算</label><input id="a-ram" value="${cfg.ram_budget || ''}"></div>
    </div>
    <button class="btn warn" id="a-apply">应用加速设置并重启引擎</button>
    <div class="muted">step-cache / spectral 为重量级开关：tea/taylor 加速多步采样；liteca 需 ≥10 步确定性调度；spectral 改变采样行为按需开启</div>
  </div>`);
  accel.querySelector('#a-apply').onclick = async () => {
    await api.setConfig({ defaults: {
      spark: accel.querySelector('#a-spark').value || 'on',
      spark_topk: accel.querySelector('#a-sparktopk').value.trim(),
      step_cache: accel.querySelector('#a-stepcache').value,
      spectral: accel.querySelector('#a-spectral').value,
      ref_tokens: accel.querySelector('#a-reftokens').value.trim(),
      ref_cache: accel.querySelector('#a-refcache').value,
      crf: accel.querySelector('#a-crf').value.trim(),
      pix_fmt: accel.querySelector('#a-pixfmt').value,
    }, ram_budget: accel.querySelector('#a-ram').value.trim() });
    toast('已保存，重启引擎中…');
    try { await api.engineRestart(); toast('引擎已就绪', 'ok', 5000); }
    catch (e) { toast(`重启: ${e.message}`, 'warn', 6000); }
    store.refreshStatus();
  };
  left.appendChild(accel);
  grid.appendChild(left);

  // ---- right column: engine + doctor
  const right = el('<div class="col"></div>');
  const eng = el(`<div class="card col"><h3>引擎</h3>
    <div class="kv">
      <span class="k">状态</span><span>${st?.running ? (st.ready ? '✓ 就绪' : '加载中') : '离线'}</span>
      <span class="k">端口</span><span>${st?.port || '—'}</span>
      <span class="k">GPU</span><span>${st?.gpu ? `${st.gpu.name} · CC ${st.gpu.cc} · ${st.gpu.vram_free_mb}/${st.gpu.vram_total_mb}MB free` : '—'}</span>
      <span class="k">空闲卸载</span><span>${cfg.idle_unload_seconds ? cfg.idle_unload_seconds + 's 后自动释放显存' : '关闭'}</span>
      <span class="k">磁盘剩余</span><span>${fmtBytes(st?.free_bytes ?? -1)}</span>
      <span class="k">ffmpeg</span><span>${st?.ffmpeg_ok ? '✓ tools\\ffmpeg' : '✗ 缺失'}</span>
    </div>
    <div class="row" style="margin-top:10px">
      <button class="btn small" id="e-start">${st?.running ? '重启' : '启动'}</button>
      <button class="btn small ghost" id="e-stop">停止</button>
      <button class="btn small ghost" id="e-doctor">运行诊断</button>
      <button class="btn small ghost" id="e-log">查看日志</button>
    </div>
  </div>`);
  eng.querySelector('#e-start').onclick = async () => {
    toast('引擎启动中…'); await api.engineStart(); store.refreshStatus(); render(page);
  };
  eng.querySelector('#e-stop').onclick = async () => { await api.engineStop(); store.refreshStatus(); render(page); };
  eng.querySelector('#e-doctor').onclick = async () => {
    toast('诊断运行中（约 10-20 秒）…');
    const doc = await api.doctor();
    const gpu = doc.gpu || {};
    const box = el(`<div class="col"><h3>tela doctor</h3>
      <div class="kv">
        <span class="k">总体</span><span>${doc.ok ? '✓' : '✗'} ${doc.ok ? '' : (doc.error || '部分检查未过（未配置模型目录属正常）')}</span>
        <span class="k">版本</span><span>${doc.version || '—'}</span>
        <span class="k">GPU</span><span>${gpu.name || '—'} CC${gpu.cc} ${gpu.support || ''}</span>
        <span class="k">显存</span><span>${gpu.vram_free_mb}/${gpu.vram_total_mb} MB</span>
        <span class="k">构建</span><span>cuda ${doc.build?.cuda_toolkit || '—'} · sm ${doc.build?.cuda_architectures || '—'}</span>
        <span class="k">ffmpeg</span><span>${doc.media?.ffmpeg ? '✓' : '✗'} / ffprobe ${doc.media?.ffprobe ? '✓' : '✗'}</span>
        <span class="k">模型根</span><span>${(doc.models?.roots || []).join('; ') || '—'}</span>
      </div>
      <pre class="log">${JSON.stringify(doc, null, 2).slice(0, 3000)}</pre></div>`);
    window.__openModal?.(box);
  };
  eng.querySelector('#e-log').onclick = async () => {
    const r = await api.engineLog(12000);
    window.__openModal?.(el(`<div class="col"><h3>引擎日志（尾部）</h3><pre class="log">${r.text || '(空)'}</pre></div>`));
  };
  right.appendChild(eng);

  const about = el(`<div class="card"><h3>关于分发</h3>
    <div class="muted">
      本目录即完整发行包：拷贝到其他电脑（Windows x64 + NVIDIA RTX 20/30/40/50）即可运行。<br><br>
      · 启动：双击 scripts\\start_webui.bat（免安装、免 Python 环境）<br>
      · 引擎：Tela 官方预编译二进制（engine\\，BUSL-1.1 许可，年营收 &lt;$100 万可免费商用）<br>
      · 模型：不随包分发 — 在上方填入各机器自己的 ComfyUI models 目录即可零拷贝复用<br>
      · 端口：自动避开 Windows 保留段；显存不足时引擎自动流式加载
    </div></div>`);
  right.appendChild(about);
  grid.appendChild(right);

  page.appendChild(grid);
}
