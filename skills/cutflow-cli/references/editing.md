# 离线剪辑示例

下文的 `cutflow` 代表技能定位到的 CLI 入口。使用实际素材名和未占用的输出名。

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
