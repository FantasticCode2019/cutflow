# 离线剪辑示例

下文的 `cutflow` 代表技能定位到的 CLI 入口。使用实际素材名和未占用的输出名。

要用一句话添加、替换或移动贴纸，参见[自然语言贴纸与关键帧](workflows.md#自然语言贴纸与关键帧)。

## 参数查询和贴纸预演

```sh
cutflow schema step --json
cutflow schema step overlay --json
cutflow schema effect transition --json
cutflow schema task edit --json
cutflow schema creative tracking --json
```

按名称查询时，`result.example` 是单个步骤、单个任务或创作参数对象。特效查询也返回完整的 `kind="effect"` 步骤。按 `result.schema` 读取 `required`、`enum`、最小值和最大值。`x-unit` 表示单位，`minProjectVersion` 和字段的 `x-projectVersion` 指工程格式版本。轨道锁、素材类型、时长、切点和已审阅方案仍需在本机核对。

以贴纸为例，先用 `info --full` 确认工程中有主视频及贴纸。示例假设第 2 份素材为 GIF 或图片，原片至少 1.5 秒。把示例中的 `assetId` 改成实际素材 ID，选择 1 至 4 中没有冲突的轨道。将整个步骤放入数组，通过标准输入交给 `cutflow edit "工程.cutflow" --steps - --dry-run --json`。若 `error.step` 为 2、`error.path` 为 `steps[1].layer.track`，修正第二步的轨道后重新预演。预演成功再按用户要求另存。

## 拼接两段视频，叠加字幕和透明贴纸

将下列任务保存为 `job.json`，与两段至少 4 秒的视频和一张透明 GIF 放在同一目录。相对路径以任务文件所在目录为准。

```json
{
  "fps": 24,
  "ratio": "16:9",
  "inputs": [
    {"path":"a.mp4","in":0,"out":4},
    {"path":"b.mp4","in":0,"out":4},
    {"path":"heart.gif","library":true}
  ],
  "steps": [
    {"kind":"cut","start":0,"end":1},
    {"kind":"caption","clock":"output","start":0,"end":2,"text":"海边的傍晚"},
    {
      "kind":"overlay","clock":"output","assetId":"heart.gif","start":1,"end":5,
      "layer":{"sticker":true,"track":1,"x":82,"y":20,"scale":20,"rotation":0,"opacity":100}
    }
  ],
  "project": "demo.cutflow",
  "output": "demo.mp4",
  "export": {"height":720,"codec":"h264"}
}
```

在任务目录中先运行第一条命令。确认预演响应中 `result.duration` 为 7，`result.timeline.overlays` 有一条 1 至 5 秒的贴纸，再执行后续命令。

```sh
cutflow run job.json --dry-run --json
cutflow run job.json --json --progress
cutflow info demo.cutflow --full --json
cutflow probe demo.mp4 --json
```

- `in` 和 `out` 取各自文件内的秒数。两段拼接后共 8 秒，删去开头 1 秒后，第二段从成片第 3 秒开始。`clock` 默认按拼接原片计时，`output` 按当前步骤执行前的成片计时。
- `"library":true` 让贴纸只入库。`layer` 中的 `"sticker":true` 让 GIF 循环或让静态 PNG 保持到指定结束时间。`x` 和 `y` 是贴纸中心在画布上的百分比，从左上角起算。选用时段内空闲且未锁定的叠加轨 1 至 4。
- 更换贴纸时同时修改输入路径与 `assetId`。素材同名时用 `info` 返回的 `result.assets[].id` 或 `ref`，例如 `@3`。工程引用原素材，交接给他人时可按需打包。

## 继续修改已有工程

为上例添加透明 `logo.png` 和一个章节标题。先另存，保留原工程。下面假定刚读取的 `result.revision` 分别为 1 和 2，实际执行时使用各自响应中的版本号。

```sh
cutflow info demo.cutflow --full --json
cutflow import demo.cutflow logo.png --library --if-revision 1 -o branded.cutflow --json
cutflow info branded.cutflow --full --json
```

将下面的数组保存为 `steps.json`。`edit --steps` 只接收步骤数组。

```json
[
  {
    "kind":"overlay","clock":"output","assetId":"logo.png","start":0,"end":7,
    "layer":{"sticker":true,"track":2,"x":10,"y":10,"scale":12,"rotation":0,"opacity":85}
  },
  {"kind":"effect","clock":"output","effect":"graphic","start":3,"end":6,"text":"第二幕","params":{"style":"chapter"}}
]
```

```sh
cutflow edit branded.cutflow --steps '@steps.json' --dry-run --if-revision 2 --json
cutflow edit branded.cutflow --steps '@steps.json' --if-revision 2 --json
cutflow export branded.cutflow -o branded.mp4 --height 720 --json
```

## 选择工具或时间线效果

- 需要单独处理素材时用 `cutflow tools --json` 查工具，再用 `cutflow tools freeze --json` 核对参数。比如 `cutflow tool freeze a.mp4 --params '{"at":1,"hold":2}' -o . --json` 在第 1 秒插入 2 秒定格，输出到已有目录，不改工程。分析类工具省略 `-o`。
- 需要保留可编辑效果时用 `cutflow effects --json` 查效果，再用 `cutflow effects graphic --json` 核对可用字段和取值。按上例写入 `"kind":"effect"` 步骤。独立工具和时间线效果各有自己的 ID 与参数。

## 素材用途、字幕和混音

先用 `cutflow schema --json` 确认本机版本声明了以下操作。较早版本可能只有部分能力。对现有工程执行 `info --full --json` 可以读取素材序号、字幕操作 ID 和已分离的音频操作 ID。请用工程里的真实 ID 替换示例占位符。

- 导入视频时可指定 `--role main`、`--role broll`。图片和 GIF 还可以指定 `--role sticker`。后两种用途只加入素材区。任务 JSON 中对应 `inputs[].role`。
- 批处理默认排除贴纸。需要明确选择时用 `batch 剪辑.cutflow --only @1,@3 -o 输出目录`，先用 `info` 核对序号。
- 新建字幕可在 `caption` 步骤中传 `captionStyle`。已有字幕用 `caption-style`，范围为 `single`、`speaker` 或 `all`。设置 `captionStyle` 为 `null` 可恢复默认。
- 使用 `mixer` 调整原声 `sound`、分离音频 `recording`、音乐 `music`。总增益乘以音量曲线，范围均为 0 到 1。关键帧时间为成片秒数，按时间递增，每轨最多 64 点。传入 `keys` 会替换该轨整条曲线，传入空数组可清除它。静音优先于独听，独听状态也会影响导出。
- 用 `audio-shift` 调整已分离的音频，正数延后、负数提前，范围为正负 30 秒。超出成片边界的部分不播放。设置为 0 可恢复同步。

以下为可分别使用的 `edit --steps` 步骤。建议先加 `--dry-run --json` 校验操作和锁轨状态。

```json
[
  {"kind":"caption-style","id":"<字幕操作 ID>","scope":"single","captionStyle":{"font":"sans","color":"#fff1bf","size":58,"y":82}},
  {"kind":"mixer","bus":"music","gain":0.8,"keys":[{"time":1,"gain":1},{"time":1.3,"gain":0.25},{"time":3,"gain":0.25},{"time":3.3,"gain":1}]},
  {"kind":"audio-shift","id":"<分离音频操作 ID>","seconds":-0.15}
]
```

自定义字幕样式需要支持 v7 的客户端。逐轨混音与音频偏移需要支持 v8 的客户端。要交付给较早版本的用户，可另行导出 MP4。离线素材的目录扫描和逐项重连在桌面端完成。

## 手动竖版构图

先运行 `cutflow info demo.cutflow --full --json`，从 `result.timeline.clips` 找到要修改的主轨片段。`clip` 从 1 开始，按当前成片顺序编号。下面假设第一个片段在原文件中从第 1 秒到第 4 秒，取景框从左向右移动。

```sh
cutflow edit demo.cutflow --steps '[{"kind":"reframe","clip":1,"frame":{"x":25,"y":50,"keys":[{"time":1,"x":25,"y":50},{"time":4,"x":75,"y":50}]},"portrait":true}]' -o portrait.cutflow --json
cutflow export portrait.cutflow -o portrait.mp4 --height 720 --json
```

- `x`、`y` 表示中心相对原画面左上角的百分比，范围 0 至 100。取景框会自动限制在画面内。省略 `keys` 固定构图，设置 `"frame":null` 移除该片段的构图。
- 每个片段最多 64 个关键帧，按时间递增，帧间线性移动。`time` 取**原素材文件秒数**，在片段的 `in` 和 `out` 之间。变速后仍用原文件时间。切分、移动后应重新查询片段编号。
- `portrait:true` 同步将整个工程切至 9:16。省略时保留当前画幅，可另用 `cutflow export portrait.cutflow --template shorts -o shorts.mp4 --json` 输出竖版。其他画幅保留设置，画面不受影响。
- 画布上的局部打码和模糊区域不会自动跟随构图。导出前用合成预览逐段复核遮挡范围。
- 含构图的工程需要支持 v9 的客户端。模型辅助构图见 [智能跟随](workflows.md#竖版智能跟随)。

## 跟踪打码与贴纸跟随

用 `cutflow info demo.cutflow --full --json` 核对成片的片段编号、时间、贴纸 ID 和轨道锁定状态。先确定画幅和构图，再设置跟踪。下例在第 1 个片段上移动马赛克，要求该片段至少有 2 秒。

```sh
cutflow edit demo.cutflow --steps '[{"kind":"tracking","clip":1,"target":"mosaic","width":25,"height":30,"strength":28,"keys":[{"time":0,"x":26,"y":45},{"time":2,"x":73,"y":50}]}]' -o mask.cutflow --json
cutflow export mask.cutflow -o mask.mp4 --height 720 --json
```

- `target` 可用 `mosaic` 或 `blur`。宽高是成片画布的百分比，允许 2 至 100。强度 `strength` 分别表示像素块大小（4 至 96）或模糊强度（1 至 60）。遮挡尺寸固定，中心可移动。修改已有遮挡时附上其操作 `id`。
- `clip` 按主轨从 1 开始。省略时间时取该片段与目标效果或贴纸重叠的范围。也可成对指定 `start`、`end` **绝对成片秒数**，必须在同一个片段和目标的共同时间内。
- `keys[].time` 是从本次跟踪起点算起的**相对成片秒数**。例如选区为第 5 至第 7 秒，关键帧时间可取 0、1、2。坐标 `x` 和 `y` 为中心相对成片画布左上角的百分比。时间严格递增，遮挡最多 64 个点。
- 贴纸用 `target:"sticker"` 和已有贴纸的操作 `id`，保持 GIF 循环与原有图层属性。一个贴纸片段最多 16 个关键帧，包含变换动画。对贴纸的部分时段设置跟随会将前后段拆开保留。以下示例需替换 ID 和片段编号。

```sh
cutflow edit demo.cutflow --steps '[{"kind":"tracking","clip":1,"target":"sticker","id":"已有贴纸操作ID","keys":[{"time":0,"x":25,"y":30},{"time":1,"x":65,"y":40}]}]' -o sticker-follow.cutflow --json
```

跟踪遮挡和标注自动位置的贴纸需要支持 v10 的客户端。坐标对应编辑时的成片，修改画幅、裁切、时间线或模板后要重新核对。快速预览用于定位，最终请检查合成预览和导出文件。敏感场景按帧复核，不要把智能建议当成匿名化保证。

## 专业调色

用 `cutflow info demo.cutflow --full --json` 核对当前成片的主轨片段，序号从 1 开始。下例将同一套参数应用到第 1、3 段。若需要为各段分别推算参数，请用[匹配参考镜头](workflows.md#匹配参考镜头)。

```sh
cutflow effects grade --json
cutflow edit demo.cutflow --steps '[{"kind":"grade","clips":[1,3],"params":{"temperature":16,"tint":-4,"master25":22,"master75":80,"blueSat":12,"mix":85}}]' -o warm.cutflow --json
```

- `temperature` 和 `tint` 范围是 −100 至 100，正值分别偏暖和偏洋红。`mix` 是 0 至 100 的混合百分比。
- 主曲线和红绿蓝通道前缀是 `master`、`red`、`green`、`blue`。例如 `master25:22` 将 25% 的输入亮度映射到 22% 的输出值。每条曲线可调 25、50、75 三个点。
- 六色可用 `red`、`yellow`、`green`、`cyan`、`blue`、`magenta` 加 `Hue`、`Sat` 或 `Light`。色相为 −60 至 60 度，饱和度和明度为 −100 至 100。
- 要求至少一项参数。省略的字段恢复默认值，同范围最新的已应用调色会被替换。用 `"params":null` 移除它。其他范围的调色、基础调色及 LUT 仍保留。
- 要限定时间段可用 `{"kind":"effect","effect":"grade","start":1,"end":3,"params":{"blueHue":-12}}` 新增独立效果。含专业调色的工程需要支持格式 v11 的客户端。导出前复核不同帧及转场。
