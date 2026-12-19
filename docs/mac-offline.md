# D01 · Mac 离线包检查

适用于 Apple Silicon 上已打包且签名完整的 Cutflow。构建机需有 Node.js、项目依赖与 Xcode 命令行工具。按 [README](../README.md) 准备媒体工具与语音资源，执行 `npm run pack` 后在仓库根目录运行。

```sh
node scripts/mac-offline.mjs release/mac-arm64/Cutflow.app --verify-only
node scripts/mac-offline.mjs release/mac-arm64/Cutflow.app
```

[检查脚本](../scripts/mac-offline.mjs) 默认使用上述路径，也接受 `CUTFLOW_APP` 指定包内的 `Contents/MacOS/Cutflow`。完整流程包含静态检查。

| 阶段 | 通过条件 |
| --- | --- |
| 包内文件 | 主程序、app.asar、样片、FFmpeg、FFprobe、Whisper、模型和随附许可等均在预期路径且可读。检查可执行权限、模型 SHA-256、三个命令行程序的 arm64 直接动态链接库及整个应用的本地签名。缺件时报告具体路径。 |
| 隔离启动 | 使用空工具目录作为 PATH，临时主目录、工作目录和用户数据目录。应用不继承开发机的工具和远程服务配置。确认当前程序从指定包运行，语音识别使用本地模型。 |
| 真实媒体操作 | 通过桌面桥接接口导入复制到中文路径的英文口播样片，检查多段转录及关键词。截取第 1 至 4 秒，生成和解码 360p CPU 合成预览，导出 720p H.264 与 AAC，使用包内 FFprobe 核对帧数和时长，再用包内 FFmpeg 完整解码音视频。 |
| 调用来源 | 在测试进程中检查实际启动的媒体工具和 Whisper 的模型路径。遇到包外工具、外部模型或拦截到的网络访问时，检查失败。结束后清理临时数据。 |

## 本轮结果

2026-12-19 在 Apple M3 Pro、macOS 14.5 和打包的 Cutflow 0.12.0 上通过。核对三个程序的 arm64 链接依赖，FFmpeg 和 FFprobe 各 29 项，Whisper 3 项，均为系统库。临时故障样例分别移除 11 个检查文件、替换一项为包外链接或损坏模型，13 项均被识别。原始测试包未被修改。

| 应用内操作 | 结果 |
| --- | --- |
| 隔离运行 | 工具路径及模型均指向包内。记录到 FFmpeg 14 次、FFprobe 3 次、Whisper 1 次，其中含两次软件合成。未检测到审计范围内的包外命令或联网请求 |
| 转录与预览 | 口播识别为两段，关键词匹配。360p 预览可解码，时长 3 秒 |
| 视频导出 | 1280 × 720，90 帧，H.264 视频与 AAC 音频均完整解码 |

[Mac 自动构建](https://github.com/FantasticCode2019/cutflow/actions/runs/50491626003)已在打包后执行该流程。命令调用次数仅描述本次本机样本。

## 验收边界

启动时限制 Chromium DNS 和代理，窗口就绪后拒绝主进程的 `fetch`，拦截默认会话的 HTTP、HTTPS、WebSocket 和 FTP 请求。该测试覆盖应用内上述调用路径，未关闭整机网络，也未覆盖任意原生套接字。Playwright 通过本机调试连接驱动客户端。文件选择和另存对话框由脚本提供临时路径。本地签名校验不能证明已通过正式签名与公证。

完整实机验收还需在没有开发工具、系统 FFmpeg、Python 或已有 Cutflow 配置的 Mac 上，断开网络后从访达启动同一份应用。手动完成导入、转录、合成预览、导出及播放，记录系统版本、构建标识和结果。
