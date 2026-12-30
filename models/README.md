# 模型下载与放置说明

> 模型不随公开仓库或 Release 包分发。发布包里的模型目录只保留空文件夹，你自己下载后放进去即可（RefMod 等输出目录会在使用时自动生成）。
> 模型文件通常很大，请确认显卡/内存和磁盘空间，并遵守各模型作者的许可与使用条款。

下面是本项目在 **MiniMax H3 + Tela 0.6.1** 开发机上实际使用过的模型文件名，按用途整理。下载来源请以各模型发布页为准；名字相同但版本/量化不同的文件不一定能互换。

## 1. `diffusion_models/` — 主模型（DiT）

放主模型 `.safetensors`。建议下载：

- **`minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors`** — H3 混合主模型（首尾帧 + 参考图/参考视频路线），开发时综合使用较多，推荐优先尝试。
- `minimax_h3_ref2va_pruned_int8_convrot.safetensors` — 参考生视频+音频路线。
- `minimax_h3_fl2va_pruned_int8_convrot.safetensors` — 首尾帧路线。
- `minimax_h3_image_pruned_int8_convrot.safetensors` — 图片生成路线。
- **`ideogram_4.6_int8_convrot.safetensors`** — Ideogram 4.6 DiT（约 9.0GB，推荐 INT8；可选 `ideogram_4.6_bf16.safetensors` 约 18GB）。来自受许可门控的 `ideogram-ai/Ideogram-4.6-dev-Comfy`，需要先在 Hugging Face 接受许可。Ccc 的「🎨 Ideogram 4.6」工作室会优先到设置里关联的 ComfyUI `diffusion_models/` 找它，项目 `models/diffusion_models/` 只作回退；两处都没有时界面会明确提示缺这个文件。
- `Minimax-h3_Singularity_x_10Eros-Max_PRISM_int8.safetensors` — 社区精调主模型（实际使用时按对应模型卡确认用途）。
- **`fasth3_omniref_8step_pruned_int8_convrot.safetensors`** — FastH3 Omni 8-step PDD 主模型（22,213,723,064 字节，SHA256 `851b2dc9670ed864b7f1e951ac9da047d83b1c04ded9bfcc1a9e5bba0ee33f80`；来源 `FastVideo/FastH3-Omni-Comfy`，hf-mirror，MiniMax H3 Community License）。它是 INT8 ConvRot 的 32-bin PDD 模型，模型卡要求 8 步 euler/CFG 1/shift 12/3；该 Comfy 单文件没有 `pdd_sigmas`，Tela 不传 steps 时会默认 6 步，因此 Ccc 强制 `steps=8` 并清除 knots；Ccc 通过「🚀 FastH3 Omni」卡片使用，并将它从通用主模型下拉隐藏，避免普通 steps/knots 误配。
- **Viggle Remake 专用完整模型**（Remake 不能与普通主模型混用，也不能用 ComfyUI 的 3.5GB Viggle LoRA 代替）：
  - `viggle_remake_swap_pruned_int8_convrot.safetensors` — 换人 / 角色替换（约 20.97 GB，官方 INT8，全保真）。
  - `viggle_remake_edit_pruned_int8_convrot.safetensors` — 视频编辑（约 20.97 GB，官方 INT8）。
  - 两个 INT8 文件均为 20,970,379,616 字节；Ccc 模型下拉按 GiB 显示为约 19.53 GB（即 20.97 GB 十进制）。
  - 低显存档：`viggle-remake-swap-int4.safetensors` / `viggle-remake-edit-int4.safetensors`（每个约 11.77 GB，Tela 按 `w4a8` 加载；Ccc 会按文件名中的 `int4` 自动选量化）。本机当前安装的是官方 INT8 版。

## 2. `text_encoders/` — 文本编码器

建议放置与 H3 配套的文本编码器：

- **`qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`** — 开发机常用的 NVFP4 AWQ 文本编码器。
- `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` — int8 量化文本编码器备选。
- **`qwen3vl_8b_int8_convrot.safetensors`** — Ideogram 4.6 专用 Qwen3-VL-8B 文本编码器（约 8.8GB，INT8；可选 `qwen3vl_8b_bf16.safetensors` 约 16.4GB）。它只供 Ideogram 使用，不能替代 H3 的 32B 文本编码器；通常已经在 ComfyUI 的 `text_encoders/` 中。

### Plato Keys 小文本编码器（可选，支持 2B / 4B / 8B）

Ccc 的高级面板 **「🧠 Plato Keys（小文本编码器）」** 可临时把 32B 文本编码器换成 Qwen3-VL-2B/4B/8B，并加载对应的线性投影 key。小模型必须使用 Hugging Face 目录结构（`config.json`、tokenizer/preprocessor 配置、`model.safetensors` 或分片 `model-*.safetensors` + `model.safetensors.index.json`），不能只放一个没有配置的 `model.safetensors`。

- **`Qwen3-VL-2B-Instruct/`** — 官方 `Qwen/Qwen3-VL-2B-Instruct`（Apache-2.0）单文件编码器目录，`model.safetensors` 4,255,140,312 字节，SHA256 `7de1838c87a5349b016c26a1c3f7d2bc400a3d485f95ef39a7059ffd734977a0`；本机已安装。包含视觉塔，可用于图片参考。
- **`Qwen3-VL-4B-Instruct/`** — 官方 `Qwen/Qwen3-VL-4B-Instruct`（Apache-2.0）两分片编码器目录，本机已安装（`model-00001-of-00002.safetensors` 4,967,229,296 字节，SHA256 `30a01a0556622645a3cce87b655bbbbbc1f170c196099f1b666c93202c3339a9`；`model-00002-of-00002.safetensors` 3,908,490,048 字节，SHA256 `046296a2a387efb43b0c997d5833c789604d168834f6e0d3064bf7bb13d002a6`）；Tela 通过 `model.safetensors.index.json` 读取分片。
- 8B 可选：把官方 `Qwen3-VL-8B-Instruct` 的完整 HF 目录放到 `text_encoders/` 下同名目录即可；Ccc 模型扫描会自动识别 `2b/4b/8b` 目录并匹配 key。8B 约 15GB。4B/8B 都需要对应 key，不能用 2B key 代替。
- 小模型只会作为 Plato 专用选项出现，不会出现在普通 32B 文本编码器下拉中；HF 目录配置使用 `--quant text=bf16`，独立量化文件配置使用对应的 `--quant text=nvfp4` / `w4a8`，下一普通任务按签名自动恢复 32B。

### 量化 2B 编码器（`tela quantize` 生成）

- **`Qwen3-VL-2B-Instruct_nvfp4.safetensors`** — 本机用 Tela 官方 `tela quantize --in text_encoders/Qwen3-VL-2B-Instruct/model.safetensors --format nvfp4` 烘焙的自包含 2B NVFP4 编码器，1,918,753,944 字节，SHA256 `1fe74317851866bfa8a798a88dbb01a55810a3671e7839366f82eca795387382`；源模型与派生权重按 Apache-2.0。可配 `plato_keys/qwen3vl_2b_to_h3_32b_ridge.safetensors` 使用（`--text-encoder ... --quant text=nvfp4 --plato-key ...`）；在 RTX 4080 上加载会自动 BF16 反量化。Ccc 的 Plato Keys 高级面板已将其作为 `2b_nvfp4` 选项（`Qwen3-VL-2B NVFP4 + Plato key`）；原 `2b/4b` BF16 目录配置保持不变。

## 2b. `plato_keys/` — Plato Keys 投影与许可

- **`qwen3vl_2b_to_h3_32b_ridge.safetensors`**（42,022,140 字节，SHA256 `1e54784aa33dff3dfbef02a1722ada1e32a488aa6ddfdf8bfacaaeb792c7b85f`）— 2B→H3 5120 维 Ridge 投影（含视觉投影与 token0 sink）。
- `qwen3vl_4b_to_h3_32b_ridge.safetensors`（52,511,996 字节，SHA256 `b32b9d8dfc277b7cfa3f98b25f382e1a90b9146f0f944540dac54dfc267bd4aa`）— 4B→H3 投影（本机已安装，日志 `2560->5120 +vision +sink`）；`qwen3vl_8b_to_h3_32b_ridge.safetensors`（83,981,564 字节，SHA256 `a6f785d9ea219da6afff681029672d595da376ff27d046b00ae96dc811f60cc3`）为 8B 可选 key。
- 来源：`sfumato-ai/tela-showcase` 数据集的 `plato-keys/keys/`（hf-mirror），许可 **CC-BY-4.0**；小文本编码器来自官方 Qwen 仓库（Apache-2.0）。Ccc 只读取 key，不修改原模型。

## 3. `vae/` — VAE（视频、音频、超分配套）

- `minimax_h3_video_vae_int8_convrot.safetensors` — 视频 VAE，int8 轻量版。
- `minimax_h3_video_vae_fp16.safetensors` — 视频 VAE，FP16 版（显存更大）。
- **`minimax_h3_audio_vae_fp32.safetensors`** — H3 音频 VAE，生成音频需要。
- **`minimax_h3_image_vae_fp16.safetensors`** — H3-Image 的 2D Image VAE（约 1.17 GB）。`--image-vae auto` 会优先尝试 `ostris_h3_image_vae_fp16.safetensors`，找不到时使用此文件；没有 2D Image VAE 时 H3-Image 会退化到 3D 视频 VAE。Ccc 的 H3 图片工作流会自动切换 H3-Image 模型并加载此 VAE。
- `relayvsr_flash_vae_x2_fp32.safetensors` — RelayVSR x2 超分配套的 VAE。
- `relayvsr_flash_vae_x4_fp32.safetensors` — RelayVSR x4 超分配套的 VAE。
- `seedvr2_ema_vae_fp16.safetensors` — SeedVR2 超分配套的 VAE。
- **`flux2-vae.safetensors`** — Ideogram 4.6 使用的 Flux.2 VAE（约 321MB，32 通道）；通常已经在 ComfyUI 的 `vae/` 中。

## 3b. Ideogram 4.6 三件套与查找顺序

「🎨 Ideogram 4.6」工作室只需要以下三件文件，且**优先使用设置里关联的 ComfyUI 模型目录**：

| 组件 | 推荐文件（INT8） | 放到子目录 |
|---|---|---|
| DiT | `ideogram_4.6_int8_convrot.safetensors`（约 9.0GB） | `diffusion_models/` |
| 文本编码器 | `qwen3vl_8b_int8_convrot.safetensors`（约 8.8GB） | `text_encoders/` |
| VAE | `flux2-vae.safetensors`（约 321MB） | `vae/` |

Ccc 的实际查找顺序是：**设置里的 ComfyUI 模型目录 → 项目 `models/` → 两处都无则明确列出缺失文件并禁止生成**。同一来源内 INT8 优先于 BF16；也兼容 `clip/`、`unet/` 子目录。只要 ComfyUI 对应目录中已有文件，就不需要为了 Ccc 再复制一份到项目 `models/`；项目里的副本只是回退。

DiT 文件名兼容官方 `ideogram_4.6_int8_convrot.safetensors`，以及社区常见的 `ideogram-4.6-dev-INT8-ConvRot.safetensors`、`ideogram46_dev_int8_convrot.safetensors` 等 INT8-ConvRot 命名，下载后可直接放入，不必改名。**GGUF、W4A8、W6A8 主模型不是 Tela 的 Ideogram 加载格式**（Tela 0.6.1 的 `--quant dit` 只支持 `int8` / `bf16`）；这些文件适合其它推理端，不要为了 Tela 下载。

模型文件请从官方 gated 仓库 `ideogram-ai/Ideogram-4.6-dev-Comfy` 下载并保持原文件名；不需要单独下载 tokenizer（Tela 自带 Qwen2 tokenizer）。下载与使用须遵守 Ideogram 4.6 Non-Commercial Model Agreement。把文件补齐后，打开「🎨 Ideogram 4.6」点「重新扫描」即可，Ccc 不需要重启。

## 4. `vae_approx/` — 实时预览轻量解码器

- **`taeh3_decoder_int8.safetensors`** — TAEH3 实时预览解码器。放在这里可让 Tela 的 `auto` 预览使用 TAEH3；没有它时仍可用更轻的 `linear` 预览，不影响正式出片。

## 5. `upscale_models/` — 超分模型

- **`relayvsr_x2_lightx2v_int8_convrot.safetensors`** — RelayVSR x2 轻量超分模型。
- **`relayvsr_x4_int8_convrot.safetensors`** — RelayVSR x4 超分模型（约 5.16 GB，需配 `vae/relayvsr_flash_vae_x4_fp32.safetensors`）。
- **`seedvr2_3b_int8_convrot.safetensors`** — SeedVR2 3B 超分模型。
- **`seedvr2_7b_sharp_int8_convrot.safetensors`** — SeedVR2 7B Sharp INT8 超分模型（约 8.33 GB，需配 `vae/seedvr2_ema_vae_fp16.safetensors`）。也可用 `seedvr2_7b_int8_convrot.safetensors` 或 FP8/FP16 版本。

超分对比界面使用这些模型；配套 VAE 放在上面的 `vae/`。没有超分模型时，生成、剪辑和合并功能仍可使用。

## 5b. `latent_upscale_models/` — 潜空间放大 / 两阶段精修

- **`minimax_h3_latent_upscaler_3d_fp16.safetensors`**（约 0.64 GB）— H3 latent upscaler，经 Tela 0.6.1 本机实测可用于「潜空间放大/两阶段精修」的 refine、same_size 和 split。它从 ComfyUI 的 `latent_upscale_models/` 复制而来，张量结构（`conv_in`、`in_blocks.*`、`out_blocks.*`、`conv_out`、`norm_out`、`embed.*`）与 Tela 所需一致。
- ComfyUI 目录里的 `minimax_h3_latent_upscaler_3d_fp16_V2.safetensors` 也会出现在 Ccc 的模型列表里；Tela 官方文档中的文件名示例是 `minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors`，但加载不看文件名，而是读取张量布局。
- 在每组「🧪 Tela 官方高级功能 → 🧠 潜空间放大 / 两阶段精修」里选择模式：
  - **refine**：放大 + 用 `:denoise=` 精修（可加 `:steps=`、`:sampler=`、`:spark-warmup=`）。
  - **split**：两阶段 `S1+S2`（例如 `6+2`），总步数必须等于 S1+S2；不能与窗口化/ControlNet 同用。
  - **upscale_only**：只放大 latent，不二次采样。
  - **same_size**：`none:denoise=...` 同尺寸精修，不加载放大器模型。
- 目标尺寸 `:size=WxH` 或倍率 `:x<scale>` 二选一、可留空（默认 2×）；尺寸宽高需为 32 的倍数。

### TaoMate-RefVSR（可选，参考引导 2K 超分）

- **`upsampler.safetensors`**（1,382,224,896 字节）— TaoMate spatial-residual latent upsampler。放到 `latent_upscale_models/`；Tela 会从权重自动识别并启用 RefVSR（默认 sigma 0.5、2 步、x2）。
- **`adapter.safetensors`**（2,480,974,048 字节）— rank-128 Ref2VA LoRA。放到 `loras/TaoMate-RefVSR/adapter.safetensors`。在每组「🧠 潜空间放大」里选择它，或直接点「⚡ 应用 TaoMate-RefVSR 推荐参数」；本组只加载这个 adapter，下一组自动恢复项目 LoRA。
- 官方配置：`base_variant=Ref2VA`、`default_sigma=0.5`、`default_steps=2`、`default_scale=2`、`fps=24`、`inference_mode=full_clip`。需要 Ref2VA 主模型；对已有视频用「参考超分源视频」并添加参考图，画布原声会被锁定，界面会自动把本组帧数对齐到源视频帧数。
- 官方来源：`TaoLiveAIGC/TaoMate-RefVSR`（ModelScope 有同名文件，SHA256 与 HF LFS 一致）。

## 6. `model_patches/` — H3 ControlNet（可选）

- **`minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors`**（约 4.22 GB）：官方 H3 Fun ControlNet-Union v2 pruned INT8 权重，来源 `Kijai/MiniMax-H3-experimental` 的 `model_patches/`。
  放在 `models/model_patches/`（或 ComfyUI 的 `model_patches/`）后重新打开项目，在每组「🧪 Tela 官方高级功能 → ControlNet」里选择。
- 该功能要求 **pruned（带 adaln_basis）的 INT8/BF16** 模型；未 pruned 的文件会在渲染前被 Tela 拒绝。ControlNet 与窗口化、步缓存、ref-cache、ref-tokens pcrg、局部重绘/FaceFix 不兼容。
- H3 ControlNet 是可选功能；没有它，首尾帧、Extend、局部重绘、窗口化、RefMod 等其它能力仍可使用。

## 7. `loras/` — 加速 LoRA 与风格/其它 LoRA

目录可以保留下面的子分类，模型扫描器会递归扫描 `loras/`：

### `loras/accel/` — 加速 / 蒸馏 LoRA

- **`pika_h3_flex_ref2va.safetensors`**
- **`dmad_minimax_h3_4step_rank39.safetensors`**
- **`dmad_minimax_h3_8step_full_critic.safetensors`**
- `ref2v_turbo_4step.safetensors`
- `ref2v_turbo_8step_768p.safetensors`

### `loras/cinema/` — 电影感

- **`H3_Cinema_V2.0.safetensors`**

### `loras/combat/` — 动作/运动相关

- `H3_Combat_V2.safetensors`
- `H3_COMBAT_V3.safetensors`
- `Motion_Repair_V2.safetensors`
- `H3_speed_slider_1.1.safetensors`

### `loras/AnyFlow2/` — AnyFlow 2.0 4-step 专用适配器（Apache-2.0）

- **`anyflow2_h3_ref2va_33b_4step_bf16.safetensors`**（2,781,163,424 字节，SHA256 `edd7064a18d9d491be483fae8474800cd3d9a60ef6295c9b2d46493448251262`）— 目标基座 H3-Ref2VA-33B，默认 4 步，`horizon_final_step_scale=0.6`。
- **`anyflow2_h3_t2va_33b_4step_bf16.safetensors`**（2,781,163,424 字节，SHA256 `22234786c8abab54e06c4dabfc848ab0815b4b06f298be05184a053f563d5f9e`）— 目标基座 H3-T2VA-33B，默认 4 步，`horizon_final_step_scale=0.5`。
- 这两个文件只通过生成组高级面板的 **「⚡ AnyFlow 2.0（4 步加速）」** 使用：Ccc 会自动切到推荐的 H3 Ref2VA / FL2VA 基座并只加载对应适配器（`:fold`），强制 euler / 4 步 / CFG 1 / shift 12/3 / spark；它们会从通用“其它 LoRA”列表中隐藏，避免手动选择绕过强制参数。来源：`sfumato-ai/AnyFlow2-H3-safetensors`（hf-mirror），上游 Apache-2.0。

### `loras/pi-H3/` — pi-H3 1.5 DWD 无 VAE 适配器

- **`pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors`**（2,192,176,240 字节，SHA256 `107f17aa1b6e4e228f0fdfd7620090546c6b23fdc6a90d515a33dcfff7b7f3a6`）— 4 步 DWD。
- **`pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors`**（2,192,176,240 字节，SHA256 `486ec7a69badeafadc12876c6a45321f83dcbfb55775dd4f222e04657a3a9a5c`）— 2 步 DWD。
- 这两个适配器来自 `Lakonik/pi-H3`（经 hf-mirror 下载，文件大小与 SHA256 均与 HF LFS 一致），适用 **MiniMax H3 Community License**（H3 模型衍生，不是 Apache-2.0；见仓库内 `LICENSE.md`）。官方模型卡说明所有适配器支持文本、首帧、尾帧条件；官方建议使用 DWD 版本。INT8 ConvRot 文件名在模型卡中标注“for ComfyUI only”，但 Tela 0.6.1 的 `--dwd-adapter` 能直接加载；本机已实测 2/4 步输出与音频。
- 仅通过高级面板的 **「🎞 pi-H3 1.5 DWD（无 VAE 直出）」** 使用：Ccc 临时切到纯 H3 FL2VA 基座 `minimax_h3_fl2va_pruned_int8_convrot.safetensors`，以 serve 启动默认 `--dwd-adapter` 加载（不加载项目 LoRA），强制 piflow / 2 或 4 步 / CFG 1 / shift 12/3 / spark，下一普通任务自动重启恢复项目模型。DWD 直接预测视频像素并跳过 Video VAE（`decode=dwd_head: SolH3DWDHead`）。不支持图片/视频/音频参考、RefMod、pins、ControlNet、窗口化、局部重绘/FaceFix、Extend、Remake、Latent/TaoMate、Guidance/SLG/Dial、Dub、无缝与外部音轨。适配器从通用 LoRA 列表隐藏。

### `loras/codecopsd_minimax_h3_ref2va.safetensors` — CodecOPSD 参考剪枝 `:ref` LoRA

- **`codecopsd_minimax_h3_ref2va.safetensors`**（2,620,463,888 字节，SHA256 `6836d3496613f806e2c3bd69b81e267c9f8741a0bb9ef24ad1ea3692ed1b79c8`，v1.0）— 来自 `HikariDawn/CodecOPSD-H3-Ref2VA`（hf-mirror，文件大小/SHA256 与 HF LFS 一致）。LoRA 权重是 MiniMax H3 模型衍生，按 **MiniMax H3 Community License** 分发；上游 CodecOPSD 代码/算法按其自身许可，说明与许可原文见 `CodecOPSD-README.md` / `CodecOPSD-LICENSE.txt` / `CodecOPSD-NOTICE.txt` / `CodecOPSD-config.json`。
- 用法：生成组「🔎 参考素材高级控制」的 `ref-tokens` 选 `codec`；Ccc 自动以 `--lora codecopsd_minimax_h3_ref2va.safetensors:1.0:ref` 加载（可与项目加速 LoRA 共存），并调用带 `codec_gazer` 的引擎。该 LoRA 不会出现在通用“其它 LoRA”列表中；不支持 ControlNet、窗口化、AnyFlow 2.0、pi-H3 DWD、FastH3 Omni、Viggle Remake、原生多镜头与 Latent 交接。需要 `codec_gazer` 引擎（本机 `engine/bin/tela.exe` 已升级，`doctor --json` 返回 `codec_gazer=true`）。

## 7b. `dials/` — H3 Dials 转向向量

这些是小型（约 14–18 KB）的 MiniMax H3 prompt-space steering vectors，不是 LoRA：不能放进普通“其它 LoRA”选择器，Ccc 会单独扫描 `models/dials/`（也兼容 Tela 的 `loras/dials/` 回退位置，但该位置会从通用 LoRA 列表隐藏）。本机已下载 `MATLOWAI/H3-Dials` 的 23 个 `.safetensors`（共 365,272 字节；10 个 experimental + 13 个常用/evil），全部与 HF LFS SHA256 一致，来源为 `MATLOWAI/H3-Dials`（hf-mirror），许可为 **MiniMax H3 Community License**；同目录附 `H3-Dials-README.md`、`H3-Dials-LICENSE.txt`、`H3-Dials-NOTICE.txt` 与完整 `H3-Dials-SHA256SUMS.txt`。

- 常用组：`h3_arcane_sigils`、`h3_aura`、`h3_blur_moving_edges_hook`、`h3_colour_drain`、`h3_dramatic_light` 与 `h3_evil_{cold,corrupted,creepy,dread,impish,seductive,sinister,unhinged}`。
- experimental 组：`h3_x_{datamosh,film_artifact,memory_present,oil_pixel,order_entropy,owl_octopus,silentfilm_cyberpunk,sinister_noview,template_placebo,vhs}`。
- 用法：高级面板 **「🎛 H3 Dials（转向向量 / Dial Rack）」** 添加最多 8 个 Dial，分别设置强度 `-10..10` 与 `hold`；负值偏向提示词对的 A 侧，正值偏向 B 侧。单个 Dial 也可用原始 `dial` 文本框，例如 `h3_dramatic_light:0.5:hold`；两种入口二选一。
- 兼容性：不能与 Viggle Remake / AnyFlow 2.0 / pi-H3 DWD / 窗口化 / ControlNet / 局部重绘·FaceFix / 原生多镜头同时使用。极端强度可能改变身份、动作或音频（模型卡对部分 evil/experimental Dial 有明确警告）；先从小值 ±0.5 试起。

## 8. `refmods/` — RefMod 参考潜变量（自动生成）

不需要手动下载。打开 Ccc Studio 后点击顶栏 **🧩 RefMod**，上传图片/视频/音频即可烘焙；文件保存为 `models/refmods/<name>.safetensors`（旁边还有同名 `.json` 记录名称/概念/description/dtype/size/mask 等元数据）。烘焙弹窗支持官方 `description`、可选全局 `size`（`WxH` / `Xmp`）与 `mask` 图片上传；mask 统一作用于本批所有视觉来源，纯音频来源不使用。烘焙任务会进入队列并在执行前释放引擎显存。烘焙完成后可在每个生成组的「🧪 Tela 官方高级功能 → RefMod」里选择，按 `name:强度:份数` 使用。

## 9. `hessians/` — Hessian 校准采集（自动生成）

不需要手动下载。在顶栏 **📦 模型配方 → 🧪 量化烘焙** 的「Hessian 校准数据」卡片中点击 **采集 Hessian…**，选择 H3-Image 或 H3 视频的原始 INT8/BF16 checkpoint，填写校准提示词、尺寸与 Seed（视频还可设帧数），可选采样步数默认 6/25。提示词每行一条（最多 16 条），每条独立完整采样并累积到同一目录的 manifest（clips 递增）；耗时随条数增加，但校准数据磁盘占用不会成倍增加。Ccc 会创建 `hessian` 队列任务并调用 Tela 官方 `--capture-hessians`，在真实渲染中采集 200 层 DiT；输出保存到 `models/hessians/<任务ID>/`，包含 `video/manifest.json`、`video/block_00.bin..block_49.bin`、根 `h3-act-scales.safetensors`、`act_samples.safetensors`、每个 clip 的 capture latent，H3 视频还会生成 `audio/` 双组数据，并附 `ccc-hessian.json` 侧车。H3-Image 约 30.9GiB，H3 视频约 61.7GiB；H3 视频 `video+audio` 双组路径已本机验证。采集是长时 I/O 密集任务，任务开始前会检查磁盘余量，失败/取消/服务重启会清理未完成目录。

采集完成后，量化弹窗的 Hessian 下拉会列出校准目录；`tela quantize --hessians <目录>` 只接受与当前量化源 checkpoint 相同的校准数据（跨微调/模型迁移会被 Ccc 拒绝）。校准目录可在队列记录中删除，删除记录并删除文件会安全移除 `models/hessians/` 下的整个任务目录。

## 本次本机新增模型（SHA256 校验）

2026-12-27/28 开发机补齐的模型；除特别说明外均来自 ModelScope 的官方同名仓库文件（路径与 HF 相同），并已与 Hugging Face LFS 的 SHA256 比对一致：

| 文件 | 字节数 | SHA256 |
|---|---:|---|
| `upscale_models/relayvsr_x4_int8_convrot.safetensors` | 5,164,179,952 | `21303b3c5f9ab4e1fd3fe00df5dd2e0b343f0cf2e3d269e03a9872000a313a2e` |
| `vae/relayvsr_flash_vae_x4_fp32.safetensors` | 127,759,784 | `7b8b8c99275fd5c4501b0589cc7b4c4506456a5df83160ef4e207e147b30f714` |
| `upscale_models/seedvr2_7b_sharp_int8_convrot.safetensors` | 8,334,897,976 | `db48be2f1cc7e36b01a2aa529810f5d9c6a971edd29be225cf1b0eb18d51c366` |
| `latent_upscale_models/minimax_h3_latent_upscaler_3d_fp16.safetensors` | 690,592,672 | `043e5a48e161610ef6c3ea974645220354d06fa618abca15f76d084812eb55c2`（从本机 ComfyUI 复制） |
| `latent_upscale_models/upsampler.safetensors` | 1,382,224,896 | `f7f439ad819d257f2c1615fd7bf2b82872f15ad27d1dfc7d831c711c33660d64` |
| `loras/TaoMate-RefVSR/adapter.safetensors` | 2,480,974,048 | `c23399f5b9d848308f9620cbb2f62b711f797b379d649d5b00df3c4061b71f86` |
| `vae/minimax_h3_image_vae_fp16.safetensors` | 1,168,505,312 | `d80e9c2e5cfc9844869961ff5a58c9a9e52182df6bfb30b26018dd7f348721af`（从本机 ComfyUI 复制，与 HF `Comfy-Org/MiniMax-H3-Image` 的 LFS SHA256 一致） |
| `diffusion_models/viggle_remake_swap_pruned_int8_convrot.safetensors` | 20,970,379,616 | `7ba8cf79f8f09944f743f99b69d85300a70a4bc9493156cb1fff3a68a9716a47` |
| `diffusion_models/viggle_remake_edit_pruned_int8_convrot.safetensors` | 20,970,379,616 | `ff13b0b61d1e0e702e21de6a2bbc284b9e0006a31f3cd047daec303dab6b3155`（已与 HF LFS 核对一致） |
| `loras/AnyFlow2/anyflow2_h3_ref2va_33b_4step_bf16.safetensors` | 2,781,163,424 | `edd7064a18d9d491be483fae8474800cd3d9a60ef6295c9b2d46493448251262`（官方 `sfumato-ai/AnyFlow2-H3-safetensors`，hf-mirror，Apache-2.0） |
| `loras/AnyFlow2/anyflow2_h3_t2va_33b_4step_bf16.safetensors` | 2,781,163,424 | `22234786c8abab54e06c4dabfc848ab0815b4b06f298be05184a053f563d5f9e`（同上） |
| `loras/pi-H3/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors` | 2,192,176,240 | `107f17aa1b6e4e228f0fdfd7620090546c6b23fdc6a90d515a33dcfff7b7f3a6`（官方 `Lakonik/pi-H3`，hf-mirror，MiniMax H3 Community License） |
| `loras/pi-H3/pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors` | 2,192,176,240 | `486ec7a69badeafadc12876c6a45321f83dcbfb55775dd4f222e04657a3a9a5c`（同上） |
| `text_encoders/Qwen3-VL-2B-Instruct/model.safetensors` | 4,255,140,312 | `7de1838c87a5349b016c26a1c3f7d2bc400a3d485f95ef39a7059ffd734977a0`（官方 `Qwen/Qwen3-VL-2B-Instruct`，hf-mirror，Apache-2.0） |
| `plato_keys/qwen3vl_2b_to_h3_32b_ridge.safetensors` | 42,022,140 | `1e54784aa33dff3dfbef02a1722ada1e32a488aa6ddfdf8bfacaaeb792c7b85f`（`sfumato-ai/tela-showcase`，hf-mirror，CC-BY-4.0） |
| `text_encoders/Qwen3-VL-4B-Instruct/model-00001-of-00002.safetensors` | 4,967,229,296 | `30a01a0556622645a3cce87b655bbbbbc1f170c196099f1b666c93202c3339a9`（官方 `Qwen/Qwen3-VL-4B-Instruct`，Apache-2.0） |
| `text_encoders/Qwen3-VL-4B-Instruct/model-00002-of-00002.safetensors` | 3,908,490,048 | `046296a2a387efb43b0c997d5833c789604d168834f6e0d3064bf7bb13d002a6`（同上） |
| `plato_keys/qwen3vl_4b_to_h3_32b_ridge.safetensors` | 52,511,996 | `b32b9d8dfc277b7cfa3f98b25f382e1a90b9146f0f944540dac54dfc267bd4aa`（`sfumato-ai/tela-showcase`，CC-BY-4.0） |
| `dials/*.safetensors`（23 个） | 365,272 | 逐个 SHA256 见 `dials/H3-Dials-SHA256SUMS.txt`（`MATLOWAI/H3-Dials`，hf-mirror，MiniMax H3 Community License） |
| `diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors` | 22,213,723,064 | `851b2dc9670ed864b7f1e951ac9da047d83b1c04ded9bfcc1a9e5bba0ee33f80`（`FastVideo/FastH3-Omni-Comfy`，hf-mirror，MiniMax H3 Community License） |
| `text_encoders/Qwen3-VL-2B-Instruct_nvfp4.safetensors` | 1,918,753,944 | `1fe74317851866bfa8a798a88dbb01a55810a3671e7839366f82eca795387382`（本机用 `tela quantize` 从官方 2B 编码器生成；Apache-2.0） |
| `loras/codecopsd_minimax_h3_ref2va.safetensors` | 2,620,463,888 | `6836d3496613f806e2c3bd69b81e267c9f8741a0bb9ef24ad1ea3692ed1b79c8`（`HikariDawn/CodecOPSD-H3-Ref2VA`，hf-mirror，MiniMax H3 Community License） |

## 建议的最小尝鲜组合

没有全部模型也能先试用基础生成：

1. `diffusion_models/` 放一个可用的 H3 主模型（例如 `minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors`）。
2. `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`。
3. `vae/minimax_h3_video_vae_int8_convrot.safetensors` + `vae/minimax_h3_audio_vae_fp32.safetensors`。
4. 想更快可以再加一个 `loras/accel/` 里的加速 LoRA，例如 `dmad_minimax_h3_8step_full_critic.safetensors` 或 `pika_h3_flex_ref2va.safetensors`；不想用则留空。
5. 实时预览可选：`vae_approx/taeh3_decoder_int8.safetensors`。
6. 超分可选：`upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors`、`relayvsr_x4_int8_convrot.safetensors`、`seedvr2_3b_int8_convrot.safetensors` 和/或 `seedvr2_7b_sharp_int8_convrot.safetensors`，以及配套 VAE（RelayVSR x4 需 `relayvsr_flash_vae_x4_fp32.safetensors`）。
7. 高级功能可选：`model_patches/minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors`（ControlNet）；`latent_upscale_models/minimax_h3_latent_upscaler_3d_fp16.safetensors`（潜空间放大）；首帧/尾帧需要 `minimax_h3_fl2va_pruned_int8_convrot.safetensors` 或 `minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors`。
8. 换人 / 视频编辑可选：`diffusion_models/viggle_remake_swap_pruned_int8_convrot.safetensors` 和/或 `viggle_remake_edit_pruned_int8_convrot.safetensors`（每个约 20.97 GB）；显存较紧时可用对应的 INT4 文件（每个约 11.77 GB，自动按 w4a8 加载）。
9. TaoMate-RefVSR 可选：`latent_upscale_models/upsampler.safetensors` + `loras/TaoMate-RefVSR/adapter.safetensors`（需要 Ref2VA 主模型；也可先用 `minimax_h3_latent_upscaler_3d_fp16.safetensors` 体验普通潜空间放大）。
10. H3-Image 图片生成可选：`diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors` + `vae/minimax_h3_image_vae_fp16.safetensors`；使用与 H3 视频相同的 32B 文本编码器（`text_encoders/qwen3vl_32b_*`）。
11. AnyFlow 2.0 4-step 可选：`loras/AnyFlow2/anyflow2_h3_ref2va_33b_4step_bf16.safetensors`（配 Ref2VA 基座）和/或 `anyflow2_h3_t2va_33b_4step_bf16.safetensors`（配 H3 FL2VA/T2VA 基座）。
12. pi-H3 1.5 DWD 可选：`loras/pi-H3/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors` 和/或 `pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors`；配纯 H3 FL2VA 基座 `diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors`（DWD 跳过 Video VAE，仍需要 Audio VAE 生成同步音频）。
13. Plato Keys 小文本编码器可选：`text_encoders/Qwen3-VL-2B-Instruct/`（完整 HF 目录）+ `plato_keys/qwen3vl_2b_to_h3_32b_ridge.safetensors`；4B/8B 可把对应官方 HF 目录与 `qwen3vl_{4b,8b}_to_h3_32b_ridge.safetensors` 放入同样位置。
14. H3 Dials 可选：把 `*.safetensors` 放到 `dials/`（本机已下载官方 `MATLOWAI/H3-Dials` 的 23 个），然后在每组高级面板的「🎛 H3 Dials」里添加/调强度。
15. FastH3 Omni 可选：`diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors`（8 步 PDD，复用现有 32B 文本编码器与 VAE；通过「🚀 FastH3 Omni」卡片使用）。
16. Ideogram 4.6 可选：`diffusion_models/ideogram_4.6_int8_convrot.safetensors` + `text_encoders/qwen3vl_8b_int8_convrot.safetensors` + `vae/flux2-vae.safetensors`（三件缺一不可；优先放在设置里关联的 ComfyUI 对应目录，项目 `models/` 只是回退）。

## 放置后怎么用

1. 把上述文件按对应子目录放好；LoRA 保持 `accel/`、`cinema/`、`combat/` 子目录也可以。
2. 重新打开 Ccc Studio，在「模型与采样设置」里确认主模型和可用 LoRA 已出现在下拉列表。
3. 选择与你所用主模型、量化版本匹配的文本编码器和 VAE。不同量化/架构的权重不一定兼容，建议先用小分辨率、短帧数试一段。
4. 只要模型文件名符合 Tela 模型加载规则，目录可以自行增删，但不要删除整个 `models/` 目录；更新程序不会改它。

> 提醒：`models/` 里的权重可能受单独许可约束；本仓库只提供目录说明，不提供任何模型权重或下载加速。公开仓库/Release zip 不会包含这些文件。
