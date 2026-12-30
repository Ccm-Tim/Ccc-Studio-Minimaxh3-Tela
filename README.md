# Ccc Studio-Minimaxh3-Tela

> **⚠️ 个人测试用的实验性半成品，仅供学习交流。**
> 这个项目还在持续开发完善，功能、界面、接口都可能随时调整，不保证稳定或兼容旧数据。
> 感兴趣的可以下载尝鲜；请先备份自己的项目、模型与生成结果。

基于 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) 推理引擎的本地 AI 视频创作工作台：项目工作台（Ccc Studio）+ 旧 WebUI 备用入口。生成、参考素材、实时预览、剪辑、合并、超分对比都在本地运行；不需要安装 Python/CUDA 运行环境，使用完整 Windows 包解压即可。

- 当前公开版本：**v0.1.13**（见 [CHANGELOG.md](CHANGELOG.md)）
- 仓库：<https://github.com/Ccm-Tim/Ccc-Studio-Minimaxh3-Tela>
- 模型放置说明：[models/README.md](models/README.md)

## 下载与第一次打开

### 推荐：下载完整 Windows 尝鲜包

到仓库的 **[Releases](https://github.com/Ccm-Tim/Ccc-Studio-Minimaxh3-Tela/releases)** 页面下载：

- `Ccc-Studio-Minimaxh3-Tela-v0.1.13-windows-full.zip`：完整可运行包（含内嵌 Python、Tela 0.6.1 通用引擎（sm_86/89/120）、FFmpeg 和程序代码；**不含任何模型权重或用户素材**）。
- 仓库源码（本页的 Code / zip）：只有程序代码、图标、启动脚本和文档，方便查看和 Review；需要自己准备运行环境。
- 较大的运行库二进制因为 GitHub 单文件大小限制，不放进 Git，只放在 Releases。

解压后建议把文件夹放在 **纯 ASCII 路径**下（例如 `D:\CCai-Minimaxh3-TeLa`；Tela 在 Windows 对非 ASCII 模型路径敏感）。不要在压缩包里直接运行。

1. 按 [models/README.md](models/README.md) 下载模型，把文件放进对应的 `models/` 子目录（`diffusion_models`、`text_encoders`、`vae`、`vae_approx`、`upscale_models`、`loras`）。
2. 双击根目录或 `scripts\` 里的 `创建桌面快捷方式.bat`，生成 **Ccc Studio** 和 **旧WebUI** 两个本地快捷方式到桌面/根目录；也可以直接运行 `scripts\start_webui.bat` 打开调试控制台启动。
3. 点 **Ccc Studio** 快捷方式打开项目工作台（`/projects.html`）。首次加载模型可能需要几分钟；首次启动不会预占全部显存。
4. 旧 WebUI 是备用入口，部分旧功能还在整理中，日常推荐用 Ccc Studio 项目工作台。
5. 若从终端或自动化工具启动/重启后端，建议用 `powershell -ExecutionPolicy Bypass -File scripts\start_backend_independent.ps1`：它通过 Windows WMI 启动同一个官方 launcher，后端父进程为 `WmiPrvSE.exe`，不会随调用者终端或自动化工具退出而被回收。

> 完整包包含的 FFmpeg、Tela 等第三方组件各有自己的许可，见 [NOTICE.md](NOTICE.md)。模型授权请以各模型作者为准。

## 显卡与驱动要求

- 随包引擎为 **Tela v0.6.1 本地补丁构建**，包含 `sm_86` / `sm_89` / `sm_120`（含 Blackwell `sm_120a`）内核，支持 **RTX 30 / 40 / 50 系** NVIDIA 显卡（如 RTX 3060/3090、RTX 4080/4090、RTX 5080/5090）；不含 RTX 20 系（`sm_75`）内核。
- 需要安装支持 CUDA 12.8 及以上的 NVIDIA 显卡驱动（Windows 上一般为 R570 或更新；RTX 50 系请使用最新驱动）；不需要单独安装 CUDA Toolkit。
- 推荐 16GB 显存 + 32GB 内存起步。12GB 及以下显存运行推荐的 INT8 H3 组合容易 OOM，需要降低分辨率/帧数或改用更低显存档位。
- 实际可用性还取决于显存/内存和模型量化组合；首次使用请先用短低分辨率样片试跑。
- ControlNet 需在 `models/model_patches/`（或 ComfyUI 的 `model_patches/`）放 H3 专用 pruned INT8/BF16 模型；首尾帧需 FL2VA/混合主模型；RefMod 烘焙结果保存在 `models/refmods/`。
- Viggle Remake 需要专用完整模型（官方 INT8 约 20.97 GB/个，或低显存档 INT4 约 11.77 GB/个），不能把普通主模型或 3.5GB Viggle LoRA 当作 Remake 模型；Ccc 会按任务临时切换 Remake 模型/量化并停用 LoRA。潜空间放大可用兼容的 `models/latent_upscale_models/minimax_h3_latent_upscaler_3d_fp16.safetensors`；RelayVSR x4 与 SeedVR2 7B 需要各自模型和配套 VAE。

## 模型：不在仓库里

公开仓库和 Release 包都**不含任何模型文件**。`models/` 下只有分类空目录和一份填写建议：

```text
models/
├─ README.md                ← 建议下载的文件名、用途和放置位置
├─ diffusion_models/        主模型（DiT）
├─ text_encoders/           文本编码器
├─ loras/                   加速 LoRA / 风格 LoRA
├─ upscale_models/          RelayVSR / SeedVR2 超分模型
├─ latent_upscale_models/   H3 潜空间放大器
├─ model_patches/           ControlNet 等模型补丁
├─ refmods/                 RefMod 烘焙输出（自动生成）
├─ vae/                     视频 VAE、音频 VAE、超分配套 VAE
└─ vae_approx/              TAEH3 实时预览解码器
```

建议的入门组合（详细文件名与备选见 [models/README.md](models/README.md)）：

- `diffusion_models/minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors`
- `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`
- `vae/minimax_h3_video_vae_int8_convrot.safetensors`
- `vae/minimax_h3_audio_vae_fp32.safetensors`
- 可选：`vae_approx/taeh3_decoder_int8.safetensors`、`upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors`、`upscale_models/relayvsr_x4_int8_convrot.safetensors`、`upscale_models/seedvr2_3b_int8_convrot.safetensors`、`upscale_models/seedvr2_7b_sharp_int8_convrot.safetensors`、`latent_upscale_models/minimax_h3_latent_upscaler_3d_fp16.safetensors`
- 可选 LoRA：`loras/accel/pika_h3_flex_ref2va.safetensors`、`loras/accel/dmad_minimax_h3_8step_full_critic.safetensors`、`loras/accel/dmad_minimax_h3_4step_rank39.safetensors`、`loras/cinema/H3_Cinema_V2.0.safetensors` 等

想复用自己已有的 ComfyUI 模型，可以在设置里填写 ComfyUI 的 models 目录；但请确认文件名、量化和 VAE 配套关系。修改模型配置后先用低分辨率、短帧数试跑。

> **Cobijada H3 Hybrid 兼容副本不在仓库里**：社区版 Cobijada 的 INT8 量化说明只写在 safetensors metadata，Tela 0.5.26 直接加载会报缺 `.comfy_quant`。仅补 200 个量化标记、不改权重的兼容副本和 Tela 用法见 [Hugging Face 模型卡](https://huggingface.co/CCmTim/Cobijada_H3_Hybrid_Uncensored_Tela_INT8)（公开直下，需遵守 MiniMax H3 许可的地域与用途条件）。

## 检查更新

项目根目录有双击就能用的更新检查器：

- `检查更新.bat`（英文别名 `check_update.bat`）
- 实际逻辑：`tools\updater\update.py`，只依赖 Python 标准库。

更新器访问 GitHub Release 的最新版本，一次检查两类更新：

- **程序本体更新**：比较根目录 `VERSION` 与 Release 标签；有新版时确认后下载 Release 源码包，只替换 `app/`、`assets/`、`scripts/`、`tools/updater/`、`旧启动器（备用）/`，以及根目录的启动脚本、文档和 `VERSION`。
- **Tela 引擎更新**：Release 同时提供 `engine_release.json` 清单和对应引擎 zip 时，更新器比较本机 `engine/engine.json` 与清单的版本/构建/SHA256；不一致时提示引擎更新（版本变化时通常约 500–600 MB）。确认后下载并校验整包 SHA256 与每个引擎文件，再整体替换 `engine/`；旧引擎先完整备份到项目根目录的 `engine.ccai-backup-*`，替换或校验失败会自动恢复。以后换引擎（包括 30/40/50 系通用内核）都不用手动下载完整包。
- 程序与引擎同时有更新时，一次确认依次安装；其中任一步失败会自动回滚本次已改动的部分。检测到本地后端服务或 `tela.exe` 仍在运行、或队列里有任务时会中止并提示先停止，不会强行覆盖正在使用的文件。点“否”不会下载任何更新包，只检查不会修改文件。
- **更新器不会触碰**：`models/`（所有模型全部保留）、`projects/`、`outputs/`、`config.json`、`提示词库/`、`runtime/`、`tools/ffmpeg/`。这些路径在更新前后做指纹校验，任何变化都会中止并恢复程序文件；只有经过清单校验的引擎更新才会改动 `engine/`。程序备份在 `%LOCALAPPDATA%\CccStudioUpdater\backups\`，旧引擎备份保留一份在项目根目录。更新不需要重新下载模型。

更新前请先在 Ccc Studio 顶栏点击 **停止服务**（会先停 Tela 引擎再退出后端），并等任务完成或取消。**旧版本（例如 v0.1.10）第一次点“检查更新”只会先把程序升级到带新更新器的版本；再点一次“检查更新”就会检测并更新引擎。** 之后的新版本可以一次点击完成程序 + 引擎更新。更新器与发布资产规格、旧引擎回滚/中断恢复细节见 [tools/updater/README.md](tools/updater/README.md) 和 [tools/release/README.md](tools/release/README.md)。

## 主要功能

- **项目卡片墙**：新建、进入、导入/导出项目；项目参数自动保存，也可 Ctrl+S；卡片拖动排序、搜索、创建/更新时间筛选与排序。
- **完整项目导出/导入**：导出 ZIP 的 `assets/` 包含 `anchors/`、`inbox/`、`merged/`、`refs/`、`upscaled/`、`videos/` 六个目录和 `project.json`，视频/图片等文件的子目录层级原样保留；导入时全部恢复，并把 clips、生成组、合并输出目录及 `/pmedia` URL 改写到新项目，旧的 `outputs/uploads` 参考素材也会一并带入 `refs/`。
- **项目文件夹快捷入口**：项目卡片墙右上角「📁 打开项目目录」打开 `projects/` 根目录；每张项目卡片「删除项目」上方的 📁 按钮直接打开该项目文件夹（显示 `anchors`、`inbox`、`merged`、`refs`、`upscaled`、`videos` 与 `project.json`）。
- **创建项目与文件夹命名**：点「＋ 创建新项目」先在弹框中填写项目名称，确定后才进入项目；中文标题保持中文显示，文件夹名用「创建日期_英文/拼音」（如 `2026-12-26_ceshixiangmu`），非法 Windows 字符会被提示并阻止创建，同名自动追加 `_2`。旧项目的 `proj_…` 编号继续兼容。
- **新项目默认采样**：新建项目默认 `K采样器 er_sde`、CFG `1`，并勾选「自定义采样曲线」预设 `4 · 10步 Sigmas（吃猪侠）`（Steps 由 Sigma 点数自动显示 10）；已有项目不会被改写。
- **调度器预设与 ComfyUI Shift 对齐**：ComfyUI 的 `MiniMaxH3SigmaShift` 先把 `shift_video`（默认 12）应用到 `model_sampling` 的 1000 格 sigma 网格，`BasicScheduler` 的 simple / karras / exponential / beta57 / beta 都在这个已 shift 的网格上计算。Ccc 的这 5 个预设现在按当前 Shift 视频值复刻 ComfyUI：8 步 + 12/3 下 simple 为 `1,0.9882,0.973,0.9524,0.9231,0.878,0.8,0.6316,0`，beta57 为 `1,0.9898,0.9686,0.9327,0.8719,0.7635,0.5631,0.2353,0`（修复前分别是未 shift 的 `1,0.875,…,0.125,0` 与 `1,0.8894,…,0.0244,0`）；karras / exponential 的起点 `sigma_min` 也随 shift 变为约 `0.0119`（原先误用 0.001）。对这 5 个预设，提交会保留完整 Shift：video 半值用于换算 knots，audio 半值仍传给 Tela 作为音频 shift。`simple_shift6` 固定使用 shift=6，`H3 渐进 V2` 是 TelaCanvas 经验曲线、不是 ComfyUI 调度器；自定义 Sigma 的视频 sigma 用手填值，但 Shift 仍用于音频映射。与 ComfyUI 对比时还需固定相同 seed，并留意 text encoder、VAE 解码、Spark 注意力和参考视频缩放并不相同。
- **Simple Shift6 预设与自定义 Sigma 曲线**：调度器预设新增 `Simple Shift6 (shift=6; steps=8)`，8 步即 `1,0.976744,0.947368,0.909091,0.857143,0.782609,0.666667,0.461538,0` 的曲线；其下方可勾选「自定义采样曲线」并填写自己的 sigma 序列，勾选后视频 sigma 改用手填序列并覆盖调度器预设，**Shift 仍用于音频映射**（与 ComfyUI 的 `MiniMaxH3SigmaShift` 在自定义 sigmas 下的行为一致），取消勾选则回到上面的调度器预设。项目工作台会校验序列（0–1、严格递减、末尾 0）；步数由 sigma 数量−1 自动决定，勾选自定义时 Steps 输入框会禁用并跟随显示实际步数。旁边新增 Sigma 预设下拉：5 步（配 DMAD）、Viggle Remake Edit 6 步、8 步、10 步 / 12 步 / 15 步（吃猪侠），以及「7 · 自定义」；选预设会自动勾选并填入，选自定义会清空手填。
- 选中固定的 **H3 渐进 V2** 预设时，Steps 自动锁定为 15 并禁用（曲线固定 16 节点，手动改 steps 不生效）；改回其他预设会恢复可编辑。
- **模型设置安全应用**：「应用模型设置」只在 checkpoint/LoRA 组合真的变化且没有运行中/排队任务时才重启 Tela；仅改调度器、steps、CFG、K采样器等不会重启。有任务时只保存设置，不打断当前任务，下一次生成前自动切换模型组合；Tela 任务丢失时会立即报错，不再假运行约 30 分钟。
- **停止服务**：顶栏「停止服务」会先停 Tela 引擎，再退出整个 WebUI 后端（pythonw 监听端口一并关闭）；有活动任务时会拒绝停止并提示先取消/等待。之后要重新使用，双击 Ccc Studio 快捷方式即可。
- **模型 / LoRA 选择可搜索**：主模型和加速 LoRA 的原生下拉升级为带搜索框的浮层，可按名称或路径筛选；点三角展开，点击选项生效。其它 LoRA 同样带搜索框，本项目 `models/loras` 中的条目优先并带 📦 图标，列表底部手柄可上下拖动调整高度并按浏览器记住。
- **加速 LoRA 自动识别**：先看相对路径中是否有名为 `accel`（或“加速”）的目录，再看文件名是否含 `accel / turbo / dmad / lightx2v / hyperflow / taomate / pika / pdmd`。放在 `models/loras/accel/` 下的中文命名 LoRA 无需改文件名就会归入“加速 LoRA”；普通 LoRA 留在其它 LoRA 列表。
- **1.6 MP 分辨率档**：H3 常用分辨率新增 16:9 `1696×960` 和 9:16 `960×1696`（均满足 32 像素对齐）；「按比例与 MP 自适应」也可选 `1.6 MP`。
- **采样参数同组编辑**：模型设置里 `K采样器 / steps / CFG` 同一行，`Shift` 的常用预设下拉和自定义输入框并排；CFG 可填 1.0 等数值并真正提交（>1 需配负向词）；Shift 预设为 `标准 12/3 / 轻快 6/3 / 平滑 15/3 / 电影感 17/3`。Shift 对默认、simple / karras / exponential / beta57 / beta 及自定义 Sigma 生效（前 5 个预设的 video 值用于 knots；自定义 Sigma 不重算 video sigma，但 Shift 仍用于音频映射）；simple_shift6 与 H3 渐进 V2 为固定曲线，会覆盖 Shift。下方「怎么设置？」可折叠，展开显示 Tela 默认 Pika H3 Flex（lcm/6步/CFG1）、DMAD 8-step（lcm/8步/CFG1/Shift12/2）、LightX2V Turbo Ref2VA v1.0 768p（euler/8步/CFG1/Shift6/3）三套配方。
- **自动输出命名**：新视频/图片默认保存为 `H3CSVideoYYYY-MM-DD-NN.mp4` / `H3CSImageYYYY-MM-DD-NN.png`（如 `H3CSVideo2026-12-25-01.mp4`）。任务队列弹窗顶部可开关自动命名、修改视频/图片前缀并实时预览；编号入队时预占并持久化，每日从 01 开始，并发/重启不重名，旧作品不改名。悬停任务队列的渲染任务卡片/进度条会显示已提交参数框：分辨率、时长、画面比例、主模型、采样器、调度器与 Shift、步数；自定义 Sigma 任务还显示完整 sigma 序列，鼠标移开即隐藏。
- **Cobijada H3 Hybrid · H3 渐进 V2**：「调度器预设」中的 `H3 渐进 V2（Cobijada：er_sde / 15 步 / CFG 1）` 会套用 er_sde、15 步、CFG 1 并清空加速/风格 LoRA（适合 Cobijada 的 Tela 兼容副本）；初始测试 16 节点 V2 曲线用于该精炼模型，普通模型继续使用各自原设置。
- **视频生成组**：每组独立提示词、参考素材、画面比例、分辨率、时长/MP、Seed、模型与采样设置；支持组折叠、图钉固定、拖拽排布和宽屏自适应。支持「全部展开 / 全部收起」（固定的组保持展开）；展开、收起及切换无缝衔接不再重建整组列表，长项目操作不会跳回前组。有第2组后，组1的图片/视频/音频参考（含每个素材的 mp / :prompt / :w、裁剪、帧率、音轨等设置）、画面比例、分辨率、时长、Seed 和整套 Tela 官方高级功能旁都有「同步」按钮：项目总生成组数达到 3 个及以上时会先弹出选择框，可用全选、全部不选或只勾选部分后续组，只同步所选组和对应项，不复制提示词。第2组起且后面还有组时，「无缝衔接」旁也有「同步」，只列出本组之后的组（不含组1、本组或更早组），同步开/关状态并自动对齐帧档位，不复制自定义接力视频。
- **参考素材**：图片、视频、音频三类参考；支持点击多选上传，也支持从资源管理器把文件拖到对应区域自动上传（高亮提示、同类/数量校验、拖入外部文件不会让浏览器打开文件）。视频可裁剪选区、限分辨率，并在 ⚙ 中通过「是否参考视频音频」决定保留或剥离视频音轨（默认保留）。音频参考区新增「**音频驱动（口播）**」开关：默认关闭时只作为音色/声线参考，人物用该声音说提示词里的台词（Tela `audio=generate`）；开启后上传音频直接作为口播/对嘴型音轨（Tela `audio=forced`）。该开关只配合 1 个音频参考；多个音频参考应关闭开关，用作多说话人音色参考。Tela 0.6.1 的 `audio` 是整条音轨的全局模式，**不支持同一次生成里一部分音频口播、另一部分音频只作音色参考**；这种混合需求需要分两次生成/分段后再合并，或先在外部预混一条最终音轨，再整组作为口播音频输入。
- **提示词素材标签**：`<Picture n>`、`<Video n>`、`<Audio n>` 内联显示素材小预览，可点击插入。
- **生成组实时预览**：右侧小窗显示 Tela 实时帧并显示进度/等待/无帧原因/完成/失败；点击放大居中，再点或 Esc 缩回。自动预算按本机物理内存自适应（32GB→320MB，内存越大额度越高），超过预算自动关闭并可风险确认后强制用 `linear` 轻量预览；不修改正在运行的任务。
- **一键生成与链式任务**：多组按顺序排入队列；后台队列可关页面继续；支持串行队列、暂停/恢复、重试、显存释放与稳定模式冷启。任务队列卡片标题中的 `<Video 1>` 等提示词引用按纯文本显示，不再被当作 HTML；悬停渲染任务卡片/进度条时的参数预览新增 **LoRA** 行：列出加速 LoRA、其它 LoRA 及强度/模式，没有 LoRA 时显示「无 LoRA」，AnyFlow / pi-H3 DWD / TaoMate / CodecOPSD 等适配器按实际加载项显示。带潜空间放大的任务在悬停预览里同时显示 **基础分辨率** 和 **二采后输出**（按提交参数解析；例如基础 1376×768、倍率 ×2 → 成片 2752×1536），不会再只显示基础尺寸；作品参数面板把成片探测尺寸标为“成片实际分辨率”，并单列“基础生成分辨率”“潜空间放大”“二采后输出”。已完成视频任务右侧提供 **参数**（作品参数面板：文件信息、模型、采样、提示词、Seed、任务 ID、完整 JSON）、**▶ 播放**（内置播放器）与 **📂 文件夹**（在资源管理器中打开并选中该文件）。原生多镜头任务的参数面板会说明逐镜参数位于 JSON 的 `shots` 中。
- **原生多镜头（Tela `--shots`）**：视频生成组顶栏新增「🎬 原生多镜头」：把已填好的组作为镜头，一次任务顺序渲染并拼接成一个视频（同一模型配置只加载一次）。弹窗列出「将作为镜头」与「将跳过（原因）」；镜头支持提示词、帧数、Seed、参考图/视频/音频（含 `:mp`/`:prompt`/`:w`）、首帧/尾帧、`keyframe-until`、RefMod 与各组音频模式，要求所有镜头分辨率一致，最多 64 镜。默认各镜头独立；勾选「镜头衔接」后第 2 镜起用上一镜末帧续接（显式首帧仍优先）。无缝接力、pins、ControlNet、窗口化、局部重绘/FaceFix、Remake、Latent/TaoMate、Guidance/SLG/Dial、Extend、Dub、外部音轨、prefix-noise-aug 组会被跳过并说明原因。
- **无缝衔接**：第 2 组起可启用 39 帧音视频同锁接力；自动验证前 39 帧画面和音轨，音频锁定未确认不会丢掉已生成的视频，而是标记提示、允许合并或重生成。
- **剪辑台**：从作品库添加或导入外部视频；排序、裁剪、过渡、重叠帧裁切、颜色匹配；合并成片可预览/下载/打开所在文件夹。
- **作品库选择器**：显示视频大小、时长、帧率、分辨率、帧数、生成耗时；点击缩略图可放大预览（点击视频/底部按钮播放暂停、进度条、右下角全屏，关闭返回原作品库列表）；一卡多操作——送剪辑台（可连续添加多个且不关窗）、带入超分对比、查看并复制生成参数（模型/采样/提示词/种子/参考素材/完整任务 JSON）、打开文件夹。
- **超分对比**：RelayVSR x2 / RelayVSR x4 / SeedVR2 3B / SeedVR2 7B 支持；从作品库带入时自动选中原片，可选引擎与修饰符（RelayVSR 的 detail/interval、SeedVR2 的 color-fix 等），A/B 同步预览；也支持浏览本机视频文件。项目内的超分结果保存到 `projects/<项目>/upscaled/`（项目外来源才用 `outputs/upscaled/`）。缺少模型/配套 VAE 的档位会显示为未就绪，不会出现在可提交选项里。
- **高级功能逐卡启用、已启用摘要与应用/校验**：每组「🧪 Tela 官方高级功能」中的 19 张卡片（窗口化与 `prefix-noise-aug` 拆为两张独立卡）右上角都有「启用」开关。关闭卡片时自动收起为紧凑标题栏，说明和参数区隐藏并禁用，但已填的模式、模型、文件、数值和选项完整保留；关闭项**不会提交、不会参与校验**，重新启用后卡片原地展开并恢复全部参数。启用卡片全宽展开，参数区用多列网格排列；未启用卡片保持紧凑标题栏。面板顶部「已启用摘要」实时列出真正启用的模块及关键模式，并单独列出“未启用但保留”；「✓ 应用并校验本组高级设置」会立即保存本组设置并校验已启用模块，在按钮下方反馈“已保存并应用/校验通过”、缺少什么或哪些启用模块当前不会生效；修改后会提示“尚未重新校验”。提交生成、原生多镜头、批量 Guide、Latent 交接和 Request 快照都会使用同一套有效模块状态。旧项目没有开关字段时按旧版“填写或勾选即生效”的规则一次性推断，之后以显式开关为准；每组独立保存。音频卡片只控制这里的模式/外部音轨/Dub 覆盖：关闭不会禁用基础音频，也不会改变参考区的「音频驱动（口播）」；只有本卡启用时 `none` 才静音。**潜空间放大**的模式列表已移除“关闭”，不想二采时直接关闭卡片；TaoMate 推荐参数按钮需在已启用的卡片中使用。页面 `projects.js?v=131` / `style.css?v=46`；无头测试在临时项目的旧格式数据上确认 A 组推断启用 10 项、B 组 19 项，关闭 latent 后卡片高度从约 435px 降到 87px、模式/模型/denoise/步数/倍率仍在但任务不再带 `latent_upscaler`，重新启用后恢复 `--latent-upscaler ...:denoise=0.5:steps=4:x2`；关闭音频高级覆盖恢复 `audio=generate`，关闭 Spark/编码后组级 `spark_warmup`/`spark_min_rows`/`video_codec`/`video_preset` 不再提交，关闭的 19 个模块字段全部保留，刷新后显式关闭状态不会被旧字段重新推断覆盖；原生多镜头、批量 Guide、Latent 导出和 Request 快照在 B 组全关后均不再被隐藏字段拦截；60 项检查全部通过、0 JS 异常。
- **Tela 官方高级生成（每组可折叠面板「🧪 Tela 官方高级功能」）**：在 Ccc Studio 主工作台内直接使用首帧/尾帧与 `keyframe-until`、视频 `Extend` 续写（锁定帧数/起始帧位/:tail/:no-audio/:soft）、ControlNet 结构控制（姿态/深度/线稿，强度与起止）、局部重绘/FaceFix（画布、遮罩反相/扩张/羽化、denoise、diff-diffusion、保留画布原声、`--dub` 仅配音）、长视频窗口化、独立的前缀噪声增强 `prefix-noise-aug` 卡片、音频模式（自动/生成/强制/不使用/外部音轨与区间；独立音频参考由参考区的「音频驱动（口播）」开关控制）、Guidance/SLG（Dial 需自备 dial 权重）。冲突组合会在提交前提示；模型要求见 [models/README.md](models/README.md)。
- **Viggle Remake 换人 / 视频编辑（每组高级面板「🎭 Viggle Remake」）**：选择 Remake 专用模型（INT8/INT4 swap 或 edit），本组「视频参考」作为 guide 视频、至少 1 张图片参考或视觉 RefMod；guide 视频需带音轨且帧数 ≥ 输出帧数。生成时自动采用 euler / 6 步 / CFG 1 / 官方 knots / `audio=forced` / `keyframe-until` 默认 0.9（可在首帧/尾帧卡片覆盖）/ `spark=on`，临时切换 Remake 模型和量化并停用项目 LoRA，下一组自动恢复项目原模型。支持首帧/尾帧、中间帧锚定（pins，Edit 常用）。
- **潜空间放大 / 两阶段精修（每组高级面板「🧠 潜空间放大」）**：启用该卡片后支持 `--latent-upscaler` 的 refine（放大 + denoise 精修）、split（S1+S2 两阶段，总步数需匹配）、upscale_only（只放大 latent）与 same_size（`none:denoise` 同尺寸精修）；可设目标尺寸/倍率、阶段 2 步数与采样器。选择模式后，与当前模式无关的字段自动灰显、显示「本模式不使用」并禁止输入，保留原值但不提交、不参与校验；模式下方的「加载默认参数」会按当前模式填入可用默认值，split 的 S1+S2 会按项目当前总步数自动计算，TaoMate 模型会自动匹配 steps=2 与 adapter。关闭该卡片即停用并保留全部字段，不需要清空参数；模式列表里不再有“关闭”选项。与 Remake、FaceFix、Dub、局部重绘、Extend 及部分 ControlNet/窗口化组合互斥，提交前校验。
- **TaoMate-RefVSR 参考引导超分（TaoMate-RefVSR）**：在每组已启用的「🧠 潜空间放大」里可一键套用 TaoMate 推荐参数（`upsampler.safetensors` + `adapter.safetensors`，refine / denoise 0.5 / steps 2 / x2），支持上传「参考超分源视频」对已有视频做 RefVSR 2K 超分（自动锁定画布原声、按源视频同步本组帧数）。需要 Ref2VA 主模型；本组只加载 TaoMate adapter LoRA，下一组自动恢复项目 LoRA。模型放置与哈希见 [models/README.md](models/README.md)。
- **Latent 两阶段交接与解码（Tela CLI）**：视频生成组顶栏新增「🧬 Latent 交接」。可从兼容的生成组导出完整 latent（`decode=off`）或早停半程（`--stop-after-step k`，可同时 `--stop-preview`）；早停半程在「已有 latent」里点「续跑后半程」（`--resume-step k`）继续到结束，完整 latent 可点「解码为视频」（`tela decode`）。文件存入 `projects/<项目>/latents/`，同名 JSON sidecar 保存实际 seed、采样/参考参数、模型 profile 与早停步数；续跑严格复用该快照，不受之后项目设置影响。由于 Tela HTTP 明确拒绝 `decode=off`/`stop-after-step`，这些任务使用 `tela render`/`tela decode` CLI，执行前释放 serve 的显存与内存权重。首版限制：多镜头、无缝接力、Remake、Dub、Latent Upscaler/TaoMate 不可导出；早停还不支持 ControlNet、局部重绘/FaceFix、Extend、窗口化、prefix-noise-aug，音频须为 generate 或 none。
- **Request 快照与精确重采样（`--save-request` / `--request`）**：在「🧬 Latent 交接」导出完整 latent 或早停时勾选「同时保存 Request 快照」，Ccc 会把 Tela 解析后的文本/参考条件快照写入 `projects/<项目>/requests/<job>.safetensors`，并生成同名 JSON 侧车（`ccc-request-v1`，记录原始 seed、总步数、模型 profile 与实际 CLI 模型/运行参数 `replay_args`）。新增 `GET /api/projects/{pid}/requests` 与 `latent_mode=request`；「Request 快照（本项目）」卡片列出快照，点「精确重新采样为 latent」调用 `tela render --request`，跳过 Qwen3-VL 文本/参考编码，复用快照内固化的 seed/噪声、步数、采样器、CFG、位移与调度，输出完整 latent 到 `latents/`，可再解码。Tela 0.6.1 的 `--request` 只写 video latent，解码结果为**无音轨**视频；需要声音请使用原导出/早停 latent。`--save-request` 不支持窗口化（Tela 限制）以及 ControlNet/FaceFix（本工作台按能力拦截）。另修复 `tela_client.build_render_cli_args` 把 `refs` 误传成 `--refs` 的问题，使带参考素材的 latent 导出真正可用。
- **H3 图片生成 / 参考图编辑（MiniMax-H3-Image）**：项目顶部栏新增「🖼 H3 图片」。支持文生图与最多 9 张参考图的图生图/编辑（提示词中用 `<Picture 1>` 引用，点击参考图标签可插入），可选分辨率、Seed、H3-Image 模型；模型候选按设置里的 ComfyUI 模型目录优先、项目 `models/` 回退排列。生成结果保存到项目 `images/`，弹窗内显示项目图片画廊，可一键「设为参考」继续迭代。后端自动把 serve 切到 H3-Image 官方默认（euler / 6 步 / CFG 1 / LoRAs none / 2D Image VAE `minimax_h3_image_vae_fp16`），连续图片任务复用同一引擎；下一次普通视频任务自动切回项目模型与 LoRA。当前该工作室仅针对 H3-Image INT8/BF16 模型。
- **Ideogram 4.6 文生图 / 多参考图编辑**：项目顶部栏新增「🎨 Ideogram 4.6」，使用 Tela 的 `ideogram4` family（INT8 DiT + Qwen3-VL-8B 文本编码器 + Flux.2 VAE，euler / 12 步 / CFG 1，LoRAs none）。Ccc 显式按「设置里关联的 ComfyUI 模型目录 → 项目 `models/`」查找三件组件，并优先选择 INT8 版本；界面对每个组件显示实际来源路径，任一组件缺失时禁用生成并明确列出缺失文件名。DiT 文件名同时兼容官方的 `ideogram_4.6_int8_convrot.safetensors`、社区的 `ideogram-4.6-dev-INT8-ConvRot.safetensors` 等 INT8-ConvRot 命名；Tela 不接受 Ideogram 的 GGUF、W4A8、W6A8 主模型。支持纯文生图、最多 3 张有序参考图、Seed、显式分辨率或「跟随参考图自动尺寸」、`--snapback on/off`，结果保存到项目 `images/` 并在弹窗画廊继续迭代。切换 Ideogram 时会清理 H3 专用的 LoRA/Spark/Step Cache/Audio VAE 等启动参数，下一个普通视频任务仍会恢复项目模型与 LoRA。该入口要求 Ideogram 4.6 权重先接受上游许可后下载；本机验证情况见 `CHANGELOG.md`。
- **AnyFlow 2.0 4-step（Ref2VA / T2VA）**：每组高级面板新增「⚡ AnyFlow 2.0（4 步加速）」。Ref2VA（参考图/视频）或 T2VA（纯文字）会临时切到推荐的 H3 Ref2VA / FL2VA 基座并只加载对应 AnyFlow 2.0 `:fold` LoRA，强制 euler / 4 步 / CFG 1 / shift 12/3 / spark；下一组自动恢复项目模型与 LoRA。两个 Apache-2.0 适配器放在 `models/loras/AnyFlow2/`，从通用 LoRA 列表隐藏避免误用。首版仅支持普通单程（refs / RefMod / 音频）；T2VA 不允许带图片/视频参考，两种模式均不支持首尾帧、pins、ControlNet、窗口化、局部重绘/FaceFix、Extend、Remake、Latent/TaoMate、Guidance/SLG/Dial、Dub、无缝接力。
- **pi-H3 1.5 DWD（无 VAE 直出，2/4 步）**：每组高级面板新增「🎞 pi-H3 1.5 DWD（无 VAE 直出）」。选择 4 步或 2 步后临时切到纯 H3 FL2VA 基座，启动 serve 时加载对应 `--dwd-adapter`（不加载项目 LoRA），强制 `piflow` / 2 或 4 步 / CFG 1 / shift 12/3 / spark；DWD 直接预测视频像素并跳过 Video VAE，仍生成同步音频；下一组自动恢复项目模型与 LoRA。支持文本、首帧、尾帧；不支持图片/视频/音频参考、RefMod、pins、ControlNet、窗口化、局部重绘/FaceFix、Extend、Remake、Latent/TaoMate、Guidance/SLG/Dial、Dub、无缝接力与外部音轨；原生多镜头与 Latent 交接会明确拒绝 DWD 组。两个 MiniMax H3 Community License 适配器放在 `models/loras/pi-H3/`，从通用 LoRA 列表隐藏避免手动绕过专用 profile。
- **FastH3 Omni 8-step（32-bin PDD）**：每组高级面板新增「🚀 FastH3 Omni（8 步 PDD 加速）」。选择后临时切到 `fasth3_omniref_8step_pruned_int8_convrot.safetensors`（约 22.2GB），不加载项目 LoRA；强制 `steps=8` 并清除 `knots`（该 checkpoint 的 32-bin PDD head 未带 `pdd_sigmas`，Tela 不传 steps 时会默认 6 步），同时强制 euler / CFG 1 / shift 12/3 / spark；下一普通任务自动恢复项目模型与 LoRA。支持文本与有序图片/视频/音频参考及 RefMod；首版不支持首帧/尾帧、pins、ControlNet、窗口化、局部重绘/FaceFix、Extend、Remake、Latent/TaoMate、Guidance/SLG/Dials、Dub、无缝接力与外部音轨；原生多镜头与 Latent 交接会拒绝。模型放入 `models/diffusion_models/`，从通用主模型下拉隐藏，只通过专用卡片选择；许可为 MiniMax H3 Community License。
- **Plato Keys 小文本编码器（Qwen3-VL-2B/4B/8B）**：每组高级面板新增「🧠 Plato Keys（小文本编码器）」。选择 2B/4B/8B 后临时把 32B 文本编码器换成对应的 Qwen3-VL HF 目录（文本量化 BF16），并加载匹配的 `qwen3vl_*_to_h3_32b_ridge.safetensors` 投影 key；也可选择本机已安装的 **Qwen3-VL-2B NVFP4** 自包含量化编码器（`2b_nvfp4`，`--quant text=nvfp4`，非 Blackwell 自动 BF16 反量化）。下一普通任务自动恢复项目 32B 编码器。本机已安装 2B BF16、2B NVFP4 与 4B（4B 为两分片 HF 目录）；2B BF16 编码器约 4.25GB + 42MB key，2B NVFP4 约 1.79GiB，适合 16GB 显存/小内存机器；4B/8B 也走同一路径。仅支持普通生成组；暂不能与 Viggle Remake、AnyFlow 2.0、pi-H3 1.5 DWD 同时使用，原生多镜头与 Latent 交接会拒绝 Plato 组。模型放置、许可与哈希见 [models/README.md](models/README.md)。
- **H3 Dials 转向向量（Dial Rack）**：每组高级面板新增「🎛 H3 Dials（转向向量 / Dial Rack）」。可从 `models/dials/` 选择已安装的 MiniMax H3 Dials，最多 8 个，每个可设强度（-10..10）与 `hold`（与其他 Dial 正交化）；支持多个 Dial 叠加并提交为 `dials` 数组，原始 `dial` 文本框保留给高级单行语法。已下载 `MATLOWAI/H3-Dials` 的 23 个向量（含 10 个 experimental，约 0.35MB，MiniMax H3 Community License）。与 Viggle Remake、AnyFlow 2.0、pi-H3 DWD、窗口化、ControlNet、局部重绘/FaceFix、原生多镜头互斥；极端强度可能改变身份、动作或音频，建议从小值试起。模型与许可见 [models/README.md](models/README.md)。
- **参考素材高级控制（pcrg / VLM drop / 像素预算）**：每组高级面板新增「🔎 参考素材高级控制」卡片，可按组覆盖 `ref-tokens`（`full`、训练无关的 `pcrg` 或 CodecOPSD 的 `codec`；`codec` 会自动加载 `:ref` LoRA，需要带 `codec_gazer` 的引擎）、设置 `ref-vlm-drop`（on/off）、`guide-megapixels`（视频参考编码预算，默认 0.23）与 `sheet-megapixels`（图片参考预算，留空为生成像素面积）。卡片还支持上传参考保留遮罩 `--ref-mask`（图片或视频；非黑区域强制保留对应参考 token）：需要在本组选择 `pcrg` 或 `codec`，只支持一个非 `:prompt` 的视频参考，不能与窗口化、ControlNet、原生多镜头同用。单素材 `:Xmp/:WxH/:max` 仍优先；ControlNet 与 pcrg/codec 不能同用；原生多镜头会拒绝这些组级控制。
- **CodecOPSD 参考剪枝与 codec_gazer 引擎**：本机已安装 `HikariDawn/CodecOPSD-H3-Ref2VA` 的 `codecopsd_minimax_h3_ref2va.safetensors`（2.62GB，MiniMax H3 Community License），并把 `engine/bin/tela.exe`/`tela.dll` 升级为带 `codec_gazer` 的同版本 0.6.1 构建（保留原 `86;89;120` CUDA 架构与 PR #576 修复）。在生成组「🔎 参考素材高级控制」选 `ref-tokens=codec` 即可：Ccc 自动把该 LoRA 以 `:ref` 模式与项目加速 LoRA 一起加载，下一普通任务自动移除；不支持 ControlNet、窗口化、AnyFlow 2.0、pi-H3 1.5 DWD、FastH3 Omni、Viggle Remake、原生多镜头与 Latent 交接。LoRA 从通用 LoRA 列表隐藏。引擎清单/哈希见 [engine/UPGRADE_0.6.1.md](engine/UPGRADE_0.6.1.md)。
- **缓存 / 内核 / Spectral 细项（按组高级面板）**：每组高级面板新增「⚡ 缓存 / 内核 / Spectral 细项（按组覆盖）」，可覆盖 `step-cache`（含 `liteca`）、`step-cache-thresh`、`step-cache-alpha`、块级 KV `reuse`（`reuse-blocks` / `reuse-anchor` / `reuse-schedule`）、`ref-cache`（`auto` / `dna` / `dna:N`）、`swiglu-quant`、`spark-reblock-reuse` 与 `spectral`（`off`/`on`/`speed` 及 `:delta[:min_scale]`）。留空跟随项目/引擎默认；与块级 reuse 组合请选 `step-cache=reuse+tea` / `reuse+taylor`，固定复用深度请把 `reuse-schedule` 设为 `flat`（Tela 按 JSON 键排序解析，单独的 `tea`/`taylor` 会关闭 reuse）；ControlNet 会拦截步缓存、reuse、ref-cache 与 Spectral 冲突。
- **Spark 细项与输出编码（按组高级面板 / 项目引擎设置）**：每组高级面板新增「🚀 Spark 细项 / 输出编码（按组覆盖）」，可覆盖 `spark-warmup`（0–1，0 关闭暖启动）、`spark-min-rows`（非负整数，0 关闭最小行阈值）、`video-codec`（`libx264` / `h264_nvenc` / `auto`）与 `video-preset`；留空使用项目/引擎默认。项目设置「引擎设置」也新增这四项，作为 `tela serve` 启动默认（修改后需重启引擎）；CRF/pix-fmt、Spark、编码器与预设会传给 serve，组级值随任务提交覆盖。前端会在提交前拦截 Spark 越界、非法编码器及 codec/preset 不匹配；`spark-warmup`/`spark-min-rows` 也会进入 latent CLI 的模型参数与 Request 快照 `replay_args`。`h264_nvenc` 需要可用的 NVENC，尺寸上限等以 Tela 预检为准。
- **VAE 覆盖（项目级引擎设置）**：新增 `video_vae_encode`（`--video-vae`，视频编码 VAE）、`video_vae_decode`（`--video-vae-decode`，解码 VAE）、`image_vae`（`--image-vae`，H3-Image）与 `audio_vae`（`--audio-vae`）四项；留空 `auto` 时沿用引擎默认（编码 FP16 / 解码 INT8 / Image FP16 / Audio FP32）。下拉从 `/api/models` 的 `h3_vae` 中筛选 H3 视频/图片/音频 VAE，支持内置与 ComfyUI 回退。设置保存后在「引擎设置」重启 serve 生效；同样参数会传给 latent CLI 与 `tela decode`。FP16 视频解码更慢且更占显存，INT8 更快；按需选择。旧 `video_vae` 配置键保留以兼容既有配置文件，但不再作为新的覆盖入口。
- **引擎启动/运行细项（项目级引擎设置）**：新增 `cuda_graph`（`--cuda-graph` 的 `auto`/`on`/`off`）、`qkv_chunk`（`--qkv-chunk` 的 `auto`/`off`/`N`，N 为 64 的倍数）、`strict_fastpath`（`--strict-fastpath` 的 `on`/`off`）、`preload_codecs`（`--preload-codecs` 的 `on`/`off`）与 `spill_dir`（`--spill-dir` / `TELA_SPILL_DIR`，NVMe 溢出目录）。五项作为 `tela serve` 启动参数，并同步到 latent/decode CLI 与 `TELA_SPILL_DIR` 环境；`preload_codecs` 在主机内存不足时会由 Tela 自动降级到磁盘，`spill_dir` 在低内存/磁盘分层时提供 NVMe 暂存位置。开启 `strict_fastpath` 会禁止自动降级，风险与收益请按硬件选择。
- **Tela 元数据再创作（`--from`）**：项目顶部新增「📜 元数据再创作」。支持上传由 Tela CLI 生成且带 `tela` metadata 的 MP4 视频、PNG/JPG/WebP 图片（默认 `--metadata embed`），或 `--metadata sidecar` 生成的 RenderSpec JSON 侧车。后端用 `tela render --from <file> --dry-run` 读取并展示类型、checkpoint、family、format、原始提示词/Seed/尺寸/帧数；可 1:1 重跑，或覆盖提示词、Seed、尺寸，视频还支持帧数覆盖（图片固定 1 帧）。再创作走 `tela render --from` CLI（先释放 serve）：视频保存到项目 `videos/` 并自动进入剪辑台，图片保存到 `images/` 并进入 H3 图片库；输出都会重新嵌入 metadata，可继续链式再创作。普通 Ccc serve 生成的视频/图片不带 Tela metadata，不能直接作为输入。模型/LoRA 不由前端覆盖，直接沿用 metadata 中的值。
- **官方模型配方与离线校验（tela pull）**：顶栏新增「📦 模型配方」，读取 Tela 内置 `presets/recipes.json`（并遵循 `TELA_RECIPES` 覆盖清单），列出配方、许可、组件格式、大小、来源与 SHA256 前缀，并按本地文件大小标记「已安装 / 大小不符 / 未安装」。可在弹窗选择每种组件的量化/精度后运行 `tela pull <recipe> --offline` 做 SHA256 校验（不联网），或二次确认后调用 `tela pull` 下载补齐缺失文件；任务通过 `/api/models/pull*` 在后台运行，支持日志查看与取消。SHA256 校验需要读取全部所选文件，数十 GB 可能需要数分钟。
- **官方量化烘焙（`tela quantize`）**：在顶栏「📦 模型配方」弹窗点击「🧪 量化烘焙」，可选择原始 INT8/BF16 的 H3 DiT 或 Qwen3-VL 文本编码器，烘焙为 `int4`（W4A8，通用）或 `nvfp4`。输出自动写入 `models/diffusion_models/` 或 `models/text_encoders/`，自动生成不冲突文件名并可修改；支持 Hadamard（nvfp4）、av-lambda、keep-int8-blocks、act-scales、hessians、LoRA（DiT）等 `tela quantize` 选项。量化任务进入 Ccc 队列，运行前自动释放引擎显存，可在队列中取消，并在所有项目队列中显示。本机已用它生成 Qwen3-VL-2B NVFP4 自包含编码器（1.79GiB），可与 2B Plato key 配合供 Tela CLI 使用。
- **Hessian 校准采集（`--capture-hessians`）**：量化弹窗新增「Hessian 校准数据」卡片与「采集 Hessian…」弹窗；选择 H3-Image 或 H3 视频的 INT8/BF16 源 checkpoint，设置校准提示词、尺寸、Seed（视频还可设帧数）与可选采样步数（默认官方 6/25），通过 `hessian` 队列任务调用官方 `tela render --capture-hessians`。提示词每行一条，最多 16 条；每条独立完整采样并依次累积到同一目录的 manifest（clips 递增），耗时随条数成倍增加而磁盘占用不倍增。输出保存到 `models/hessians/<任务ID>/`，包含 `video`（H3 视频另有 `audio`）的 200 层 manifest、50 个分块、根 `h3-act-scales.safetensors`、`act_samples.safetensors`、每个 clip 的 capture latent 与 `ccc-hessian.json` 侧车。UI/API 会列出已完成的校准目录并限定只能用于同一源 checkpoint 的 `tela quantize --hessians`；H3-Image 约 30.9GiB，H3 视频约 61.7GiB，任务开始前会做磁盘空余检查。采集为长时 I/O 密集任务，失败/取消/服务重启会清理未完成目录。
- **批量 Guide 渲染（`--guides`）**：项目顶部新增「📚 批量 Guide」。弹窗选择一组生成组作为模板，沿用该组的提示词、模型/采样、图片/音频参考与 RefMod；把组内视频参考和新增上传视频作为独立 guide 列表，一次 `guides` 队列任务调用官方 `tela render --guides`，同一提示词/参数分别为每个 guide 生成一条视频，只加载一次模型。输出以 guide 名称写入项目 `videos/` 并进入作品库，不自动加入剪辑台。首版限制：不支持视频 refs、首尾帧、Extend、多镜头、窗口化、ControlNet、局部重绘/FaceFix、Remake、AnyFlow 2.0、pi-H3 DWD、FastH3 Omni、Plato Keys、潜空间放大/Dub/无缝接力，也不支持 pcrg/codec ref-tokens；任务失败/取消会清理暂存目录，删除记录时可同时删除全部批量输出。
- **参考素材高级修饰符**：图片/视频参考的 ⚙ 设置支持 `:prompt`（仅提示词编码，不进入 VAE/DiT 视觉参考）与 `:w<窗口>`（窗口化渲染的素材作用域，如 `0-2` 或 `0,2`）；设置会立即保存。
- **RefMod 参考库**：顶栏新增「🧩 RefMod」按钮，可上传图片/视频/音频烘焙 Tela 原生 RefMod；烘焙任务进入任务队列，结果保存到 `models/refmods/`（带同名 JSON 元数据），每个生成组的高级功能里可按强度/份数引用。RefMod 烘焙弹窗支持官方 `description`、可选全局 `size`（WxH / Xmp）与 `mask` 图片上传；mask 统一作用于本批所有视觉来源，纯音频来源不使用。列表显示说明，侧车与 `/api/refmods` 同步这些元数据。
- **已完成超分记录**：列表项显示超分结果缩略图，`对比 →` 旁有 📁 按钮，可直接打开所在文件夹并自动选中该超分文件。打开模块时会按磁盘实际文件校验输出，文件已被移动/删除的旧记录不再显示（不会再进入对比预览）。
- **Seed 模式**：每次随机、新建固定随机、复用最近实际种子；新任务记录实际使用种子。旧版任务未记录随机种子的无法回溯。
- **参数与历史**：新任务记录模型/采样、生成耗时、实际种子和部分项目级设置快照；参数面板可查看完整任务 JSON 并复制。旧任务未保存的快照会明确标出“未记录”而不会乱猜。
- **设置中心（左下角 ⚙）**：通用设置（简体中文 / English beta、深色/浅色/跟随系统、字号）下面依次是 **模型来源**（内置模型库状态、查找顺序、ComfyUI 目录保存/重扫、引擎/FFmpeg/运行时路径）和 **引擎设置**（文本编码器、量化、Spark、步缓存、CRF、像素格式、内存预算等）。引擎设置已从顶栏移入这里。

更详细的功能说明和操作步骤见 [`使用说明.txt`](使用说明.txt)。

## 仓库结构

```text
app/server/          FastAPI 后端（队列、渲染、合并、超分、模型扫描）
app/web/             前端：项目工作台 projects.html、旧 WebUI index.html
assets/icons/        项目图标
scripts/             启动、安装、快捷方式生成脚本
tools/updater/       检查更新器（标准库 Python）
tools/release/       发布时生成引擎更新包与清单（make_engine_package.py）
models/              仅空目录占位 + 放置说明（模型不发布）
README.md / 使用说明.txt / CHANGELOG.md / NOTICE.md
VERSION              当前版本号（更新器使用）
检查更新.bat          双击检查 GitHub Release 更新
config.example.json  示例配置（真实 config.json 不入库）
```

**不会入库/不会发布的内容**：`models/` 内模型权重，`projects/` 项目文件，`outputs/` 生成视频/图片/上传/日志，`提示词库/`，`config.json`，本机 `.lnk` 快捷方式，以及 `runtime/`、`engine/`、`tools/ffmpeg/` 这些仅随完整 Release 提供的大体积运行库。仓库里的 `.gitignore` 也屏蔽了这些路径以防误提交。

## 隐私与用户数据

- 公开仓库由单独的构建目录生成，不直接提交工作目录；只包含程序代码、图标、文档、脚本与空的模型目录。
- 不包含本机用户名/个人路径、项目 ID、提示词、参考图、成片、生成日志或真实 `config.json`。
- 更新只处理程序白名单，**不会删改本地已经下好的模型、素材、项目或输出**。
- 模型、第三方引擎和 FFmpeg 的许可请见 [NOTICE.md](NOTICE.md)；本项目不包含模型权重。

## 内存与稳定性建议

- 1080p 长片段（如 1920×1088、300+ 帧）对 16GB 显存、32GB 内存都很吃紧。稳定模式会在每段渲染后停止并重新冷启引擎，长任务会自动关闭预览；更稳但更慢。
- 出现 host RAM / out of memory 时先关闭不必要的大内存程序，优先降低分辨率/帧数；不要盲目压低 `ram_budget`。
- 模型、LoRA 或量化更换后，先做短低分辨率样片验证；保持主模型、文本编码器、VAE 的配套关系。
- 输出和日志通常在 `outputs/`；你的项目 JSON 和素材都在 `projects/`。公开前不要把这些目录上传到任何仓库。

## 致谢与许可

- [sfumato-ai/tela](https://github.com/sfumato-ai/tela)：C++/CUDA 推理引擎，许可见上游仓库和完整包内许可证。
- [panxxpan/Tela-H3-Studio](https://github.com/panxxpan/Tela-H3-Studio)、[ComfyUI-Mie-Tela](https://github.com/MieMieeeee/ComfyUI-Mie-Tela)：设计与功能参考。
- [fufay/tela-canvas](https://github.com/fufay/tela-canvas)：0.0.7 的 Cobijada 兼容说明与 H3 渐进采样参考（MIT）。
- [Winnougan/Cobijada_Minimax-H3_Hybrid_Pruned_ComfyUI](https://huggingface.co/Winnougan/Cobijada_Minimax-H3_Hybrid_Pruned_ComfyUI)：Cobijada 合并与量化；底模 MiniMax H3 及其社区许可归原权利人，详见 [NOTICE.md](NOTICE.md)。
- 其它第三方组件及使用声明见 [NOTICE.md](NOTICE.md)。

> **再次提醒：这是个人测试用的实验性半成品，仅供学习交流，项目仍在持续开发完善。** 欢迎感兴趣的朋友尝鲜和反馈，但请自行评估风险并保存好自己的模型、项目和数据。
