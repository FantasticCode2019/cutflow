# Cutflow CLI

在终端和自动化程序中剪辑视频。命令行与桌面端共用工程、轨道锁、剪辑规则、字幕绘制代码和 FFmpeg 渲染器。同一份工程可由多个进程打开，保存时会检查磁盘版本。后台任务可在提交进程退出后继续运行。

[工程写入冲突](project-conflict.md) · [AI 提案与审阅](proposals.md) · [转录范围](transcription-scope.md) · [批量流程与任务](automation.md) · [MCP 服务端](mcp-server.md)

使用 Codex 时可直接[安装 Cutflow CLI Skill](../skills/README.md)。它可以从应用程序目录找到 Mac 包内的命令，无需启动桌面窗口。

## 开始使用

**Mac 应用包**已包含运行时、FFmpeg、FFprobe 和 Whisper。无需启动桌面窗口。将应用放入“应用程序”后可在当前终端运行以下命令。放在其他目录时请换成实际路径。

```sh
export PATH="/Applications/Cutflow.app/Contents/Resources:$PATH"
cutflow --version
cutflow doctor --json
cutflow --help
cutflow edit --help
```

**从仓库运行**使用 Node.js 24。在项目根目录执行以下命令。已准备工具或安装依赖时可跳过对应步骤。仅本地转录需要额外运行 `npm run setup:whisper`。

```sh
npm ci
npm run setup:ffmpeg
npm run build:cli
./dist/cli.cjs doctor --json
./dist/cli.cjs run examples/cli-quickstart.json --dry-run --json
./dist/cli.cjs run examples/cli-quickstart.json --progress --json
```

[示例任务](../examples/cli-quickstart.json)取两段各 5 秒的素材，剪去半秒，添加推镜、变速、章节标题和字幕，输出 `examples/cutflow-demo.cutflow` 与 8.5 秒的 `examples/cutflow-demo.mp4`。重复运行前请换新输出名。开发时也可用 `npm run cli -- <命令>` 直接运行源码。需要全局命令时，在构建后运行 `npm link`。Windows 包内入口为 `resources\cutflow.cmd`，本轮只验证了 Mac。

## 从素材到成片

```sh
cutflow create demo.cutflow a.mp4 b.mp4 --ratio 16:9 --fps 29.97
cutflow edit demo.cutflow --command '剪掉开头 2 秒' --dry-run
cutflow edit demo.cutflow --command '剪掉开头 2 秒' --if-revision 1
cutflow edit demo.cutflow --steps '[{"kind":"caption","clock":"output","start":0,"end":2,"text":"这是一条字幕"}]'
cutflow info demo.cutflow --full --json
cutflow export demo.cutflow -o final.mp4 --height 1080 --progress
```

- `create` 和 `import` 按参数顺序将视频和图片加入主轨，音频进入素材库。增加 `--library` 可只入库。可先运行 `cutflow probe a.mp4 b.mp4 --json` 查看时长、画面尺寸与音轨。
- `edit` 的结构化步骤默认按**拼接原片秒数**定位。设置 `"clock":"output"` 按该步之前的成片时间。中文指令使用成片时间，`--at 3.5` 指定播放头。支持剪切、批量移动、联动切点、图层、配乐、效果、删词和按句精剪。详见[所有步骤和示例](cli-editing.md)。
- `settings demo.cutflow --fps 24 --ratio 9:16` 可调整工程。用 `--locks video,caption` 设置完整锁轨列表，`--locks none` 解锁。轨道名有 video、sound、caption、effect、music、recording 和 layer-1 至 layer-4。
- 修改命令默认写回同一 .cutflow。用 `-o 新工程.cutflow` 保留原版。一次 edit 的多步修改整体生效，`undo demo.cutflow` 可整组撤销。工程最多保存最近 10 个可撤销版本，受文件大小限制。锁轨状态单独保留。
- `review demo.cutflow --json` 查看桌面端暂停的待执行操作和冲突。核对后用 `review demo.cutflow --apply --if-revision 版本号` 继续。导出只渲染已应用的操作。

## 一次执行 JSON 任务

任务文件中的路径以任务文件所在目录为基准。用 `cutflow run - --json` 读标准输入时相对调用进程的当前目录。只使用可信任务，任务可读取本地素材并在指定目录生成文件。

| 字段 | 含义 |
| --- | --- |
| source | 可选的已有 .cutflow 或兼容的 ffmpeg-skill .json，作为只读起点 |
| name、ratio、fps | 工程名称、画幅与帧率。画幅可选 original、16:9、9:16、1:1 |
| inputs | 依次追加的路径字符串或对象。对象含 path、可选的文件内 in / out 秒数或 library 布尔值 |
| subtitles | 在拼接原片上导入 UTF-8 SRT 或 VTT |
| tasks | 按顺序运行助手任务，例如 `[{"task":"transcribe","language":"zh"},{"task":"silence"}]`。支持 transcribe、silence、rough、translate、plan、edit 和 creative。转录可指定 scope，选区还需 start、end。另见[工作流](automation.md) |
| steps | 在助手任务之后执行的结构化剪辑步骤 |
| project、output | 新建工程和新 MP4 路径。project、output、renders 至少指定一个，使用 --dry-run 时可省略 |
| renders | 最多 20 份额外导出，每一项指定 file 和可选的导出参数 |
| export | 可选的 height、fps、codec、quality、bitrate、hardware、template、start、end。需要 output |

下例直接由 Python 传入参数，无需拼接 shell 字符串。也可以使用任意能创建子进程并读写管道的语言。

```python
import json
import subprocess

job = {
    "inputs": [{"path": "input.mp4", "in": 0, "out": 8}],
    "steps": [
        {"kind": "cut", "start": 0, "end": 1},
        {"kind": "speed", "start": 2, "end": 4, "value": 1.5},
    ],
    "project": "review.cutflow",
    "output": "render.mp4",
    "export": {"height": 720, "fps": 30},
}
proc = subprocess.run(["cutflow", "run", "-", "--json"],
                      input=json.dumps(job), text=True, capture_output=True)
if not proc.stdout:
    raise RuntimeError(proc.stderr)
reply = json.loads(proc.stdout)
if proc.returncode or not reply["ok"]:
    raise RuntimeError(reply["error"])
print(reply["result"]["rendered"]["file"])
```

## 字幕和智能剪辑

```sh
cutflow transcribe demo.cutflow --language zh
cutflow srt demo.cutflow -o captions.srt
cutflow import-srt demo.cutflow corrected.srt
cutflow silence demo.cutflow --dry-run
cutflow rough demo.cutflow --prompt '剪辑成 30 秒的口播视频，加中文字幕' --local -o short.cutflow
cutflow plan demo.cutflow --prompt '把前两秒的原声音量调到 40%' --allow-remote --dry-run
cutflow translate demo.cutflow --target en --layout source-first --allow-remote
cutflow srt demo.cutflow --target en -o translated.srt
```

这些命令可以单独使用。导入的字幕按拼接原片计时，导出的 SRT 按成片计时，剪过的成片字幕不能直接当成原片字幕导回。识别语言支持 auto、zh、en。重新转录或导入会重建逐字稿与关联字幕，保留手工字幕。翻译只补缺失译文，排版可选 source-first、translation-first、translation、source。[字幕说明](ai-captions.md)列出匹配规则。

`edit --command` 使用本地中文规则，`plan --prompt` 使用配置的模型。普通模型指令默认不发逐字稿，参数 `--include-text` 可附加节选。目标时长粗剪默认在已配置时使用模型选择完整语句，`--local` 要求全程本机处理。没有逐字稿时会先识别。远程转录默认只发送成片保留且未静音的主轨原声。`transcribe --scope selection --start 2 --end 5` 限定成片选区。**`--scope full` 会发送包括已剪掉内容在内的完整原声。**

## 创作提案和审核

```sh
cutflow creative demo.cutflow scenes --params '{"assetId":"@1"}' --allow-remote --json
cutflow creative demo.cutflow search --params '{"assetId":"@1","query":"打开设置"}' --allow-remote --json
cutflow creative demo.cutflow montage --params '{"assetId":"@1","seconds":15,"prompt":"保留操作过程"}' --allow-remote --json
cutflow creative demo.cutflow beats --params '{"radius":0.3}' --json
cutflow creative demo.cutflow speakers --params '{"mode":"mixed"}' --json
cutflow creative demo.cutflow animation --params '{"script":"加一条开场标题"}' --allow-remote --json
```

默认只查看结果。可应用的结果含 `result.params` 和 `result.revision`。将核对后的 **params 对象**保存为独立文件，使用同一个任务名加 `--params @approved.json --apply --if-revision 版本号` 离线应用。直接传生成要求并加 `--apply` 会重新生成并应用。检索只返回镜头。用下面的命令也可以直接指定已审核的图层。

```sh
cutflow creative demo.cutflow animation --params '{"layers":[{"start":0,"end":2,"text":"第一章","style":"chapter"}]}' --apply
```

- scenes、search 和自动 montage 使用视觉模型。每次分析最多 5 分钟，`part` 从 0 开始。每次调用重新抽取并发送最多 40 张原片缩略图，可能含已剪掉的画面。手工指定 montage 的 ranges 可离线执行，mode 可选 trim 或 append。
- beats 需要已有配乐，多段时指定 musicId。默认本地检测，smart 为 true 时由剪辑模型建议匹配。卡点会改变相邻片段的声音和画面速度。
- speakers 支持 mixed、stereo 和 cross。跨片模式默认在已配置时使用模型，local 为 true 时只做本机分析。请核对相似声音和重叠发言。
- animation 设 includeText 为 true 时会附带字幕节选。模板与限制见[智能创作](creative-studio.md)。

## 媒体工具和交付

```sh
cutflow tools --json
cutflow tools freeze
cutflow tool freeze a.mp4 --params '{"at":1,"hold":2}' -o .
cutflow tool probe a.mp4 --json
cutflow effects --json
cutflow templates --json
cutflow export demo.cutflow -o preview.mp4 --start 0 --end 3 --height 720 --fps 24
cutflow export demo.cutflow -o vertical.mp4 --template shorts --codec hevc --hardware
cutflow batch demo.cutflow -o .
cutflow package demo.cutflow -o . --scope current
cutflow recipe demo.cutflow -o editable.json
```

工具参数可用 `--params @file.json` 或 `--params -`。独立工具输出到已有目录并返回文件名。时间线效果的参数可从 effects 查到。export 则直接指定新 MP4。高度档位为 720、1080、2160，按画幅确定实际宽高。编码可选 h264、hevc，画质 high、standard、compact。帧率支持 24 至 60 的整数及 23.976、29.97、59.94。码率 `--bitrate` 单位 Mbps，可用范围 1 至 200。选区使用成片起止秒。Mac 的 `--hardware` 优先使用硬件编码。

batch 按原始视频逐份导出，只带可共享的全片处理，已完成的成员在中断后保留。package 可选 all、current、referenced、variant:方案ID。它会复制完整引用素材，包括剪掉的内容。recipe 对无法无损表示的效果会报告冲突。

## 服务配置和数据边界

CLI 默认不读取桌面端钥匙串，也不自动读取当前目录的配置。使用进程环境变量或 `--config /path/to/cli.env`。配置文件为明文，请限制读取权限，切勿提交真实密钥。同名环境变量优先，服务地址和密钥建议放在同一来源。额外的本机工具路径通过环境变量 CUTFLOW_FFMPEG、CUTFLOW_FFPROBE 和 CUTFLOW_WHISPER_BIN 设置。

| 服务 | 配置字段 | 入口 |
| --- | --- | --- |
| 剪辑模型 | CUTFLOW_LLM_URL、CUTFLOW_LLM_MODEL、CUTFLOW_LLM_KEY | 兼容 Chat Completions 及 JSON 输出。图像理解要求支持图片输入 |
| 识别 | CUTFLOW_ASR_MODE、CUTFLOW_WHISPER_MODEL 或 CUTFLOW_ASR_URL、CUTFLOW_ASR_MODEL、CUTFLOW_ASR_KEY | 内置或本地 Whisper，或远程分段识别 |
| 配音 | CUTFLOW_TTS_URL、CUTFLOW_TTS_MODEL、CUTFLOW_TTS_VOICE、CUTFLOW_TTS_KEY | `tts --text "配音内容" -o voice.mp3 --allow-remote`，--text - 可从标准输入读文本 |
| JSON | CUTFLOW_JSON_URL、CUTFLOW_JSON_KEY | `post --params @request.json --allow-remote` |
| MCP | CUTFLOW_MCP_URL、CUTFLOW_MCP_KEY | `mcp list --allow-remote` 和 `mcp call 工具名 --params @params.json --allow-remote` |

仅在明确加入 `--allow-remote` 后才访问配置的 HTTP 服务，包括本机回环地址。这个授权适用于本次命令中所有任务。使用 HTTPS 或本机回环 HTTP，密钥采用 Bearer。MCP 使用 Streamable HTTP。外部请求可能计费或改变远端数据，`--dry-run` 只阻止本地工程与成片写入，不能阻止已授权的模型处理。取消也不能撤回已发出的请求。更多细节见[数据范围与协议](ai-services.md)。

## 查询参数

参数目录随客户端一起打包。查询在本机完成，无需工程、模型配置或远程授权。先按分类查看 `result.entries`，再按名称获取 `result.schema` 和 `result.example`。

| 命令 | 示例对象的用途 |
| --- | --- |
| `cutflow schema step overlay --json` | 一条完整剪辑步骤，可放入 `steps` 数组 |
| `cutflow schema effect transition --json` | 一条含具体特效参数的剪辑步骤 |
| `cutflow schema task transcribe --json` | 一个含 `task` 的任务，可放入 `tasks` 数组 |
| `cutflow schema creative tracking --json` | 创作命令的 `--params`，应用时仍需遵循审阅规则 |

例如，将视频和 GIF 依次导入一个新工程后，可以直接从本机获取带关键帧的贴纸步骤并预演。以下命令使用 Python 3 将单条示例包装为数组。示例需要至少 1.5 秒的原片和空闲的叠加轨。

```sh
cutflow create "贴纸.cutflow" "主视频.mp4"
cutflow import "贴纸.cutflow" "爱心.gif" --library --role sticker
cutflow schema step overlay --json | \
  python3 -c 'import json,sys; print(json.dumps([json.load(sys.stdin)["result"]["example"]]))' | \
  cutflow edit "贴纸.cutflow" --steps - --dry-run --json
```

- `protocol` 为 CLI 协议版本，`appVersion` 为当前客户端版本。参数使用 JSON Schema 2020-12 的子集。`x-unit` 表示单位，例如 `s` 是秒，`frame` 是帧。
- `minProjectVersion` 是基本功能需要的最低工程格式版本，字段的 `x-projectVersion` 提示使用该能力时可能需要的更高版本。例如基础叠加为 v1，带图层为 v3，变换关键帧为 v4，循环贴纸为 v6。保存时根据实际内容和版本历史计算。工程格式与防止覆盖修改的 `revision` 各自独立。
- 字段结构通过后仍会检查实际素材、可用时长、轨道冲突、切点和审阅状态。远程任务的授权要求不变。可用 [MCP 只读工具](mcp-server.md) 查询同一份目录并预演。
- 错误包含可定位时的 `error.path` 和剪辑步骤编号 `error.step`。例如第二步轨道超出范围时返回 `{"code":"USAGE","step":2,"path":"steps[1].layer.track",…}`。数组下标从 0 开始，步骤编号从 1 开始。嵌套任务的路径形如 `tasks[0].steps[1].layer.track`。

## 给程序调用的约定

- `cutflow schema --json` 返回协议版本、命令、选项和任务示例。加 `--json` 后，成功时 stdout 为 `{"ok":true,"command":"info","result":{...}}`，失败时为 `{"ok":false,"error":{"code":"USAGE","message":"..."}}`。输出可能含原片路径、台词和提示词，请按需保存。
- `--progress` 在 stderr 写入进度行。调用程序只解析 stdout，stderr 还可能有系统诊断。Ctrl+C 取消正在运行的任务。
- 退出码 0 表示成功，1 表示处理失败，2 表示用法或输入错误，3 表示输出或版本冲突，4 表示未授权远程调用，130 和 143 表示中断。
- 读取 `info --json` 的 result.revision，再给修改命令传 `--if-revision`。CLI 和桌面端提交时共用写入锁并复查文件版本。避免其他程序在写入中途更改文件。写入期间强制断电或终止可能留下临时目录或 .cli.lock，请确认没有写入进程后再清理。
- `npm run build:cli && npm run test:cli` 可验证 Node 入口。Mac 测试设置 CUTFLOW_CLI 为应用内入口、CUTFLOW_APP 为应用主程序，再运行 `npm run test:cli` 及 `npm run test:cli-interop`。
