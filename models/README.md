# 模型下载与放置说明

> 模型不随公开仓库或 Release 包分发。发布包里的六个模型目录只保留空文件夹，你自己下载后放进去即可。
> 模型文件通常很大，请确认显卡/内存和磁盘空间，并遵守各模型作者的许可与使用条款。

下面是本项目在 **MiniMax H3 + Tela 0.5.26** 开发机上实际使用过的模型文件名，按用途整理。下载来源请以各模型发布页为准；名字相同但版本/量化不同的文件不一定能互换。

## 1. `diffusion_models/` — 主模型（DiT）

放主模型 `.safetensors`。建议下载：

- **`minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors`** — H3 混合主模型（首尾帧 + 参考图/参考视频路线），开发时综合使用较多，推荐优先尝试。
- `minimax_h3_ref2va_pruned_int8_convrot.safetensors` — 参考生视频+音频路线。
- `minimax_h3_fl2va_pruned_int8_convrot.safetensors` — 首尾帧路线。
- `minimax_h3_image_pruned_int8_convrot.safetensors` — 图片生成路线。
- `Minimax-h3_Singularity_x_10Eros-Max_PRISM_int8.safetensors` — 社区精调主模型（实际使用时按对应模型卡确认用途）。

## 2. `text_encoders/` — 文本编码器

建议放置与 H3 配套的文本编码器：

- **`qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`** — 开发机常用的 NVFP4 AWQ 文本编码器。
- `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` — int8 量化文本编码器备选。

## 3. `vae/` — VAE（视频、音频、超分配套）

- `minimax_h3_video_vae_int8_convrot.safetensors` — 视频 VAE，int8 轻量版。
- `minimax_h3_video_vae_fp16.safetensors` — 视频 VAE，FP16 版（显存更大）。
- **`minimax_h3_audio_vae_fp32.safetensors`** — H3 音频 VAE，生成音频需要。
- `relayvsr_flash_vae_x2_fp32.safetensors` — RelayVSR x2 超分配套的 VAE。
- `seedvr2_ema_vae_fp16.safetensors` — SeedVR2 超分配套的 VAE。

## 4. `vae_approx/` — 实时预览轻量解码器

- **`taeh3_decoder_int8.safetensors`** — TAEH3 实时预览解码器。放在这里可让 Tela 的 `auto` 预览使用 TAEH3；没有它时仍可用更轻的 `linear` 预览，不影响正式出片。

## 5. `upscale_models/` — 超分模型

- **`relayvsr_x2_lightx2v_int8_convrot.safetensors`** — RelayVSR x2 轻量超分模型。
- **`seedvr2_3b_int8_convrot.safetensors`** — SeedVR2 3B 超分模型。

超分对比界面使用这些模型；配套 VAE 放在上面的 `vae/`。没有超分模型时，生成、剪辑和合并功能仍可使用。

## 6. `loras/` — 加速 LoRA 与风格/其它 LoRA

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

## 建议的最小尝鲜组合

没有全部模型也能先试用基础生成：

1. `diffusion_models/` 放一个可用的 H3 主模型（例如 `minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors`）。
2. `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`。
3. `vae/minimax_h3_video_vae_int8_convrot.safetensors` + `vae/minimax_h3_audio_vae_fp32.safetensors`。
4. 想更快可以再加一个 `loras/accel/` 里的加速 LoRA，例如 `dmad_minimax_h3_8step_full_critic.safetensors` 或 `pika_h3_flex_ref2va.safetensors`；不想用则留空。
5. 实时预览可选：`vae_approx/taeh3_decoder_int8.safetensors`。
6. 超分可选：`upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors` 和/或 `seedvr2_3b_int8_convrot.safetensors`，以及配套 VAE。

## 放置后怎么用

1. 把上述文件按对应子目录放好；LoRA 保持 `accel/`、`cinema/`、`combat/` 子目录也可以。
2. 重新打开 Ccc Studio，在「模型与采样设置」里确认主模型和可用 LoRA 已出现在下拉列表。
3. 选择与你所用主模型、量化版本匹配的文本编码器和 VAE。不同量化/架构的权重不一定兼容，建议先用小分辨率、短帧数试一段。
4. 只要模型文件名符合 Tela 模型加载规则，目录可以自行增删，但不要删除整个 `models/` 目录；更新程序不会改它。

> 提醒：`models/` 里的权重可能受单独许可约束；本仓库只提供目录说明，不提供任何模型权重或下载加速。公开仓库/Release zip 不会包含这些文件。
