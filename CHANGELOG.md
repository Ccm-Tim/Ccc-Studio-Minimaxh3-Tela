# 更新日志

## v0.1.11 — 2026-12-27

- **更新器支持一键升级程序 + Tela 引擎（不再需要手动下载完整包）**：更新器新增识别 Release 的 `engine_release.json` 引擎清单、与本机 `engine/engine.json` 比较版本/构建/SHA256；清单与引擎 zip 存在且不一致时自动提示并下载，校验整包 SHA256、逐文件大小/SHA256 和 `tela.exe --version` 后，先备份旧引擎再整体替换 `engine/`，失败自动回滚。程序与引擎任一步失败会恢复本次已改动的部分；支持下载重试/续传和断电/崩溃后下次运行自动恢复旧引擎。仍对 `models/`、`projects/`、`outputs/`、`config.json`、`提示词库/`、`runtime/`、`tools/ffmpeg/` 做更新前后指纹保护。新增 `tools/release/make_engine_package.py`（固定时间戳，可复现生成引擎 zip 与清单）。旧版（如 v0.1.10）第一次点检查更新只会把程序/更新器升到新版，再点一次即检测并更新引擎；之后版本一次点击完成程序 + 引擎更新。
- **Tela 引擎升级到 v0.6.1（本地上游热修构建）**：官方 v0.6.1 Windows 包存在上游 issue #562/#567：`tela serve` 带任何图片/视频参考时，在 `Grant::back` 的 shared ledger 回调里加载 refs 又申请 exclusive gate，立即报 `cannot upgrade shared ledger gate`（0.6.0 同代码，0.5.26 没有这段）。已以官方 v0.6.1（tag commit `f606750`）为基线应用上游 open PR #576（允许同线程 shared→exclusive gate，head `296c4df`），用本机 MSVC 2022 + CUDA 12.8 构建通用版（`CMAKE_CUDA_ARCHITECTURES=86;89;120`，含 sm_120a 内核，覆盖 RTX 30/40/50；本机 RTX 4080 实测），并配套 `cudart64_12.dll` / `cublasLt64_12.dll`；旧 0.5.26 完整备份在 `engine_v0.5.26_backup/`。验证：`tela.exe --version` = `sfumato tela 0.6.1 (abi v5)`、`doctor` GPU ok 且 build=`86,89,120`；`cuobjdump` 确认 `tela.exe`/`tela.dll` 均含 sm_86×61、sm_89×61、sm_120×61、sm_120a×5 内核；经 Ccc 真实提交一个复制项目（Cobijada `_tela` + `4-6步电影高清化-v21` LoRA + 原参考图/视频 + er_sde + beta57 5步，320×320 合法化输出22帧）任务 done、ffprobe 正常，之前带 refs 的 gate 失败消失。注意这是本地补丁构建（非官方发布二进制），CUDA 12.8、不含 CUDA 13.4 的 `l2_hints`；50 系仅核对到二进制含 sm_120/120a 内核，尚未在 50 系真机实测；0.6.1 上游仍有其它未关闭 issue（例如像素 upscaler / liteca 窗口化），Ccc 本次只实测了主渲染链路。

## v0.1.10 — 2026-12-27

- **任务队列悬停显示已提交参数**：鼠标移到任务队列中的渲染任务卡片/进度条上，立即弹出参数框（分辨率、时长、画面比例、主模型、采样器、调度器及 Shift、步数；自定义 Sigma 时追加完整 sigma 序列），移开即消失。提示框在 4 秒轮询期间保持不闪退，旧任务/已完成任务同样可查看其提交快照。
- **自定义 Sigma 恢复 Shift 生效（与 ComfyUI 对齐）**：ComfyUI 的 `MiniMaxH3SigmaShift` 即使面对直连 `SamplerCustomAdvanced` 的手填 sigmas，也仍把 `shift_video/shift_audio` 交给 DiT：视频 sigma 由你的自定义曲线直接决定（Shift 不会重算视频 sigma），但音频 timestep 仍由 `time_shift_sigma(sigma_v, shift_v, shift_a)` 及 `audio_scale=shift_v/shift_a` 决定。Ccc 之前勾选自定义采样曲线会禁用 Shift 并从提交中删掉它，现已修正：自定义模式下 Shift 可编辑，提交同时带原始 `knots` 与 `shift`（例如 12/3），Tela 用 knots 作视频 sigma、用 shift 作音频映射；项目页提示与旧 studio 提交逻辑同步修正，旧任务参数面板也更新说明。simple_shift6 / H3 渐进 V2 仍按固定曲线覆盖 Shift。

## v0.1.9 — 2026-12-27

- **修复 ComfyUI 调度器预设漏掉 Shift（simple / karras / exponential / beta57 / beta）**：ComfyUI 的 `MiniMaxH3SigmaShift` 先按 `shift_video`（默认 12）建立 `model_sampling` 的 1000 格 sigma 网格，`BasicScheduler` 再在已 shift 的网格上计算；Ccc 之前这些预设直接用未 shift 的公式并删除 `shift`，与 ComfyUI 不等价。现在 `computeKnots(preset, steps, shift)` 全按当前 Shift 视频值复刻：simple 用 shift 后网格的 `simple_scheduler` 取点（8 步 12/3 = `1,0.9882,0.973,0.9524,0.9231,0.878,0.8,0.6316,0`）；karras / exponential 的 `sigma_min` 改为 shift 后的 `flowSigma(0.001)`（约 0.0119 而非 0.001）；beta57 / beta 按 `beta.ppf(...)` 取整后从 shift 网格取值（beta57 8 步 = `1,0.9898,0.9686,0.9327,0.8719,0.7635,0.5631,0.2353,0`；旧值为未 shift 的 `1,0.8894,0.7193,0.5357,0.3611,0.2109,0.0962,0.0244,0`）。项目页、旧 studio/workbench 都传入 Shift，项目页的 ComfyUI 式预设不再把 Shift 显示为“被覆盖”；旧任务参数面板会标明其旧曲线不等价。对这 5 个预设，请求继续带完整 `shift`：video 半值用于换算 knots，audio 半值仍传给 Tela 作为音频 shift；`simple_shift6` 保持固定 shift=6（8 步曲线与 ComfyUI simple+shift6 相同），H3 渐进 V2 保持 TelaCanvas 固定 15 步经验曲线（不是 ComfyUI 调度器）；自定义 Sigma 仍完全覆盖其它设置。与 ComfyUI 对比时还需固定相同 seed，并注意 text encoder、VAE 解码、Spark 注意力与参考视频缩放仍有差异。

## v0.1.8 — 2026-12-27

- **加速 LoRA 识别加入文件夹依据**：以前只按文件名正则 `accel|turbo|dmad|lightx2v|hyperflow|taomate|pika|pdmd` 判定，放在 `models/loras/accel/` 下但文件名是中文的 LoRA 会漏到普通 LoRA 列表。现在先看相对路径的任一目录是否为 `accel` 或 `加速`，再按原文件名关键词兜底；外部 LoRA 仍限制为 H3 候选或明确位于加速目录的文件，并按路径/名称去重，避免把 Flux/Wan 等无关 `turbo` LoRA 混入。因此 `4-6步电影高清化-v21.safetensors` 会显示为加速 LoRA，外部 `loras/accel/` 中不带 h3/minimax 名称的文件也不会漏。

## v0.1.7 — 2026-12-27

- **新增项目文件夹快捷入口**：项目卡片墙顶部「📁 打开项目目录」用于打开 `projects/` 根目录；每张项目卡片「删除项目」上方新增 📁 图标（与更新时间同一行、右对齐），点击打开该项目自己的文件夹（包含六个子目录和 `project.json`）。两者通过 `/api/open_folder` 调用资源管理器，不改变任何项目数据。
- **项目导出改为完整包、导入完整还原**：以前导出只打包 `assets/refs` 与 `assets/inbox`，导致 `anchors`、`merged`、`upscaled`、`videos`、`project.json` 全部丢失。现在导出始终包含六个目录（空目录也保留）与 `assets/project.json`，且按相对路径递归打包（`videos/` 里的子目录不再被压平）；旧项目仍在 `outputs/uploads` 里被引用的参考素材也会收进 `assets/refs/`。导入时恢复六个目录和全部文件，保留嵌套层级，并重写 clip 的 `output_path`、`relay_source_path`、`settings.gen_groups.last_output_path`、`settings.merge_outdir`、`/pmedia` URL 等引用到新项目；不再无故丢弃应有的 clips。导入上限从 1GB 提升到 8GB。

## v0.1.6 — 2026-12-26

- **修复「停止服务」只停引擎、WebUI 后端还在跑**：新增 `/api/service/stop`，有活动任务时 409；否则先停 Tela 引擎，等响应发出后退出 pythonw 后端。前端「停止服务」只在接口成功后提示，并显示“服务已停止”、禁用按钮，不再把只停引擎误报成整个服务已停。

## v0.1.5 — 2026-12-26

- **修复双击「创建桌面快捷方式.bat」没有创建图标**：Windows cmd 对 LF 换行的 UTF-8 `.bat` 在 `chcp 65001` 后会截断命令（复现为 `'nd'` / `'ot'` / `'rshell.exe'` 不是内部或外部命令）。已将 `scripts/创建桌面快捷方式.bat`、`scripts/make_shortcuts.bat`、`scripts/start_webui.bat`、`scripts/install.bat` 统一改为 CRLF；并通过 `cmd.exe` 实际双击路径验证能在项目根目录和桌面生成 `Ccc Studio.lnk`、`旧WebUI.lnk`。另在解压根目录新增 `创建桌面快捷方式.bat` 入口，方便直接看到和双击。

## v0.1.4 — 2026-12-26

- **超分输出归档到项目 `upscaled` 目录**：项目内发起的超分任务现在保存到 `projects/<项目>/upscaled/`，不再堆在全局 `outputs/upscaled`；即使从作品库顶层打开、没有当前 pid，只要来源视频位于某个项目内，也会自动归属该项目。已有项目下次保存/启动后的任务迁移会补建该目录。
- **已完成超分只在文件仍存在时显示**：后端 `/api/jobs` 对 done 状态的超分任务用真实 `Path.is_file()` 返回 `output_exists`；打开超分对比模块后，缺失输出的旧记录不再出现在「已完成的超分」里，也不会再被自动带入右侧预览。HTTP 等其它状态不受影响。启动时还会把带 project_id 的旧超分输出从 `outputs/upscaled` 迁移到对应项目，并更新任务路径；旧来源无法归属项目的遗留文件保留在 `outputs/upscaled`。

## v0.1.3 — 2026-12-26

- **已完成超分列表增加缩略图和文件夹定位**：每个已完成超分项现在显示超分结果的小视频缩略图；「对比」旁新增独立 📁 按钮，点击调用 `/api/open_folder` 传文件路径，用 `explorer /select,` 打开所在文件夹并自动选中该超分文件。缩略图加载失败时显示「⚠ 无法预览」占位并提示文件可能已移动/删除。
- **新建项目默认采样改为 er_sde + 10 步自定义 Sigma**：通过「创建新项目」弹框创建的项目会默认勾选「自定义采样曲线」，Sigma 预设选中 `4 · 10步 Sigmas（吃猪侠）`，K采样器为 `er_sde`、CFG `1`、Steps 锁定为 `10`；已有项目不受影响。
- **创建新项目改为命名弹框**：点击「＋ 创建新项目」不再直接进入空白项目，而是先弹出「创建新项目」对话框填写项目名称；取消留在项目列表，点「确定」且名称合法后才创建并进入项目设置。弹框会提前显示 Windows 文件夹非法字符（`\\ / : * ? " < > |`）、句点结尾和纯符号输入的提示，非法名称不创建。
- **项目文件夹改为「创建日期_英文或拼音」**：显示名保持用户填写的内容（中文仍显示中文）；项目 id/文件夹名改为如 `2026-12-26_telaproject`、`2026-12-26_ceshixiangmu`（中文转无声调拼音、英文小写、空格/标点转下划线），同日同名自动追加 `_2`、`_3`。旧 `proj_…` 项目保持原 id 不受影响。中文转拼音使用内置运行时新增的 pypinyin。
- **主模型 / 加速 LoRA 下拉支持搜索**：点开下拉后顶部有搜索框，可按名称、相对路径或完整路径关键字筛选（多个关键字用空格分隔）；选中后仍写回原模型/LoRA 字段并保留强度联动。浮层挂到页面 body，避免被左侧模型设置卡片裁切或遮挡。
- **其它 LoRA 选择优化**：新增搜索框，本项目模型目录下的非加速 LoRA 优先排在前面并加 `📦` 图标，其它来源保留 `⚠` 非 ASCII 提示；搜索时保留已勾选项，点「＋ 添加」和之后「应用模型设置」都不会丢掉被搜索暂时隐藏的已选 LoRA。列表底部新增「↕ 拖动调整高度」手柄，支持鼠标/触控上下拖动（或聚焦后方向键调整），高度会记住。

## v0.1.2 — 2026-12-26

- **分辨率补上 1.6 MP 档**：16:9 为 `1696×960`，9:16 为 `960×1696`（均为 32 的倍数），位于 1.5 MP 之后；「按比例与 MP 自适应」的 MP 档位也新增 `1.6 MP`。
- **自定义 Sigma 增加 6 个预设下拉**：位于「自定义采样曲线」勾选行右侧，含 5 步（配 DMAD）、Viggle Remake Edit 6 步、8 步、10 步（吃猪侠）、12 步、15 步（吃猪侠）和「7 · 自定义」。选预设会自动勾选并填入对应 Sigma、Steps 自动显示点数−1；选「7 · 自定义」会清空输入并自动勾选，等待手填。手动把输入改成内置序列会同步认回预设，改成其它合法序列则显示「自定义」。
- **模型设置说明改为可折叠「怎么设置？」**：红框说明现在默认展开，内含 Tela 默认 Pika H3 Flex、DMAD 8-step、LightX2V Turbo Ref2VA v1.0 768p 三套采样配方；折叠后只保留标题，展开/折叠状态会记住。参数区改为同一行放 `K采样器 / steps / CFG`，下一行并排放 Shift 常用预设下拉和自定义输入框。
- **模型设置面板补全 CFG 与 Shift**：K采样器、steps、CFG、Shift 现在同处一组，CFG 可直接填写并真正提交给 Tela；Shift 提供常用预设下拉（标准 12/3、轻快 6/3、平滑 15/3、电影感 17/3）和可填写自定义值（如 8/2）的输入框，下方新增「这几个是什么？」说明。选择 H3 渐进 V2 预设仍会套用 er_sde / 15 步 / CFG 1 作为默认值，但之后手动改 CFG、采样器会按所填值生效（Steps 仍锁定 15）；调度器预设或自定义 Sigma 生效时 Shift 仍不参与采样。修复先前 datalist 按当前值过滤导致只看到 12/3 的问题。
- **作品库缩略图可放大预览**：点击「从作品库选择」里的缩略图会打开更大的播放窗口；点击视频或底部播放按钮切换播放/暂停，底部有进度条和右下角「全屏」按钮；关闭预览回到原位，原作品库选择弹窗、筛选和滚动位置都保留。
- **H3 渐进 V2 锁定 Steps=15**：选中 V2 预设后 Steps 输入框自动显示 15 并禁用，避免手动改成 25 被误以为生效（V2 是固定 16 节点 / 15 步曲线，提交时以 knots 点数为准）；改回其它预设或勾选自定义曲线后恢复相应逻辑。
- **修复“应用模型设置”无条件重启引擎**：现在先比较当前 Tela profile；checkpoint/LoRA 组合未变时只保存，不再因为改 steps、采样器、调度器或 CFG 而重启。组合确实变化且有运行中/排队任务时，不重启也不打断当前任务，下一次生成前自动切换。后端 `/api/engine/restart|stop|free` 在存在活动任务时返回 409；渲染轮询发现 Tela 任务 404 时立即报“任务已丢失，请重新生成”，不再假运行约 30 分钟。
- **新增 Simple Shift6 调度预设与自定义 Sigma/knots 曲线**：`simple_shift6` 是 simple flow shift=6 的曲线，8 步时 `1,0.976744,0.947368,0.909091,0.857143,0.782609,0.666667,0.461538,0`，选择后 steps 自动设为 8（其他步数按同一 shift=6 公式计算），标签为 `Simple Shift6 (shift=6; steps=8)`。调度器预设下方新增「自定义采样曲线」勾选框+输入框：勾选后必须填写合法序列并完全覆盖预设/Shift，取消勾选则使用上面的调度器预设。输入须为 0–1、严格递减、末尾 0 的逗号分隔 sigma，点数−1 即步数（勾选自定义时 Steps 输入框禁用并显示由曲线计算的实际步数）；不合法会提示并阻止提交。旧 WebUI 同步增加 Simple Shift6 选项（原有 knots 输入保留）。已用 headless Edge 验证保存、勾选预填、非法拦截和真实提交 payload。
- **修复取消任务被误报为“渲染失败”**：取消链式任务时现在会连带取消当前 render 子任务；若子任务已取消，父链保持“已取消”状态，不再变成失败并显示空的“第 1 组渲染失败：”。任务异常退出时也会保留已有的 cancelled 状态，避免把用户取消写成引擎故障。
- **修复 beta57 调度器曲线**：旧实现误把 beta57 写成对称 `Beta(0.57, 0.57)`；现已改为与 ComfyUI/RES4LYF 一致的 `beta_scheduler(alpha=0.5, beta=0.7)`，并更正项目工作台、旧 WebUI 的三处界面标签。旧曲线每步 sigma 偏高、去噪不足，会导致画面偏软。举例（10 步）：旧 `1,0.9651,0.8849,0.7736,0.6419,0.5,0.3581,0.2264,0.1151,0.0349,0` → 新 `1,0.9188,0.7906,0.646,0.4995,0.3611,0.2384,0.1373,0.062,0.0156,0`。Ccc 直接换算为 Tela `knots`，不经过 ComfyUI 的 model_sampling 离散取整；既有成片不会追溯变化。
- **修复 Tela 调度器预设被 `steps` 覆盖**：Tela 0.5.26 按 JSON 键排序解析，后续的 `steps` 会清除显式 `knots`；现在有 `knots` 时不再提交 `steps`，所选调度器预设才会真正生效。
- **新增自动输出命名**：默认 `H3CSVideoYYYY-MM-DD-NN.mp4` / `H3CSImageYYYY-MM-DD-NN.png`；队列弹窗顶部新增命名卡，可开关自动命名、自定义视频/图片前缀并实时预览；编号入队时预占、每日从 01 开始、并发/重启不重名。
- **新增 Cobijada H3 Hybrid 支持入口**：「H3 渐进 V2（Cobijada：er_sde / 15 步 / CFG 1）」预设，以及主模型下拉里区分原始 Cobijada（Tela 0.5.26 不兼容）和 `_tela` 兼容副本。
- **新增独立后端启动脚本**：`scripts/start_backend_independent.ps1` 通过 WMI 拉起官方 launcher，避免从终端/自动化工具启动时后端随调用者进程退出；原有桌面快捷方式不变。
- 更新 `NOTICE.md` 与 README：补充 TelaCanvas、Cobijada/MiniMax H3 的许可与署名说明（仓库仍不含模型权重）。

## v0.1.1 — 2026-12-25

- 新增左下角设置中心：在「通用设置」下依次收纳 **模型来源** 与 **引擎设置**。
- 模型来源：内置模型库状态、查找顺序、ComfyUI 模型目录输入/保存、额外模型数量状态、引擎/FFmpeg/运行时路径提示。
- 引擎设置：文本编码器、底模/编码器量化、Spark、步缓存、Spectral、ref-tokens/ref-cache、CRF、像素格式与主机内存预算统一移入左下角设置弹窗；顶栏旧入口移除。
- 模型清单重扫后同步项目下拉（刷新项目页面即可）；英文/主题等外观设置切换时扩展设置区自动重建。

## v0.1.0 — 2026-12-25

首个公开的、实验性尝鲜版本。

- Ccc Studio 项目工作台：视频生成组、参考素材拖拽上传、实时预览与内存自适应。
- 剪辑台、按段裁剪/过渡、合并成片、种子管理、生成参数快照与可复制参数面板。
- 作品库选择器：送剪辑台可连续选择不关窗、带入超分对比、查看参数、打开文件夹，以及时长/帧率/分辨率/大小/帧数/生成耗时。
- 项目内新增「检查更新.bat」：从 GitHub Release 检查新版本，确认后才下载并仅更新程序本体。
- 公开包不包含模型、素材、生成结果、用户项目和本机配置。
- 完整 Windows 可运行包作为本 Release 的附件提供（含运行时、Tela 引擎、FFmpeg；不含模型）。

> 个人测试用的实验性半成品，仅供学习交流。项目仍在持续开发完善，可能随时改动或失效。
