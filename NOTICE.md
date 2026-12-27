# 第三方组件与使用声明

本项目是个人测试用的**实验性半成品**，仅供学习交流，仍在持续开发完善，不保证功能完整、稳定或适用于生产环境。

## 第三方组件

- [sfumato-ai/tela](https://github.com/sfumato-ai/tela)：Tela 推理引擎。其许可证、第三方声明和版权归上游作者所有（见上游仓库以及完整 Windows 发布包中的 `engine/LICENSE`、`engine/THIRD_PARTY_NOTICES.txt`）；本项目不更改其许可证。本项目源码仓库不包含引擎二进制。
- FFmpeg / ffprobe：完整 Windows 发布包包含预构建的 FFmpeg 工具，许可见其上游项目及打包版本附带的信息；本项目不将其作为自有代码声明。
- PyInstaller 以外的 Python 内嵌运行时及其第三方 Python 包：版权分别归 Python Software Foundation 与各包作者所有；完整发布包保留其中的许可证文件。
- 参考与致谢：[panxxpan/Tela-H3-Studio](https://github.com/panxxpan/Tela-H3-Studio)、[ComfyUI-Mie-Tela](https://github.com/MieMieeeee/ComfyUI-Mie-Tela)、[fufay/tela-canvas](https://github.com/fufay/tela-canvas)（MIT；其 0.0.7 文档记录了 Cobijada 兼容转换与 H3 渐进采样预设，本项目据此验证并实现 V2 曲线）。

## 模型

仓库和完整发布包**均不包含任何模型权重**。`models/` 只带六个空的分类目录和一份放置建议。模型文件的版权、许可证和使用限制属于各模型作者/发布者；请自行从合法来源获取并遵守其条款。

- **Cobijada MiniMax-H3 Hybrid（Pruned, Uncensored）**：由 [Winnougan](https://huggingface.co/Winnougan/Cobijada_Minimax-H3_Hybrid_Pruned_ComfyUI) 合并并量化；其模型卡把该合并/量化仓库标为 Apache-2.0，并明确底层 MiniMax H3 权重仍受 MiniMax 原许可约束。MiniMax H3 Community License Agreement 有适用地域、使用限制和二次分发义务（包括随附协议、修改声明、NOTICE 及商业界面署名等）；公开上传权重前须逐条核对，尤其不能把“Apache-2.0 模型卡”当作可以忽略底层 H3 许可。本项目的 `*_tela.safetensors` 是仅补充量化标记的修改副本，不是上游官方文件。

## 用户数据

公开仓库不包含任何本机生成的视频、图片、参考素材、提示词库、项目文件、任务日志、模型文件、本机配置或 Windows 快捷方式。更新器只替换程序本体和 Release 提供且校验通过的 Tela 引擎，不触碰 `models/`、`projects/`、`outputs/`、`config.json` 等用户数据/模型路径。

本仓库目前未声明可商用的统一开源许可证；如需复用原创代码，请先确认第三方组件许可并联系仓库作者。仅供学习交流。
