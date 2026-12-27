# Ccc Studio 检查更新器

在项目根目录双击 `检查更新.bat`（英文别名 `check_update.bat`）。更新器只依赖 Python 标准库，由完整包里的 `runtime\python.exe` 运行。

## 流程

1. 访问 `https://api.github.com/repos/Ccm-Tim/Ccc-Studio-Minimaxh3-Tela/releases/latest`，读取最新 Release 标签。
2. 如果 Release 资产里有 **`engine_release.json`**（引擎更新清单），读取并校验清单，再与本机 `engine/engine.json` 比较引擎版本、构建 id 和包 SHA256（并检查本机引擎文件大小）。
3. 比较本机根目录 `VERSION` 与 Release 标签，决定更新计划：
   - 程序有新版本 → 更新程序本体；
   - Release 有引擎清单且与本机引擎不一致 → 更新引擎；
   - 两者都没有 → 提示已是最新；用 `--check-only` 只检查不修改。
4. 有更新时先弹窗列出本次会更新哪些部分、引擎包大小，点“是”才开始下载。程序来自 Release 源码包；引擎来自同一 Release 里清单指定的 zip 资产（名字必须与清单的 `asset` 一致）。
5. 下载后先验证、再修改：
   - 程序包：路径安全、`VERSION` 与 Release 一致后，才替换白名单里的程序文件；
   - 引擎包：验证资产 digest/大小、整包 SHA256，解压到项目根目录临时目录后逐个核对文件大小和 SHA256、`bin/tela.exe --version`，全部通过才停服安装。
6. 安装顺序：先按白名单替换程序文件（备份旧程序到 `%LOCALAPPDATA%\CccStudioUpdater\backups\`），再把 `engine/` 改名为 `engine.ccai-backup-<时间戳>`，把校验好的新引擎移入 `engine/`，确认 `engine/engine.json` 与清单一致。旧引擎备份只保留最近一份。
7. 任一步失败：
   - 引擎替换失败 → 立即把旧引擎改回 `engine/`；
   - 程序已更新而引擎失败 → 从程序备份恢复程序文件；
   - 校验失败/下载失败发生在写入前 → 不改任何文件；
   - 断电/崩溃导致引擎换目录中断 → 下次运行更新器时会先根据 `.ccai_engine_update.json` 自动恢复旧引擎。

## 程序更新白名单（不变）

- 目录：`app/`、`assets/`、`scripts/`、`tools/updater/`、`旧启动器（备用）/`
- 根文件：`launcher.pyw`、`run_server.py`、`README.md`、`使用说明.txt`、`CHANGELOG.md`、`NOTICE.md`、`config.example.json`、`VERSION`、`检查更新.bat`、`check_update.bat`

## 保护路径（指纹校验，不允许被更新改动）

`models/`、`projects/`、`outputs/`、`config.json`、`提示词库/`、`runtime/`、`tools/ffmpeg/`。`engine/` 只在有验证通过的引擎更新时才会整体替换，同样先备份、可回滚。

## 引擎更新资产规格

Release 需上传两个资产：

| 资产 | 说明 |
|---|---|
| `engine_release.json` | 引擎清单（文件名必须正好如此） |
| 清单 `asset` 字段指定的 zip | 引擎整包，内部目录结构为 `engine/...`，不包含 `engine/engine.json` |

清单字段（`schema: 1`）：

```json
{
  "schema": 1,
  "engine_version": "0.6.1",
  "build_id": "tela-0.6.1-pr576-cu128-sm86-89-120",
  "asset": "Ccc-Studio-engine-v0.6.1-universal.zip",
  "sha256": "<zip 的 sha256>",
  "size": 619197490,
  "files": {
    "bin/tela.exe": {"size": 167547392, "sha256": "<文件 sha256>"},
    "bin/tela.dll": {"size": 166185984, "sha256": "<文件 sha256>"}
  }
}
```

`files` 列出引擎目录中除 `engine/engine.json` 之外的所有文件。发布前用 `tools/release/make_engine_package.py` 生成清单与 zip，详见 [tools/release/README.md](../release/README.md)。GitHub 为引擎 zip 提供的资产 `digest` 应等于 `sha256:<清单的 sha256>`，大小应等于清单 `size`；不一致会中止。

## 运行中检查

- 只要检测到本机 Ccc Studio 后端在监听（默认端口 17910–17913、18080、18081 或 `config.json` 的 `backend_port`），或者检测到 `tela.exe` 进程，更新器就中止并提示先在 Ccc Studio 顶栏点 **停止服务**；不会强行关闭或替换正在使用的引擎。
- 下载完成后、写入文件前会再次检查运行状态。
- 只在更新时要求停止；`--check-only` 不修改文件。

## 旧版本升级说明

v0.1.10 及更早的随包更新器只会更新程序本体，不认识引擎清单。因此旧包第一次点“检查更新”会先把程序/更新器升级到新版，这次执行期间仍由旧更新器代码处理，不会动引擎；再次点“检查更新”时已换成新更新器，会检测到引擎不一致并下载安装。之后的版本可以一次点击同时完成程序与引擎更新。

## 仅用于测试的参数

```text
runtime\python.exe tools\updater\update.py --check-only
runtime\python.exe tools\updater\update.py --root <测试目录> --yes --no-gui --skip-running-check
```

日常使用直接双击 `检查更新.bat` 即可，不需要这些参数。`--skip-running-check` 只用于隔离测试目录，正式安装不要使用。
