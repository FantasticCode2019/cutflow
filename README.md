# Cutflow

**用时间线、逐字稿或中文指令剪视频。** Cutflow 是一款面向 macOS 和 Windows 的本地视频编辑器。你可以说「删掉开头两秒」，在时间线上拖动切点，再用命令行批量导出。三种方式共用同一份 `.cutflow` 工程，原始素材保持不变。

[下载正式版](https://github.com/FantasticCode2019/cutflow/releases/latest) · [功能总览](#功能总览) · [使用指南](docs/user-guide.md) · [命令行](docs/cli.md) · [安装 Codex Skill](skills/README.md) · [开发与构建](#开发与构建)

![Cutflow 剪辑界面，左侧为 GIF 和 PNG 贴纸库，右侧可调整关键帧，下方为多轨时间线](docs/stickers.png)

## 下载与安装

从 [GitHub Releases](https://github.com/FantasticCode2019/cutflow/releases/latest) 的 **Assets** 下载对应文件。客户端内置 FFmpeg、FFprobe、whisper.cpp 和多语言 Base 模型。剪辑、识别字幕和导出都可以离线完成，无需账号或 API 密钥。

| 平台 | 下载文件 | 安装方式 |
| --- | --- | --- |
| macOS 14 及以上，Apple Silicon | `Cutflow-版本号-macOS-arm64.dmg` | 打开磁盘映像，将 Cutflow 拖入「应用程序」 |
| Windows x64 | `Cutflow-版本号-Windows-x64.exe` | 运行安装向导，选择安装目录 |
| Codex 用户，可选 | `Cutflow-CLI-Skill.zip` | 安装客户端后按 [Skill 说明](skills/README.md)配置 |

安装前请用同一版本的 `SHA256SUMS` 核对下载文件。签名与公证状态见各版本发布说明。已安装的客户端可在「帮助 → 检查更新」手动查询新版。

## 第一次剪辑

1. 在空白工程点「打开示例工程」，用内置的海边、雨夜和城市镜头试剪。
2. 在「成片」模式下，使用本地指令输入「第 2 到 5 秒在右上角放一个跳动的爱心」。预览后点「应用贴纸」，再拖动画面中的爱心调整位置。
3. 拖选时间线上的一小段，点「合成预览」检查画面、字幕和混音。按 `⌘/Ctrl + S` 保存工程，在「导出」选择全片或「仅选区」，生成 MP4。

剪采访或口播时，换用「试用口播样例」，在「逐字稿」里选英语并点「识别字幕」。点击一句话试听，勾选几句后点「仅保留」，就能按台词剪出一段短片。[查看完整步骤和快捷键](docs/user-guide.md#第一次剪辑)

## 功能总览

| 想做什么 | 可以用到的功能 |
| --- | --- |
| [整理素材](docs/user-guide.md#按画面找补充素材) | 按颜色、构图或场景找镜头，跨素材检索已索引的台词和画面，试听后按顺序插入。品牌库可跨工程复用片头、贴纸和配乐。 |
| [精调时间线](docs/user-guide.md#时间线精调) | 分割、重排、向外恢复、联动相邻切点、逐帧修剪、变速。支持跨轨多选、成组移动、锁轨和选择性粘贴属性。 |
| [用语音和文字粗剪](docs/user-guide.md#一句话粗剪和接管) | 去静音、查找重复句、提取重点、匹配补充画面和配乐。可以打断助手，修改其中一步，再继续剪辑。 |
| [制作字幕](docs/ai-captions.md) | 本地转录、选区重识别、说话人标注、按句或字词剪辑，支持字幕样式、双语排版、SRT / VTT 导入和 SRT 导出。逐词剪辑需要字词时间码。 |
| [叠加画面与贴纸](docs/user-guide.md#贴纸) | 主轨上方有 4 条叠加轨。拖入 GIF、PNG、静态 WebP 或视频，设置位置、缩放、旋转、透明度、关键帧和缓动。 |
| [处理画面](docs/user-guide.md#调色构图与跟踪) | 多机位对齐、画中画、绿幕、转场、防抖、竖版取景和跟踪打码。调色支持白平衡、曲线、HSL、LUT、示波器、分屏对比和参考镜头匹配。 |
| [处理声音](docs/user-guide.md#重排插入和音画分离) | 分离音频，分别控制原声、分离音频和音乐。可调音量关键帧、声画偏移、降噪、均衡、配乐闪避和响度。 |
| [预览与恢复](docs/user-guide.md#保存恢复与迁移) | 自动切换流畅代理，按选区合成预览。保存多个剪辑方案进行对比，恢复草稿、重连素材或打包工程迁移。 |
| [使用 FFmpeg 工具](docs/mac-skill-matrix.md) | 在客户端检测黑边、裁切、定格、倒放、制作图片序列与网格、测量响度，检查媒体参数并生成报告。 |
| [批量生产视频](docs/automation.md) | 在桌面端编排文件夹工作流，预检后试跑一条，批量生成横版、竖版和可编辑工程。工作流 JSON 可交给 CLI 重复执行。 |

### 可选的 AI 和外部服务

在「设置中心」接入兼容 Chat Completions 且支持 JSON 输出的模型。剪辑提案、字幕翻译、长片拆短片和脚本动画共用这套配置。可以在应用前试听、修改或移除提案中的步骤。

- **智能创作**支持无旁白演示选段、音乐卡点和图文编排。画面理解、智能跟随和智能跟踪需要支持图片的模型。用于隐私遮挡时，请逐帧复核打码结果。
- **外部接口**可分别配置语音识别、MP3 配音、JSON POST 和 MCP 工具。使用远程服务时，相关台词、音频或抽样画面可能会发送给服务商，请先核对发送范围。

[服务配置与隐私](docs/ai-services.md) · [智能创作](docs/creative-studio.md) · [AI 提案审阅](docs/proposals.md) · [转录范围](docs/transcription-scope.md)

## 导出与交接

- **交付成片**　导出全片或选区，选择 720p、1080p 或 4K、H.264 或 HEVC，帧率最高 60 fps。Mac 可优先使用 VideoToolbox 硬件编码。合成预览使用 CPU，最终导出从原片读取。
- **长片导出**　加入后台队列后可以继续剪辑。重启后可恢复未完成任务。提前开启[分段续算](docs/segments.md)，可复用已通过校验的视频段和混音。
- **[成片质检](docs/quality.md)**　导出前检查缺失素材、字幕越界和图层遮挡。导出后可按时间码复核黑场、冻结、静音和音频峰值。
- **[换软件继续剪](docs/handoff.md)**　导出 Premiere XML、Final Cut Pro XML、DaVinci Resolve 时间线、OTIO、EDL 或通用镜头包，也可交付 ProRes 母版和 WAV 分轨。剪映专业版与 CapCut 草稿仍属实验功能，尚未在目标软件内验证，可改用随附镜头、混音和字幕。

普通 `.cutflow` 保存剪辑和素材路径，换电脑请使用「打包工程」。工程包和可编辑时间线交接包可能包含原片中已剪掉的内容，分享前请核对。

## 命令行、Skill 与 MCP

Mac 的 CLI 在 `Cutflow.app/Contents/Resources/cutflow`，Windows 在安装目录的 `resources\cutflow.cmd`。将所在目录加入 PATH 后，可在包含 `a.mp4` 和 `b.mp4` 的目录执行以下命令。换用自己的文件名，预演后再应用。

```sh
cutflow create demo.cutflow a.mp4 b.mp4 --ratio 16:9
cutflow edit demo.cutflow --command "剪掉开头 2 秒" --dry-run
cutflow edit demo.cutflow --command "剪掉开头 2 秒"
cutflow export demo.cutflow -o final.mp4 --height 1080 --progress
```

- [CLI 参考](docs/cli.md)和[剪辑步骤](docs/cli-editing.md)包含命令、参数及 JSON 任务示例。运行 `cutflow schema --json` 可读取参数定义。
- [Cutflow CLI Skill](skills/README.md) 让 Codex 调用本机 CLI。安装后可说「用 $cutflow-cli 把两段视频各取前 4 秒拼起来，加标题，保存工程并导出 720p MP4」。
- [本地 MCP 服务](docs/mcp-server.md)让其他助手在指定目录读工程、预演并执行剪辑。写入、导出和外部服务调用分别授权。

## 开发与构建

在仓库根目录使用 Node.js 24 和 npm。首次准备依赖、媒体工具和识别模型需要联网。macOS 构建 whisper.cpp 还需要 CMake 和 Xcode 命令行工具。

```sh
npm ci
npm run setup:ffmpeg
npm run setup:whisper
npm start
```

用 `npm run check` 检查类型，用 `npm test` 运行自动化测试。用 `npm run pack` 生成本机应用目录，或用 `npm run dist` 构建安装包。正式发布流程会并行构建 macOS 和 Windows 客户端。

[开发命令与测试](docs/user-guide.md#开发与构建) · [代码架构](docs/architecture.md) · [运行时与许可](docs/runtime.md) · [素材与模型来源](docs/user-guide.md#实现与来源) · [Mac 性能实测](docs/mac-editing.md) · [正式发布流程](docs/release.md)
