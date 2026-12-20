# 字幕、AI 审阅与自动化

命令中的 `cutflow` 用技能入口替换。示例文件名按实际工作目录调整，输出目录须存在。

## 字幕和粗剪

`doctor --json` 中 `asr` 为 `local` 时可离线转录。未配识别服务时仍可导入用户的字幕。

```sh
cutflow transcribe demo.cutflow --scope output --language zh -o speech.cutflow --json
cutflow srt speech.cutflow -o captions.srt --json
cutflow rough speech.cutflow --local --prompt '保留主要观点，剪成 30 秒的口播' --proposal rough.json --json
cutflow review speech.cutflow --proposal rough.json --json
```

- 远程识别默认仅发送成片中保留的主轨原声。`--scope selection --start 2 --end 5` 按成片秒数选取，替换与范围相交的整句。`--scope full` 会包含剪掉或静音的原声，仅在用户需要并授权该范围时使用。
- 也可用 `cutflow import-srt demo.cutflow corrected.srt -o corrected.cutflow --json`。导入的 SRT / VTT 以拼接原片计时，导出的 SRT 以成片计时。重新识别或导入会重建关联字幕。
- `rough` 和 `plan` 不加 `--proposal` 默认直接编辑。生成提案不能同时传 `-o` 或 `--dry-run`。按 `result.steps` 中从 1 开始的编号，核对选中步骤的 `before` 和 `after`，按用户授权采纳。以下假设选中第 1 步。变量取自先前已核对的审阅结果，避免执行时重新生成提案。

```sh
cutflow review speech.cutflow --proposal rough.json --select 1 --json
cutflow review speech.cutflow --proposal rough.json --select 1 --apply \
  --if-revision "$BASE_REVISION" --digest "$APPROVED_DIGEST" -o short.cutflow --json
```

## 自然语言贴纸与关键帧

先检查成片时长和已有叠加轨。以下示例需要至少 5 秒。使用 `plan --local` 离线处理一张贴纸，用 `--proposal` 生成可在原工程中打开的提案。省略 `--proposal` 会直接编辑工程。也可在桌面端打开原工程，选择「审阅剪辑提案」。

```sh
cutflow plan demo.cutflow --local --prompt '第 2 到 5 秒右上角放一个跳动的爱心' --proposal heart.json --json
cutflow review demo.cutflow --proposal heart.json --json
cutflow review demo.cutflow --proposal heart.json --digest "$APPROVED_DIGEST" --apply -o heart.cutflow --json
cutflow edit heart.cutflow --command '把刚才的爱心换成星星，移到左下角' --dry-run --json
cutflow info heart.cutflow --full --json
cutflow plan heart.cutflow --local --sticker "$STICKER_ID" --prompt '让它从左下角移到右上角' --proposal move.json --json
```

- 用审阅结果的 `result.digest` 替换 `$APPROVED_DIGEST`，用 `result.timeline.overlays` 中目标贴纸的操作 `id` 替换 `$STICKER_ID`。预演不会保存修改。图层标记 `layer.sticker` 应为真。多张同名贴纸请指定操作 ID。
- 支持内置贴纸及已导入贴纸库的图片。自定义素材用引号注明完整文件名，例如「第 1 到 4 秒添加贴纸“树叶.png”，居中淡入」。动图自动循环。位置可用「左下角」或「X18% Y82%」，可同时说明缩放、不透明度、旋转和轨道。离线移动指令生成起止两个关键帧。
- 经授权后可将 `--local` 换为 `--allow-remote`，用配置的模型一次规划多张贴纸及多点动画。只描述贴纸编辑，每张最多 16 个关键帧。素材用代号传给模型，指令原文也会发送。核对每项的时间和位置，再用 `review --select 1,3` 等方式采纳选定项。规划阶段不可指定新的本地文件路径。
- CLI 的内置贴纸引用安装目录。移动应用或交接工程前，用 `cutflow package heart.cutflow --scope current -o 交付目录 --json` 连同当前素材打包。MCP 服务只允许授权工作目录内的素材。

## 服务接入

CLI 读取环境变量或显式 `--config /路径/cli.env`，不会自动读取桌面钥匙串。仅在对应服务已获授权时使用下列请求。模型与密钥从同一配置来源读取，不要打印配置文件。

```sh
cutflow plan demo.cutflow --prompt '将前两秒原声音量降到一半' --proposal plan.json --allow-remote --json
cutflow translate speech.cutflow --target en --layout source-first --allow-remote -o bilingual.cutflow --json
cutflow tts --text '海边的傍晚' --allow-remote -o narration.mp3 --json
```

`plan` 会提交指令和时间线摘要，`--include-text` 额外带逐字稿节选。翻译会提交字幕，配音提交文案。`creative` 的画面分析可发送含已剪部分的原片缩略图。按具体要求用 `creative --help` 查看任务。需要复用审阅过的创作结果时，用原任务的 `result.params` 对象作为 `--params @approved.json` 输入，配合 `--apply --if-revision`。

`mcp list` 和 `mcp call` 访问已配置的外部 MCP，需要 `--allow-remote`。调用前核对工具作用与参数。反向提供本地服务用 `cutflow mcp serve --root "/工程专用目录"`，默认只读，标准输入输出保留给 MCP 协议。仅按需授予 `--allow-write`、`--allow-export` 或远程访问权。仅使用 CLI 剪辑时无需启动服务。

## 长片拆短片

先识别或导入逐字稿。获得用户授权后，用 `creative shorts` 把成片中保留的完整语句、时间和剪辑要求发给配置的模型。原片、缩略图和文件路径留在本机。默认推荐 3 条，每条最多 30 秒。可设 1 至 10 条，每条上限 5 至 180 秒。

```sh
cutflow creative speech.cutflow shorts --params '{"count":3,"seconds":30,"prompt":"分主题讲解实操"}' --allow-remote --json
```

按 `result.shorts` 顺序核对标题、理由和台词。`start`、`end` 是拼接原片秒数，`outputStart`、`outputEnd` 是成片秒数，后者可用于 `export --start … --end …` 试听。将返回的 `result.params` 对象完整保存为 `approved.json`，用 `result.revision` 替换 `$BASE_REVISION`。以下假设选中第 1、3 条。

```sh
cutflow creative speech.cutflow shorts --params @approved.json --select 1,3 --if-revision "$BASE_REVISION" --apply -o shorts.cutflow --json
```

这一步离线复核，向新工程追加独立方案，保留原来的长片时间线。省略 `--select` 会保留所有候选。用桌面端「方案」对比或采用后再导出。工程或逐字稿已变更时请重新审阅。

## 竖版智能跟随

先用 `info --full --json` 核对 `result.timeline.clips` 中从 1 开始的主轨片段编号。只在用户同意向已配置的视觉模型发送主体描述和抽样画面后使用。每次最多发送 8 张选中片段的原画缩略图，长边不超过 384 像素，**不含后加的遮挡或打码**。不发送音频、路径或时间。涉及敏感画面时用 [手动构图](editing.md#手动竖版构图)。

```sh
cutflow creative demo.cutflow reframe --params '{"clip":1,"subject":"靠左的演讲者","portrait":true}' --allow-remote --json
```

核对 `result.params.frame.keys` 的原文件秒数和取景中心，`auto:true` 标记模型建议。手动关键帧优先。将完整的 `result.params` 对象保存为 `framing.json`，用 `result.revision` 替换下方的版本变量。第二步离线应用刚审阅的建议，工程或素材变化时须重新核对。工作流中的 `creative` 构图任务只接受已审阅的参数。

```sh
cutflow creative demo.cutflow reframe --params @framing.json --apply --if-revision "$BASE_REVISION" -o follow.cutflow --json
cutflow export follow.cutflow -o follow.mp4 --height 720 --json
```

主体移动较快时请检查中间帧，按需在客户端补关键帧或把长镜头切成短片段再分别构图。

## 跟踪主体并审阅轨迹

使用前先核实 `info --full` 中的主轨片段、时间和目标。只在用户授权后向配置的视觉模型发送主体描述和至多 8 张低清原画缩略图。缩略图尚未应用遮挡、模糊或贴纸，可能包含敏感的人脸或文字。需要全程离线时使用 [手动跟踪](editing.md#跟踪打码与贴纸跟随)。

```sh
cutflow creative demo.cutflow tracking --params '{"clip":1,"target":"mosaic","subject":"画面左侧演讲者的脸","width":25,"height":30,"strength":32}' --allow-remote --json
```

检查 `result.params.keys`。自动点带有 `auto:true`，现有手动点优先。主体丢失、移出画面或模型返回不完整时会拒绝整组建议，可缩短范围或改为手动。若返回 `error.code` 为 `TRACKING_GAP`，请逐段检查 `error.reviewRanges`。`start` 和 `end` 标出相邻可见采样点之间的复查范围，`at` 指向第一个丢失点，三者均为绝对成片秒数。首尾没有可见点时使用选区边界。此时没有可应用的建议。

将审阅后的完整 `result.params` 保存为 `track.json`，以下版本变量取 `result.revision`。

```sh
cutflow creative demo.cutflow tracking --params @track.json --if-revision "$BASE_REVISION" --apply -o tracked.cutflow --json
cutflow export tracked.cutflow -o tracked.mp4 --height 720 --json
```

应用和自动化工作流均使用已审阅参数，无需再次联网。贴纸跟随时把参数换成 `{"clip":1,"target":"sticker","id":"已有贴纸操作ID","subject":"球员的头部"}`。跟踪仅通过采样点插值，快速移动、交叉、遮挡和转场处尤其需要检查成片。每次调整画幅或构图后重新复核。

## 批量和交付

同一套剪辑逐个处理目录中的视频可使用 `workflow.json`。预先建立独立的 `inputs`、`outputs` 目录。

```json
{
  "folder": "inputs",
  "template": {
    "inputs": ["{file}"],
    "steps": [{"kind":"caption","start":0,"end":2,"text":"{index} · {name}"}],
    "project": "outputs/{index}-{name}.cutflow",
    "renders": [
      {"file":"outputs/{index}-{name}-wide.mp4","height":1080},
      {"file":"outputs/{index}-{name}-short.mp4","height":720,"template":"shorts"}
    ]
  }
}
```

```sh
cutflow workflow run workflow.json --dry-run --verify-edits --json
cutflow workflow run workflow.json --background --json
cutflow jobs wait "$JOB_ID" --progress --json
```

上例要用至少 2 秒的视频。用户也可以通过「导出队列 → 批量工作流」保存 JSON，或选一条在独立子目录实际试跑。先检查输入输出目录及清单内容。对只含本地剪辑的工作流，加 `--verify-edits` 逐条检查原片和剪辑结果，核对 `result.checked` 的 `input`、`duration`、`files`。它仅允许 `steps` 和 `task: edit`，不会写入成片。含助手、创作或服务步骤的工作流只用 `--dry-run` 做清单与路径预检，另行核实授权。

后台提交后用返回的 `result.id` 替换 `$JOB_ID`。等待结束后检查每项结果，失败时先 `jobs status`，核对已生成文件与可能的远程费用，再决定是否 `jobs retry`。中断等待不会取消任务。单份工程的 `batch` 按原始素材逐份导出可共享的处理，完整时间线使用 `export`。

导出成片第 2 到 5 秒用 `cutflow export demo.cutflow --start 2 --end 5 --height 720 -o preview.mp4 --json`。查看画幅模板用 `cutflow templates --json`。工程迁移用 `cutflow package demo.cutflow -o . --scope current --json`。该目录包含被引用的完整原片及已剪掉的内容，分享前核对数据范围。

## 剪映与其他软件交接

先用 `cutflow schema --json` 查看 `result.handoffTargets`。交接使用全片和工程帧率。目标为已有目录，成功时在其中新建一个文件夹。先用同样的目标和画面尺寸预演，检查 `blockers`、`warnings`、`originals` 和 `estimatedBytes`。

```sh
cutflow handoff demo.cutflow --target jianying --height 1080 --dry-run --json
cutflow handoff demo.cutflow --target jianying --height 1080 -o . --progress --json
```

- `jianying` 和 `capcut` 是实验性桌面草稿。保留交接包完整目录，勿更改用户草稿库或覆盖已有工程。不兼容时按编号导入 shots 或单独用 picture.mp4，再从零点加入 audio/mix.wav 和可用的 captions.srt。已含字幕的草稿不必再导入 SRT。
- `finalcut` 导出 FCPXML，`premiere` 导出 FCP 7 XML，`resolve` 同时提供 OTIO 和 XML，二选一。`otio` 供 Kdenlive 等使用。`edl` 提供 CMX 3600 主视频轨，需手工匹配音轨和字幕。
- 上述项目会复制完整主轨原片，包括被剪掉或静音的内容。若只交付剪好的镜头用 `clips`。发送前复查分轨，分轨没有烘焙全局混音处理。
- `prores` 与 `prores-hq` 是带字幕和混音的 MOV 母版。`stems` 为 48 kHz、24 位 WAV 混音与可用分轨。分轨从零点对齐，和混音不要重复叠放。

完成后给出 `result.directory`、`result.entry`、文件清单和转换限制。导出成功仅代表本机文件已生成，只有在目标软件实际打开后才能报告导入通过。

## 长片分段续算

```sh
cutflow export demo.cutflow -o movie.mp4 --segment-seconds 60 --progress --json
```

仅单片 `export` 支持，分段长度为 10 至 600 的整数秒。中断后保持素材、编码设置和缓存目录一致，重新运行并使用未占用的目标路径。默认缓存与 Mac 客户端共用，CLI 可通过 `CUTFLOW_SEGMENT_DIR` 指定独立目录。缓存含画面和声音，所有导出任务结束后可在「设置中心 → 缓存管理 → 导出分段」清理默认缓存。

报告 `result.segments.stage`。若为 `complete`，核对 `completed` 和 `total`，列出实际复用的视频段数 `reused` 及是否复用混音 `audioReused`。若为 `continuous`，说明 `reason`，例如没有安全切点或防抖需要连续处理。

## 交付质检

先在 `schema --json` 中核实当前 CLI 支持 `preflight` 和 `inspect`。预检时使用准备导出的模板、尺寸、帧率与选区。下面的命令假设工程至少长 5 秒。

```sh
cutflow preflight demo.cutflow --template shorts --height 720 --start 2 --end 5 --json
cutflow export demo.cutflow --template shorts --height 720 --start 2 --end 5 --inspect -o preview.mp4 --json
cutflow inspect preview.mp4 other.mp4 --progress --json
```

1. 读取 `result.canExport` 和 `issues`。有阻断项时先处理缺失素材或选区问题。复核字幕安全区与遮挡提示，时间码为整条成片时间线上的秒数。
2. 需要成片质检时给 `export` 或 `batch` 加 `--inspect`，读取 `result.inspection`。已有视频用只读命令 `inspect`，直接读取 `result`。单列 `reviewFiles`，从 `reports` 报告黑场、长静音、冻结和采样峰值的时段。文件内时间从 0 开始，选区导出后要用对应成片时间定位。检查有无音轨、报告截断和扫描错误。
3. 仅在用户明确指定某段黑场或静音是刻意安排时，将检测到的 `kind`、`start`、`end` 原样放入数组，多文件还需 `file`。用 `cutflow inspect preview.mp4 --intentional @confirmed.json --json` 重新扫描。仅本次报告会标为 `intentional`，保留其他问题供用户复核。

## 匹配参考镜头

先用 `info --full` 确认主轨顺序及效果轨状态。下面将第 1 段作为参考，为第 2 和第 3 段分别估计白平衡、明暗和饱和度，全程在本机取样。所选镜头不应包含参考镜头。

```sh
cutflow creative demo.cutflow grade --params '{"reference":1,"clips":[2,3]}' --json
```

默认取每段的中间帧。可在参数中加入 `"referenceTime":1.5` 指定参考帧的成片秒数，时间须在参考段内。若有曝光异常或黑场，换一个参考帧，或使用[手动调色](editing.md#专业调色)。

核对返回的 `result.targets` 及 `result.params.clips`。把完整的 `result.params` 对象单独保存为 `grade.json`，按返回的片段序号顺序调整 `grades` 数组中对应的数值。保留其余字段及顺序。每个对象包含一套完整参数，删去某字段会将它还原为默认值。

```sh
cutflow creative demo.cutflow grade --params @grade.json --apply -o matched.cutflow --json
```

应用时复用审阅过的参数，工程或参考帧有变化应重新匹配。自动化任务可把已审阅对象放入 `task` 为 `creative`、`kind` 为 `grade` 的 `params`。单帧色彩统计无法覆盖整个镜头的光线变化，请复核人脸、暗部和场景切换。

## 跨素材搜索与选片

用 `creative find` 在本机按原片时间检索多个视频，包括尚未加入时间线的素材。可直接搜索已有逐字稿、已应用的字幕和本机缓存的镜头描述、原片台词。返回结果可能包含剪掉、静音或未使用的内容。字幕可以是手写文案，选片前听一下实际原声。

```sh
cutflow creative demo.cutflow find --params '{}' --json
cutflow creative demo.cutflow find --params '{"query":"讲到登录时展示设置界面"}' --json
cutflow creative demo.cutflow find --params '{"query":"00:12 登录","assetIds":["@1","@2"],"kind":"speech","limit":20,"offset":0}' --json
```

- 先查 `result.coverage`，核对素材编号、错误信息、镜头范围 `shotRanges` 和台词范围 `speechRanges`。没有结果可能是索引尚未覆盖。工程台词仅计入文字对应区间。
- `kind` 可用 `all`、`shot`、`speech`。支持中英文关键词、说话人和原片时间码。组合条件只返回同一素材中台词与画面的交集，可能短于整句。按 `total` 翻页，`offset` 从 0 起，`limit` 默认 50，最多 200。
- `result.hits` 给出素材来源和原片秒数。只需要检索时到此为止。需要剪入成片时，保存本页完整的 `result.params` 对象为 `chosen.json`。按 `hits` 的顺序找到对应的 `picks`，仅保留所需项并按剪辑顺序排列，保留每项原有字段和顶层 `source`。每段长度至少一帧。
- 默认追加到主轨。在 `chosen.json` 顶层加入 `"at":5` 可改为插入成片第 5 秒。只插入原片音画。若提示冲突，重新检索并核对选片，不要直接覆盖工程。

```sh
cutflow creative demo.cutflow find --params @chosen.json --apply -o selected.cutflow --json
cutflow info selected.cutflow --full --json
```

### 补充原片索引

仅在用户需要时对指定原片区间执行。每段 300 秒，`part` 从 0 开始。`index` 写本机分析缓存，不修改工程，无需 `--apply`。本机配置了 Whisper 时可离线识别。

```sh
cutflow creative demo.cutflow index --params '{"assetId":"@1","part":0,"kind":"speech"}' --json
```

远程语音识别会发送选中区间的原片音频。视觉模型会收到原片缩略图和时间码，可能包含删掉的画面或未经遮挡的内容。仅在用户授权对应服务和范围后加 `--allow-remote`。要索引镜头描述，执行下例。

```sh
cutflow creative demo.cutflow index --params '{"assetId":"@2","part":0,"kind":"shot"}' --allow-remote --json
```

默认与本机 Cutflow 桌面端共用分析缓存。索引最多保留 7 天，可在设置中清理。用环境变量 `CUTFLOW_ANALYSIS_DIR` 指定独立缓存目录时，建立和查询索引应保持同一设置。跨设备或更换素材后应重新检查覆盖范围。
