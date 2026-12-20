# 用 Cutflow CLI 剪辑工程

`cutflow edit` 按顺序修改工程里的剪辑记录，原始音视频文件保持不变。可在客户端打开修改后的 `.cutflow` 继续调整，也可直接用 `cutflow export` 导出。安装、转录、模型与外部工具的用法见 [CLI 使用说明](cli.md)。

## 先预演，再另存

以下示例使用 macOS 的 zsh 和仓库的两份 7.5 秒样片。在仓库根目录执行，确保目标文件名尚未使用。

```sh
cutflow create demo.cutflow samples/veo_sea.mp4 samples/veo_rain.mp4 --fps 24
cutflow info demo.cutflow --full --json
```

将以下数组存为 UTF-8 文件 `steps.json`。先去掉开头两秒，再加速拼接原片的第 2 至 6 秒。最后一步将标题放到修改后成片的前两秒。

```json
[
  {"kind":"cut","start":0,"end":2,"id":"intro"},
  {"kind":"speed","start":2,"end":6,"value":2},
  {"kind":"caption","clock":"output","start":0,"end":2,"text":"雨来之前","emphasis":true,"id":"title"}
]
```

```sh
cutflow edit demo.cutflow --steps @steps.json --dry-run --json
cutflow edit demo.cutflow --steps @steps.json --if-revision 1 -o draft.cutflow --json
cutflow info draft.cutflow --full --json
cutflow export draft.cutflow -o draft.mp4 --height 720
```

在预演结果中，`result.sourceDuration` 应为 15，`result.duration` 应为 11，`result.timeline.captions[0]` 的起止时间应为 0 和 2。新建工程的版本号为 1。处理已有工程时，使用 `info` 返回的 `result.revision` 作为 `--if-revision` 的值。

**省略 `-o` 会写回原工程。** `--dry-run` 只在内存里执行，不保存工程。`-o` 可指定另一份新工程，已有同名文件会被拒绝。读取 ffmpeg-skill 的 `.json` 工程时，请用 `-o` 指定 `.cutflow` 路径。

### 其他输入方式

下列命令可分别对同一份工程试用。

```sh
cutflow edit demo.cutflow --steps '[{"kind":"cut","start":0,"end":1.5}]' --dry-run
printf '%s\n' '[{"kind":"split","start":3}]' | cutflow edit demo.cutflow --steps - --dry-run
cutflow edit demo.cutflow --command '在这里分割' --at 2.5 --dry-run
```

- `--steps` 接受非空 JSON 数组、`@文件路径` 或 `-`。使用 `-` 时从标准输入读取一个完整数组。批处理任务 `cutflow run` 的 `steps` 字段使用同一种数组格式，排在导入和助手任务之后执行。
- `--command` 与 `--steps` 二选一。`--at` 仅配合 `--command` 使用。脚本内也能写 `{"kind":"command","text":"在这里分割","at":2.5}`。中文指令按本地规则解析，最多 2000 个字符，播放头 `at` 按当前成片秒数计算，默认 0。同一句中的显式时间码共用该句开始时的成片时间线。需要依次基于上一步结果定位时，拆成多条步骤。
- 读取 `--json` 输出前先检查进程退出码和 `ok`。`edit` 的步骤格式或约束错误返回退出码 2，`error.message` 标出出错的步骤。版本不符或写入冲突返回 3，应重新读取工程并核对修改。

## 时间与编号

| 输入 | 如何定位 |
| --- | --- |
| `clock:"source"` 或省略 `clock` | 从当前主轨拼接原片起点算秒。素材若指定入点和出点，只计入选取部分。同一素材的多次出现分别计时。删除、变速不会改变这一时钟。插入、重排及调整素材范围会改变它。 |
| `clock:"output"` | 从当前成片起点算秒，包含先前步骤的删除、变速和交叠转场。客户端会将时间映射回原片。切点处，范围起点取后段，终点取前段。无法准确映射或会破坏交叠转场的删除会报错。 |
| `assetId` | 先匹配 `result.assets[].id`，也可用 `@1`、`@2` 等素材库顺序编号或唯一的完整文件名。序号包括音频和仅存于素材库的文件。同名素材请用 ID 或序号。 |
| `id`、`ids` | 取 `result.steps[].id` 中的剪辑指令编号。新增普通指令可自定唯一的非空字符串，省略时自动生成。 |
| `clip`、`clips`、`before` | 取当前 `result.timeline.clips` 的位置，**从 1 开始**。变速和音量等操作也可能切分片段。`before` 指执行这一步之前的插入位置，1 为片头，片段数加 1 为片尾。 |
| `cueId`、`cueIds` | 使用 `result.transcript[].id`。逐字稿语句、手工字幕、剪辑指令使用各自的编号。 |

以上字段来自 `cutflow info 工程.cutflow --full --json`。数组下标仍从 0 开始。例如第一段取 `result.timeline.clips[0]`，传入剪辑步骤时写 `"clip":1`。重排后请重新核对编号、时间与字幕，尤其是跨越移动边界的语句。

## 按时间新增剪辑

本节表中每条指令均需 `kind`、`start`、`end`，可加 `id`、`clock`。`split` 可省略 `end`。时间单位是秒，可写小数。除分割点外，终点必须晚于起点。数值字段使用 JSON 数字。下表列出其余可用字段。

| `kind` | 附加字段 | 应用规则 |
| --- | --- | --- |
| `cut` | 无 | 删除区间，重叠的删除取并集。停用其中一条时，其他删除仍然有效。 |
| `split` | 无 | 在视频内部的 `start` 处分割。填写 `end` 时必须与 `start` 相同。 |
| `speed` | `value` | 0.25 至 4 倍，2 表示以两倍速度播放。 |
| `volume` | `value` | 原声音量 0 至 1，0 表示静音。 |
| `zoom` | `value` | 固定放大 1 至 3 倍。 |
| `motion` | `value` | 从原始大小逐渐推近至 1 至 1.5 倍。 |
| `fade` | 无 | 区间前半淡出至黑，后半淡入。 |
| `caption` | `text`、可选 `emphasis` | 添加手工字幕。布尔值 `true` 启用重点字幕动画。 |
| `music` | `assetId`、可选 `value`、`mediaOffset` | 选择音频。音量 0 至 1，默认 0.25。短曲可循环。 |
| `overlay` | `assetId`、可选 `mediaOffset`、`layer` | 叠加视频或图片，保留主轨声音。省略 `layer` 时以全幅补充画面播放。普通叠加在素材用尽时结束，贴纸可持续至指定终点。 |
| `effect` | `effect`、可选 `params`，按效果提供 `assetId` 或 `text` | 取内置效果 ID。省略的常规参数用默认值。 |

同一位置的倍速、音量、固定放大和推镜分别取最后一条生效的设置。`mediaOffset` 是音频或叠加素材自身的起播秒数，默认 0。普通叠加和音乐的入点必须小于素材时长。

### 配乐、叠加轨与关键帧

假定工程主轨至少有 6 秒，素材库中已有 `music.wav` 和不少于 5 秒的 `demo.mp4`。可用 `cutflow import demo.cutflow music.wav demo.mp4 --library` 先加入素材库。

```json
[
  {"kind":"music","assetId":"music.wav","start":0,"end":6,"value":0.2},
  {
    "kind":"overlay","assetId":"demo.mp4","start":1,"end":5,"mediaOffset":1,
    "layer":{
      "track":1,"x":75,"y":25,"scale":40,"rotation":0,"opacity":100,
      "keys":[
        {"time":1,"x":75,"y":25,"easing":"ease-in-out"},
        {"time":5,"x":25,"y":25,"scale":55}
      ]
    }
  }
]
```

- 设置 `layer` 时必须填写轨道 `track`（1 至 4）、中心坐标 `x` 和 `y`（画幅百分比，0 至 100）、`scale`（5 至 200）、`rotation`（−180 至 180 度）、`opacity`（0 至 100）。同一叠加轨不能有时间重叠的画面。
- 可选 `keys` 含 1 至 16 个关键帧，每项必填 `time`、`x`、`y`。时间按叠加素材自身计秒，严格递增。例中素材从第 1 秒起播，所以首个关键帧写 1。缩放、旋转及透明度可省略，沿用基础设置。`easing` 控制至下一帧的变化，支持 `linear`、`ease-in`、`ease-out`、`ease-in-out`、`hold`。

### PNG 和 GIF 贴纸

准备透明图片 `leaf.png` 和动图 `heart.gif`。将下面的数组保存为 `stickers.json`。示例在成片前 6 秒居中播放动图，从第 1 秒起在右上角叠加一枚持续 6 秒的静态贴纸。

```json
[
  {
    "kind":"overlay","clock":"output","assetId":"heart.gif","start":0,"end":6,
    "layer":{"sticker":true,"track":1,"x":50,"y":50,"scale":28,"rotation":0,"opacity":100}
  },
  {
    "kind":"overlay","clock":"output","assetId":"leaf.png","start":1,"end":7,
    "layer":{"sticker":true,"track":2,"x":80,"y":20,"scale":18,"rotation":0,"opacity":100}
  }
]
```

```sh
cutflow import demo.cutflow leaf.png heart.gif --library
cutflow edit demo.cutflow --steps @stickers.json
cutflow info demo.cutflow --full --json
```

设置 `layer.sticker:true` 后，静态图片可超过默认的 5 秒，GIF 按原始帧时长循环播放。贴纸的 `mediaOffset` 和关键帧时间按累计秒数填写，允许超过单次播放时长。拆分贴纸时右段继续原动画进度，关键帧不会随 GIF 一起循环。含 GIF 素材或贴纸编辑记录的工程使用文件格式 v6，请使用支持 v6 的客户端和 CLI 打开。

### 调色、转场与图文

`cutflow effects` 列出时间线效果。`cutflow effects color --json` 可查具体字段、范围和默认值。独立的 FFmpeg 素材处理工具见 `cutflow tools`。

```json
[
  {"kind":"split","start":3},
  {"kind":"effect","effect":"transition","start":0,"end":6,"params":{"style":"dissolve","duration":0.4}},
  {"kind":"effect","effect":"color","start":0,"end":6,"params":{"saturation":1.2}},
  {"kind":"effect","effect":"graphic","start":0,"end":2,"text":"第一章","params":{"style":"chapter"}}
]
```

- `transition` 需要范围内已有可交叠的切点，短镜头可能使实际转场缩短。交叠会缩短成片时长。
- `pip`、`key`、`camera` 必须指定视频或图片的 `assetId`，素材入点写在 `params.offset`。图文类 `graphic`、`subtitle` 的内容写在顶层 `text`，最多 500 字。进度条与倒计时可不填文字。
- `duck` 和 `loudness` 必须覆盖整条所选时钟，从 0 开始，终点对应 `sourceDuration` 或 `duration`。`duck` 要先加入配乐。`lut` 需要在 `params.cube` 中提供有效的三维 LUT 文本，不能直接写文件路径。

## 插入、移动与按帧精调

这些步骤按当前成片片段定位。每一步都读取前一步产生的最新片段列表。可先用 `--dry-run --json` 查看中间结果。

| 示例步骤 | 行为 |
| --- | --- |
| `{"kind":"insert","assetId":"@2","before":1}` | 将素材库里的视频或图片插至片头。可将 `before` 换成 `"at":2.5` 在成片第 2.5 秒插入。二者只能选一个。 |
| `{"kind":"move","clips":[1,3],"before":4}` | 将第 1、3 段按原先顺序集中移至第 4 段前。还可加 `ids` 同时移动指定的字幕或其他可移动内容。 |
| `{"kind":"move","ids":["title"],"frames":-5}` | 将指定的独立字幕、音乐、叠加或局部效果提前 5 帧。正数向后移。分离原声跟随对应视频。 |
| `{"kind":"trim","clip":1,"edge":"start","frames":12}` | 从片头向内裁掉 12 帧。 |
| `{"kind":"extend","clip":1,"edge":"start","frames":6}` | 向外恢复 6 帧，需要有可恢复的原片。 |
| `{"kind":"roll","clip":1,"edge":"end","frames":5}` | 将第一段与第二段之间的切点向后移动 5 帧，保持总时长。负数向前移。 |

`edge` 可选片头 `start` 或片尾 `end`。`trim` 和 `extend` 使用正整数帧，`roll` 与仅按 `ids` 移动使用非零整数帧。按工程帧率换算，29.97 fps 工程的 30 帧约为 1.001 秒。转场冲突、片段余量不足、移动后字幕重叠等情况会报错。跨切点的语句可能被拆分，字词时间可能需要重新识别。

## 逐字稿剪辑

先导入字幕或转录工程。在 `info --full --json` 的 `result.transcript` 中找到语句 ID，再替换下面的示例编号。各行独立使用。

| 示例步骤 | 行为 |
| --- | --- |
| `{"kind":"cut-lines","cueIds":["q1","q3"]}` | 删除所选语句。 |
| `{"kind":"keep-lines","cueIds":["q1","q3"]}` | 仅保留所选语句覆盖的范围。 |
| `{"kind":"cut-words","cueId":"q1","first":2,"last":3}` | 删除该句 `words` 数组的第二至第三个字词，含首尾。省略 `last` 时只删一个。 |

语句 ID 数组须非空且无重复。`cut-words` 需要完整可靠的字词时间，不能用整句时长平均分配。可选 `start`、`end` 微调删除边界，使用拼接原片的绝对秒数。逐字稿中 `words` 的时间相对该句起点，两者相加才是绝对秒数。不得切入相邻字词、重叠语句或已删除的区间。删除整句使用 `cut-lines`。删词后请核对关联字幕，译文需手动复查。

## 修订与撤销

```sh
cutflow edit draft.cutflow --steps '[{"kind":"disable","id":"intro"}]' --dry-run
cutflow edit draft.cutflow --steps '[{"kind":"enable","id":"intro"}]' --dry-run
cutflow edit draft.cutflow --steps '[{"kind":"remove","id":"title"}]' --dry-run
```

`disable` 停用指定指令并保留记录，`enable` 将其设为生效，`remove` 从当前工程中移除该指令。三者都只接受 `kind` 和 `id`。用 `cutflow undo draft.cutflow` 可以撤销已保存的上一次修改，整批步骤作为一次修改。

步骤中不接受未声明的字段或手填 `status`。每一步后至少保留一帧画面，并检查轨道锁。即使只改了视频，导致锁定字幕或音乐被移动也会被阻止。任一步失败，整批剪辑都不会写回。
