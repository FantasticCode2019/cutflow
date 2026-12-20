---
name: cutflow-cli
description: 用 Cutflow CLI 在本机剪辑视频，创建或修改 .cutflow 工程，跨素材搜索镜头与台词，制作字幕、GIF 和 PNG 贴纸、配乐、调色、镜头匹配与特效，批量导出成片或审阅 AI 剪辑提案。适用于指定 Cutflow、需要可继续编辑的 Cutflow 工程，或用命令行自动化剪辑本地素材的请求。
---

# Cutflow CLI

通过已安装的 CLI 完成用户请求。保留原始素材，按用户需要交付工程、视频或字幕。普通剪辑可直接生成结构化步骤，无需额外调用模型。

## 定位命令

在用户的工作目录执行。下文及参考中的 `cutflow` 代表实际入口。

- macOS 使用 `sh "/此技能的绝对路径/scripts/cutflow.sh"` 替代 `cutflow`。从本文件的位置确定技能目录，保留引号。启动器依次查找 `CUTFLOW_CLI`、安装时指定的路径、PATH、系统和用户的应用程序目录。单独传 `--locate` 可查看入口。它不会自动下载软件。
- Windows 在 PowerShell 用 `Get-Command cutflow`，或用 `& "$env:CUTFLOW_CLI"` 执行已指定的 `resources\cutflow.cmd`。复杂参数用 UTF-8 JSON 文件和带引号的 `'@steps.json'`。
- 首次使用或运行环境有变时执行 `cutflow doctor --json`。核对 FFmpeg、FFprobe，转录前检查 `result.asr`。入口缺失时可让用户指定已安装的 CLI 路径。用 `cutflow schema --json` 核实本机命令和参数目录。旧版缺少 `result.entries` 时使用本机帮助和随附示例。

## 剪辑与检查

生成步骤前先查对应名称，例如 `cutflow schema step overlay --json`。按 `result.schema` 的必填字段、单位和范围修改 `result.example`。任务、创作参数和特效分别查 `task`、`creative`、`effect`。预演失败按 `error.path` 定位字段，检查当前素材和轨道后重新预演。详见[参数查询和贴纸预演](references/editing.md#参数查询和贴纸预演)。

1. 新素材先执行 `cutflow probe "原片.mp4" --json`。已有工程读取 `cutflow info "工程.cutflow" --json`，需要操作列表、时间线或逐字稿时再加 `--full`。留意轨道锁、待审阅步骤、素材引用和 `revision`。
2. 单次合成优先用 `run` 任务，多次修改用 `edit`。先核对任务里所有输入、输出和服务调用。任务文件中的相对路径以文件所在目录为准，`run -` 从标准输入读取时以当前目录为准。默认步骤用拼接原片秒数，`"clock":"output"` 用执行该步骤之前的成片秒数。
3. 复杂或有歧义的剪辑先本地 `--dry-run`，检查实际时长和轨道。用户只要方案时停在预演或提案。编辑已有工程优先 `-o` 另存，按用户要求原地写回时传 `--if-revision` 和刚读取的版本号。冲突时重读比较，保留他人修改。不要擅自解锁或覆盖已有文件。
4. 执行后检查退出码和 stdout 的 `ok`。进度和系统诊断可能出现在 stderr，只解析 stdout 的 JSON。用 `info` 核对保存结果，`probe` 核对成片时长、尺寸和音轨。报告实际输出路径和未验证项。工程引用原素材，长期使用包内样例时先复制所需素材到工程目录，跨设备交付可用 `package`。文件探测无法证明画面或字幕内容正确。
5. 远程模型、语音、JSON 和外部 MCP 仅在用户已授权相应服务与数据范围时使用 `--allow-remote`。该选项作用于整条命令，`run --dry-run` 也可能发送数据并计费。密钥使用环境变量或用户指定的 `--config`，不要将密钥写入任务、工程或回复。

## 按需查阅

- [跨素材搜索与选片](references/workflows.md#跨素材搜索与选片) 用 `creative find` 离线搜索。只在需要补充索引时使用 `creative index`，发送缩略图或语音前确认授权。
- [专业调色](references/editing.md#专业调色) 支持批量复制参数。[匹配参考镜头](references/workflows.md#匹配参考镜头) 可离线为每段素材计算独立参数。
- [自然语言贴纸与关键帧](references/workflows.md) 支持离线规划、替换、动画和跨端审阅。
- [剪辑示例](references/editing.md) 涵盖拼接、字幕、GIF / PNG、已有工程和 FFmpeg 工具。
- [剪映与其他软件交接](references/workflows.md#剪映与其他软件交接) 用 `handoff --target` 导出剪映、CapCut、Final Cut、Premiere、达芬奇、OTIO、EDL、通用镜头、ProRes 或 WAV。先预演，说明原片范围与兼容限制。
- [长片分段续算](references/workflows.md#长片分段续算) 用 `export --segment-seconds 60` 保留可复用的视频段和混音，查看 `result.segments`。
- [交付质检](references/workflows.md#交付质检) 用 `preflight` 核对导出选区、离线素材与字幕，按需用 `inspect` 列出待复核的文件和时段。
- [字幕、AI 审阅与自动化](references/workflows.md) 涵盖转录、提案、批量任务、MCP、选区导出和打包。
