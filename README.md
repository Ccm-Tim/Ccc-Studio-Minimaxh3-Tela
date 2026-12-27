# Ccc Studio-Minimaxh3-Tela

> **⚠️ 个人测试用的实验性半成品，仅供学习交流。**
> 这个项目还在持续开发完善，功能、界面、接口都可能随时调整，不保证稳定或兼容旧数据。
> 感兴趣的可以下载尝鲜；请先备份自己的项目、模型与生成结果。

基于 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) 推理引擎的本地 AI 视频创作工作台：项目工作台（Ccc Studio）+ 旧 WebUI 备用入口。生成、参考素材、实时预览、剪辑、合并、超分对比都在本地运行；不需要安装 Python/CUDA 运行环境，使用完整 Windows 包解压即可。

- 当前公开版本：**v0.1.11**（见 [CHANGELOG.md](CHANGELOG.md)）
- 仓库：<https://github.com/Ccm-Tim/Ccc-Studio-Minimaxh3-Tela>
- 模型放置说明：[models/README.md](models/README.md)

## 下载与第一次打开

### 推荐：下载完整 Windows 尝鲜包

到仓库的 **[Releases](https://github.com/Ccm-Tim/Ccc-Studio-Minimaxh3-Tela/releases)** 页面下载：

- `Ccc-Studio-Minimaxh3-Tela-v0.1.11-windows-full.zip`：完整可运行包（含内嵌 Python、Tela 0.6.1 通用引擎（sm_86/89/120）、FFmpeg 和程序代码；**不含任何模型权重或用户素材**）。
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

## 模型：不在仓库里

公开仓库和 Release 包都**不含任何模型文件**。`models/` 下只有六个空分类目录和一份填写建议：

```text
models/
├─ README.md                ← 建议下载的文件名、用途和放置位置
├─ diffusion_models/        主模型（DiT）
├─ text_encoders/           文本编码器
├─ loras/                   加速 LoRA / 风格 LoRA
├─ upscale_models/          RelayVSR / SeedVR2 超分模型
├─ vae/                     视频 VAE、音频 VAE、超分配套 VAE
└─ vae_approx/              TAEH3 实时预览解码器
```

建议的入门组合（详细文件名与备选见 [models/README.md](models/README.md)）：

- `diffusion_models/minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors`
- `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`
- `vae/minimax_h3_video_vae_int8_convrot.safetensors`
- `vae/minimax_h3_audio_vae_fp32.safetensors`
- 可选：`vae_approx/taeh3_decoder_int8.safetensors`、`upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors`、`upscale_models/seedvr2_3b_int8_convrot.safetensors`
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
- **视频生成组**：每组独立提示词、参考素材、画面比例、分辨率、时长/MP、Seed、模型与采样设置；支持组折叠、图钉固定、拖拽排布和宽屏自适应。
- **参考素材**：图片、视频、音频三类参考；支持点击多选上传，也支持从资源管理器把文件拖到对应区域自动上传（高亮提示、同类/数量校验、拖入外部文件不会让浏览器打开文件）。视频可裁剪选区、限分辨率、决定是否带参考音轨。
- **提示词素材标签**：`<Picture n>`、`<Video n>`、`<Audio n>` 内联显示素材小预览，可点击插入。
- **生成组实时预览**：右侧小窗显示 Tela 实时帧并显示进度/等待/无帧原因/完成/失败；点击放大居中，再点或 Esc 缩回。自动预算按本机物理内存自适应（32GB→320MB，内存越大额度越高），超过预算自动关闭并可风险确认后强制用 `linear` 轻量预览；不修改正在运行的任务。
- **一键生成与链式任务**：多组按顺序排入队列；后台队列可关页面继续；支持串行队列、暂停/恢复、重试、显存释放与稳定模式冷启。
- **无缝衔接**：第 2 组起可启用 39 帧音视频同锁接力；自动验证前 39 帧画面和音轨，音频锁定未确认不会丢掉已生成的视频，而是标记提示、允许合并或重生成。
- **剪辑台**：从作品库添加或导入外部视频；排序、裁剪、过渡、重叠帧裁切、颜色匹配；合并成片可预览/下载/打开所在文件夹。
- **作品库选择器**：显示视频大小、时长、帧率、分辨率、帧数、生成耗时；点击缩略图可放大预览（点击视频/底部按钮播放暂停、进度条、右下角全屏，关闭返回原作品库列表）；一卡多操作——送剪辑台（可连续添加多个且不关窗）、带入超分对比、查看并复制生成参数（模型/采样/提示词/种子/参考素材/完整任务 JSON）、打开文件夹。
- **超分对比**：RelayVSR x2 / SeedVR2 3B 支持；从作品库带入时自动选中原片，可选引擎与修饰符，A/B 同步预览；也支持浏览本机视频文件。项目内的超分结果保存到 `projects/<项目>/upscaled/`（项目外来源才用 `outputs/upscaled/`）。
- **已完成超分记录**：列表项显示超分结果缩略图，`对比 →` 旁有 📁 按钮，可直接打开所在文件夹并自动选中该超分文件。打开模块时会按磁盘实际文件校验输出，文件已被移动/删除的旧记录不再显示（不会再进入对比预览）。
- **Seed 模式**：每次随机、新建固定随机、复用最近实际种子；新任务记录实际使用种子。旧版任务未记录随机种子的无法回溯。
- **参数与历史**：新任务记录模型/采样、生成耗时、实际种子和部分项目级设置快照；参数面板可查看完整任务 JSON 并复制。旧任务未保存的快照会明确标出“未记录”而不会乱猜。
- **设置中心（左下角 ⚙）**：通用设置（简体中文 / English beta、深色/浅色/跟随系统、字号）下面依次是 **模型来源**（内置模型库状态、查找顺序、ComfyUI 目录保存/重扫、引擎/FFmpeg/运行时路径）和 **引擎设置**（文本编码器、量化、Spark、步缓存、CRF、像素格式、内存预算等）。引擎设置已从顶栏移入这里。

更详细的功能说明和操作步骤见 `使用说明.txt`。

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
