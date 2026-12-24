# Ccc Studio 检查更新器

在项目根目录双击 `检查更新.bat`（英文别名 `check_update.bat`）。

流程：

1. 用标准库访问 `https://api.github.com/repos/Ccm-Tim/Ccc-Studio-Minimaxh3-Tela/releases/latest`，读取最新 Release 标签。
2. 与本机根目录的 `VERSION` 比较；只有 GitHub 版本更高才会提示是否确认更新。
3. 用户点击“是”后才下载该 Release 的源码包；点“否”不下载、不改任何文件。
4. 校验压缩包路径安全、版本一致后，仅把白名单里的程序文件替换到当前项目：
   - 目录：`app/`、`assets/`、`scripts/`、`tools/updater/`、`旧启动器（备用）/`
   - 文件：`launcher.pyw`、`run_server.py`、`README.md`、`使用说明.txt`、`CHANGELOG.md`、`NOTICE.md`、`config.example.json`、`VERSION`、`检查更新.bat`、`check_update.bat`
5. 更新前后对以下受保护路径做指纹校验，要求完全相同：

   `models/`、`projects/`、`outputs/`、`config.json`、`提示词库/`、`runtime/`、`engine/`、`tools/ffmpeg/`

   任何异常会中止并尝试从备份恢复程序文件。脚本从不复制、删除或改写这些受保护路径。

备份位于 `%LOCALAPPDATA%\CccStudioUpdater\backups\`。更新不会下载任何模型，也不会修改正在生成的任务；检测到本地服务仍在运行时会中止并提示先关闭 Ccc Studio。

## 仅用于测试的参数

```text
runtime\python.exe tools\updater\update.py --check-only
runtime\python.exe tools\updater\update.py --root <测试目录> --yes --no-gui --skip-running-check
```

日常使用直接双击 `检查更新.bat` 即可，不需要这些参数。
