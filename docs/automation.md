# 用 Cutflow 做批量剪辑与后台任务

[命令行基础](cli.md) · [AI 提案](proposals.md) · [转录范围](transcription-scope.md) · [保存冲突](project-conflict.md) · [MCP 服务端](mcp-server.md)

## 在桌面编辑文件夹工作流

1. 打开「导出队列 → 批量工作流」。选择素材文件夹和另一个输出文件夹。只读取本层，文件名排序后每条视频对应一个任务。这个面板独立于当前时间线。
2. 点击「添加步骤」，可选字幕、删除片段、分割、变速、原声音量、过黑转场、渐进推镜、画面缩放。用上下箭头更改顺序。「原片」以输入文件起点计时，「成片」以此前步骤处理后的时间线计时。时间单位为秒。没有步骤时直接转码。
3. 在「输出版本」设置 1 到 20 个 MP4。默认生成 YouTube 横版和 Shorts 竖版，另可保留一份可编辑工程。竖版模板居中裁切，试跑时注意检查主体位置。文件名和字幕可使用 `{index}`、`{name}`。不同版本使用不同文件名。
4. 点「预检工作流」。这一步会读取全部原片的媒体信息，逐项检查剪辑、时间范围和目标冲突，显示成片时长与输出名。不会渲染或写入工程。若任意一条视频过短，请调整步骤或更换目录。
5. 从右侧选中一条素材，点「试跑一条」。它按原序号渲染所有版本，写到输出目录下独立的 `Cutflow-试跑-…` 子目录。点结果文件夹检查成片。试跑后仍能完整批量导出。
6. 核对数量，点「批量提交」。搜索框只用于选择试跑素材，正式提交包括清单里的全部视频。提交前会复查目录和素材是否变化。修改工作流后需重新预检。到「命令行任务」查看进度，取消或重试。

「保存工作流」保存普通 CLI JSON，包含绝对目录、步骤和输出配置。文件可能含私人路径或字幕，分享前请检查。换电脑时可在「打开工作流」中选择「重新选择目录」。切换面板保留当前草稿，重启前请手动保存。

桌面可打开 `folder` 加 `template` 的单原片模板，输入为 `["{file}"]`，可编辑 `steps` 或仅包含上述操作的 `edit` 任务。工程与全部 MP4 需位于同一输出目录。包含 `jobs`、配音、模型调用或其他不能完整编辑的设置时，应用会提示用 CLI 处理。也可下载[可编辑的工作流示例](../examples/folder-workflow.json)，在旁边准备好 `inputs`、`outputs` 目录，并将两条至少 2 秒的视频放入 `inputs`。

### 在终端复用桌面配置

```sh
cutflow workflow run folder-workflow.json --dry-run --verify-edits --json --progress
cutflow workflow run folder-workflow.json --background --json
```

第一条命令逐项验证本地剪辑。返回的 `result.checked` 包含原片绝对路径 `input`、成片秒数 `duration` 和输出路径 `files`。它也支持显式 `jobs`，只允许本地 `steps` 和 `edit` 任务，不接受 `--allow-remote` 或 `--background`。预检无法发现所有解码和编码问题。第二条命令会再次扫描目录并实际提交，执行前核对输入输出。已用桌面生成正式成片时，请更改目录或文件名后再运行。

## 试跑两段视频

在仓库根目录使用已构建的 CLI 和 FFmpeg。已将包内启动器加入 PATH 时，可把下面的 `./dist/cli.cjs` 换成 `cutflow`。示例完全离线。运行前请保证输出名可用。

```sh
./dist/cli.cjs workflow run examples/automation.json --dry-run --json
./dist/cli.cjs workflow run examples/automation.json --background --json
./dist/cli.cjs jobs list --json
```

[示例流程](../examples/automation.json)把海边镜头剪成带标题和推镜的横版与竖版，再给雨夜镜头加字幕。工作目录中的 examples 会新增两个 .cutflow 和三个 MP4。用 `jobs wait` 取得实际输出清单。再次执行时请修改文件名，程序会拒绝覆盖。

**确认数据范围。** 任务可以读取本机文件，使用前请核对来源。工作流的 `--dry-run` 只检查清单、输入路径、导出参数和输出冲突，不访问远程服务，也不完整解码或验证时间线效果。单个 `run --dry-run` 会尝试实际剪辑，带上 `--allow-remote` 时可能发送数据和计费。

## 从另一个进程管理任务

```sh
cutflow jobs submit job.json --json
cutflow jobs submit pipeline.json --workflow --json
cutflow jobs status <任务编号> --json
cutflow jobs wait <任务编号> --progress --json
cutflow jobs cancel <任务编号>
cutflow jobs retry <任务编号>
cutflow jobs remove <任务编号>
```

将尖括号内的占位符连同括号换成返回的 `result.id`。提交可用 `-` 从标准输入读一份 JSON。普通提交接受单个 [run 任务](cli.md)，`--workflow` 接受本页的多任务文件，等同于 `workflow run 文件 --background`。去掉 `--background` 可前台执行工作流。只有后台提交保留恢复记录。

- `status` 返回当前状态、任务名、执行次数、阶段、已完成项数和总数，编码时另有 0 至 1 的进度。`wait` 完成后返回每个成员的文件、时长和工程版本，失败或取消时非零退出。中断等待不会终止任务。
- 在桌面「导出队列 → 命令行任务」可以查看进度、取消、重试本地任务或移除已结束的记录。关闭窗口不会停止独立命令行进程。状态包括 starting、running、cancelling、done、interrupted、failed 和 cancelled。
- 同一次提交中的各个成员按顺序处理。成员处理失败时，工作流会尽量继续其他成员。整批预检失败、取消或权限被拒绝会停止执行。不同提交可以并行，请按机器容量控制并发。
- 重试前会复查已发布的文件和恢复快照。已完成的成员跳过，未完成的成员从上一个成功的 tasks 步骤继续。末尾 steps 会重新执行，未完成成员的 MP4 会重新编码。准备素材之后修改了源工程、字幕或快照引用的素材可能阻止恢复。已出片但来不及写入完成记录时，请核对目标并另建任务，避免覆盖。
- 付费服务只有在提交时带 `--allow-remote` 才可用。此授权覆盖本次执行的所有成员。重试需再次显式授权，并重新提供环境变量或 `--config`。服务收到请求后进程中断，服务端可能已计费，请先核对。桌面端不会用自己的凭据重试这类任务。
- 默认在用户主目录的 `.cutflow/jobs` 保存任务清单、路径、进度、错误和中间工程，可能含台词或提示词。凭据从进程环境或用户指定的独立配置读取。任务文件中不要写密钥。移除记录会清理恢复文件，保留已输出的工程、视频和 MP3。可用环境变量 `CUTFLOW_JOBS_DIR` 指定独立任务目录，桌面端与终端应指向同一绝对路径。

### 异常中断后的处理

- 后台配音发布后会先记录文件版本，再读取音频加入工程。即使恰好在导入时取消，重试也会复用匹配的 MP3。配音文件被改动或删除时会停止，避免误用同名文件或自动重复付费。若断电发生在发布和写记录之间，请先检查已经生成的文件、核对服务账单，再用现有配音作输入重新提交。
- 重试或移除时会短暂创建 `action-次数` 锁。若持续提示冲突，请核对 `jobs status` 和报错中的文件，锁中记录发起操作的进程号、操作和时间。只有确认对应命令及后台任务均已停止后，才将该残留锁移出任务目录，再尝试原操作。保留其他任务文件。

## 将同一套剪辑应用到一个文件夹

把以下内容保存为 workflow.json，和已存在的 inputs、outputs 两个文件夹放在一起。用 `cutflow workflow run workflow.json --dry-run --json` 核对清单后，再提交到后台。

```json
{
  "folder": "inputs",
  "template": {
    "name": "{name}",
    "inputs": ["{file}"],
    "tasks": [
      {"task":"transcribe","scope":"output","language":"zh"},
      {"task":"edit","steps":[{"kind":"volume","start":0,"end":1,"value":0.8}]}
    ],
    "project": "outputs/{index}-{name}.cutflow",
    "renders": [
      {"file":"outputs/{index}-wide.mp4","height":1080},
      {"file":"outputs/{index}-short.mp4","height":720,"template":"shorts"}
    ]
  }
}
```

可用 `jobs` 数组显式逐个列出任务，或用 `folder` 配合 `template`。按文件名排序读取一层目录，支持 MP4、MOV、M4V、WebM、MKV、AVI、MTS、M2TS，最多 500 个任务。`{file}`、`{name}`、`{index}` 分别替换为绝对路径、不含扩展名的文件名和从 001 开始的序号。其他相对路径基于清单目录，用标准输入时基于当前工作目录。请把输出放在输入目录以外，避免下次把成片当作原片。

## 编排步骤

任务先读取工程和素材、导入字幕，再依次执行最多 50 个 tasks，最后执行 steps，保存项目并编码。可用 `output` 和 `export` 指定单份成片，另可用 `renders` 指定最多 20 份 MP4。每项包含 file 和可选的导出参数，均从同一份编辑结果渲染。

- 现有助手步骤为 transcribe、silence、rough、plan、translate。直接加入 plan 或 rough 表示允许自动应用。需要人工审核时先单独[生成提案](proposals.md)，审阅另存后把批准的工程用于 source。
- edit 的 steps 见[剪辑操作](cli-editing.md)。creative 接受已审阅的 animation、montage、speakers 或 beats 的 params，分别需要 layers、ranges、assignments 或 matches。使用对应命令的 `result.params`，无需再次请求模型。素材引用可用 `@1` 这类编号。
- 工作流额外支持 `{"task":"tts","text":"产品介绍","voice":"serena","file":"intro.mp3"}`。成功后立即保存 MP3 并加入素材库，可在下一步用 music 指令引用。后续步骤失败也保留已生成的配音，避免丢失付费结果。配音不会自动替换原声。

## Python 调用

```python
import json
import subprocess

def command(*args):
    result = subprocess.run(["cutflow", *args, "--json"], capture_output=True, text=True)
    if not result.stdout:
        raise RuntimeError(result.stderr)
    data = json.loads(result.stdout)
    if not data["ok"]:
        raise RuntimeError(data["error"])
    return data["result"]

job = command("jobs", "submit", "workflow.json", "--workflow")
print(command("jobs", "wait", job["id"])["items"])
```
