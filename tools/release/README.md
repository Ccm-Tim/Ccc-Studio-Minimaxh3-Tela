# Ccc Studio 发布资产构建（引擎更新用）

更新器现在支持两类更新：

- **程序更新**：读取 Release 源码包，按原白名单替换程序文件（`app/`、`assets/`、`scripts/`、`tools/updater/`、`旧启动器（备用）/` 及根目录文档/启动脚本/`VERSION`）。
- **引擎更新**：读取同一 Release 的 `engine_release.json`（引擎清单）资产；清单里的引擎与本地 `engine/engine.json` 不一致时，下载并校验清单指定的引擎 zip，停服后整体替换 `engine/`，旧引擎备份在项目根目录 `engine.ccai-backup-*`，失败自动回滚。

## 发布包含引擎改动的版本时

在构建了新的 `engine/` 后、创建 GitHub Release 前运行（路径按实际调整）：

```bat
runtime\python.exe tools\release\make_engine_package.py ^
  --build-id "tela-0.6.1-pr576-cu128-sm86-89-120" ^
  --out-dir "D:\Ccc-release-artifacts"
```

脚本会生成：

| 文件 | 用途 |
|---|---|
| `D:\Ccc-release-artifacts\Ccc-Studio-engine-v<版本>-universal.zip` | 上传为 Release 资产；内部目录结构为 `engine/…` |
| `D:\Ccc-release-artifacts\engine_release.json` | 上传为 Release 资产，文件名必须正好是 `engine_release.json` |
| 项目根目录 `engine_release.json` | 随源码提交，供审查来源；不属于启动必需文件 |
| `engine\engine.json` | 本机已安装引擎的清单，供完整 ZIP 包和更新器读取 |

**每次引擎内容（二进制、CUDA DLL、assets、presets 等）变化，都要重新运行脚本并换 `--build-id`。** 仅改 UI/程序代码、不换引擎时，沿用上一次的 `engine_release.json` 与引擎 zip 内容即可（`--build-id` 不变）；但**每个 Release 都要上传当前的引擎清单和对应的引擎 zip**（可以把上一次的引擎包原样再上传一次），因为更新器只读取最新 Release 的资产。本地引擎已与清单一致时不会重复下载。

创建 Release（draft）时上传：

1. `engine_release.json`（来自构建输出，或根目录副本）
2. 引擎 zip（文件名必须与清单的 `asset` 字段一致）
3. 完整 Windows ZIP（新用户下载；内含本机 `engine/` 和 `engine/engine.json`）

发布后确认：

- Release 资产 `engine_release.json` 可下载，内容与根目录清单一致；
- 引擎 zip 的 GitHub 资产 `digest` 为清单中的 `sha256:<sha256>`，资产大小与清单 `size` 一致；
- 在旧版本完整包（例如 v0.1.10）上双击「检查更新」：第一次把程序更新到带新更新器的版本；再次双击会检测到引擎不一致，并自动下载/安装引擎。新完整包用户以后程序或引擎更新都是一次点击完成。

## 注意

- 更新器在 GUI 模式下要求先停止 Ccc Studio（或至少不存在监听端口的后端与 `tela.exe` 进程）；检测到运行中服务/任务会中止，不下载、不修改。
- 程序备份在 `%LOCALAPPDATA%\CccStudioUpdater\backups\`；引擎备份保留一份在项目根目录 `engine.ccai-backup-*`。打包完整 ZIP 时排除 `engine.ccai-backup-*`、`.ccai_engine_staging-*` 和 `.ccai_engine_update.json`。
- 清单/资产校验失败会在写入前中止；引擎替换失败会自动恢复旧引擎，并回滚本次已更新的程序文件。
