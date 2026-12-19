# Mac 版 FFmpeg 技能兼容矩阵

**测试环境**　2026-12-19，基于 Cutflow v0.12（`2fa616a`），macOS 14.5 Apple Silicon，Node.js 24.15.0，Python 3.14.4，FFmpeg 与 FFprobe `20261216-2a475454f8`，外部 `ffmpeg-skill` 4.40.24（`cd9c68ee`）。本页按外部工具的用途对照桌面能力。外部工具清单包含 41 个公开名称，另有 `crop` 指向 `fit --rect`。只核对 Mac，Windows 暂未复测。

**桌面覆盖**　41 个公开工具中有 28 项能在客户端完成部分任务，13 项需要外部脚本。别名 `crop` 也只在外部可用。没有一项按完整命令行契约认定为全量兼容。

**选择工程格式**　要继续修改图层、效果和方案，请保留 `.cutflow`。需要给外部脚本继续编辑时，先看 JSON 列。只需保留最终音画时，可选「导出 → 合成工程」，其中的 JSON 引用合成后的 MP4，无法分别编辑原图层。

- **部分**表示客户端覆盖同一任务的一部分或使用不同处理方法。**仅外部**表示客户端缺少该任务的直接入口。**完整**要求覆盖该工具的参数、输入输出和执行方式。**不可用**指当前样例连外部执行也失败。没有证据的项目记为**未验证**。
- **预览 / 成片 / JSON** 依次表示桌面合成预览、桌面导出、可编辑 `render.py` 工程往返。「有」只指表中限定功能。「片段」指剪辑结果能以 `clips` 交换，分析、分组、来源指令无法还原。「无」为无法保留。「—」为非媒体步骤或无此桌面入口。矩阵基于代码与下列针对性测试，未逐个排列所有参数做界面或画质验收。
- 桌面端通过包内 FFmpeg 和 FFprobe 处理媒体，合成预览使用 CPU、360p、30 fps。效果菜单位于时间线工具栏。外部命令另需同级源码目录、Python 3.10+ 和 Cutflow 的 FFmpeg 工具，见[开发者入口](skill.md)。下表的滤镜名标出相关实现或外部依赖。
- **样例**是外部调用的关键参数。A 为英文口播前 4 秒，B 为海边前 4 秒，均缩至 320 × 180，C 是 A 的副本。省略的输出路径及其余参数可在[样例数据](ffmpeg-audit.json)的 `cases` 按工具名查找，`graphics` 取 `graphics-progress`，`join` 取 `join-fade`，`verify` 直接使用 A。执行方法见文末。

## 时间线、画幅与素材

| 工具 | 覆盖 | 桌面入口、参数与边界 | 预览 / 成片 / JSON | 外部样例与证据 |
| --- | --- | --- | --- | --- |
| `cut` | 部分 | 时间线分割、删除、片段边缘向内裁剪。按原片入出点重新编码，未提供无损流复制 | 有 / 有 / 片段 | A `--start 0.5 --end 2.5 --accurate` · [剪辑](../tests/media.test.ts) |
| `join` | 部分 | 追加素材或「效果 → 交叠转场」。15 种样式，0.07–3 秒，按 30 fps 量化，短片段自动收窄。JSON 需所有镜头间转场一致，每个镜头长于两倍转场 | 有 / 有 / 有 | A B `--transition fade --duration 0.4` · [转场](../tests/transitions.test.ts) |
| `speedramp` | 部分 | 选区变速，可连续设置多段 0.25–4 倍恒速。外部范围 0.05–20 倍 | 有 / 有 / 片段 | A `--segment 0-2:2 --segment 2-4:0.75` · [重定时](../tests/interchange.test.ts) |
| `fit` | 部分 | 预览区画幅支持原比例、16∶9、9∶16、1∶1。交付模板可居中裁切。JSON 仅保留支持的画幅和留边，缺少模糊填充和自由矩形 | 有 / 有 / 有 | A `--aspect 9:16 --width 180 --fit blur` · [尺寸](../src/core/frameSize.ts) |
| `crop` | 仅外部 | `fit --rect` 的兼容别名。按源像素给出矩形，宽高为偶数。桌面居中裁切无法指定这个矩形 | — / — / — | A `--x 20 --y 10 --width 280 --height 160` |
| `cropdetect` | 仅外部 | 测量黑边及可裁矩形，需要 `cropdetect` 滤镜 | — / — / — | A `--json` |
| `insert` | 部分 | 导入单帧 PNG、JPEG、WebP，默认 5 秒，可裁剪、变速或叠加。最大 64 MiB、长边 16384、4000 万像素。主轨静图无法保真交换 | 有 / 有 / 无 | 幻灯片 `--duration 2 --zoom in --pan right` · [静图](../tests/stills.test.ts) |
| `sequence` | 仅外部 | 按文件编号和帧率读取图片序列。逐张导入静图不会按序列帧率播放 | — / — / — | `--dir frames --pattern frame_%04d.png --start-number 1 --fps 2` |
| `loop` | 部分 | 可反复追加同一原片，短配乐自动循环。视频没有指定循环次数、目标时长或往返播放控件 | 有 / 有 / 片段 | A `--times 2 --crossfade 0.3` · [重复引用](../tests/interchange.test.ts) |
| `freeze` | 仅外部 | 选中视频帧并定格，依赖 `tpad`。静图素材和视频定格是两种操作 | — / — / — | A `--hold 1` |
| `pad` | 仅外部 | 片头或片尾增加黑场与静音，依赖 `tpad`。画幅留边不增加时长 | — / — / — | A `--start 0.5` |
| `reverse` | 仅外部 | 倒放视频和音频，依赖 `reverse`。桌面倍速只接受正数 | — / — / — | A 直接倒放 |
| `background` | 仅外部 | 生成纯色或渐变背景视频，依赖 `libx264` | — / — / — | `--duration 1 --width 320 --height 180 --color 0x225588` |

## 画面、字幕与机位

| 工具 | 覆盖 | 桌面入口、参数与边界 | 预览 / 成片 / JSON | 外部样例与证据 |
| --- | --- | --- | --- | --- |
| `broll` | 部分 | 素材库或助手匹配补充画面，按原速覆盖选段，保留主轨声音，范围受素材剩余时长限制 | 有 / 有 / 无 | A `--insert` B `--at 1 --end 2.5` · [音画](../tests/media.test.ts) |
| `overlay` | 部分 | 「叠加到视频轨」可用 4 轨，每段最多 16 个关键帧，缩放 5–200%、旋转 ±180°、透明度 0–100%。「效果」另有画中画和蓝绿幕。JSON 仅支持独立底部文字等子集，无法保留叠加视频轨 | 有 / 有 / 仅文字 | A `--video` B `--position bottom-right --scale 100` · [动画](../tests/animatedLayers.test.ts) |
| `grid` | 仅外部 | 按行列自动拼接多路视频，需要 `xstack`。桌面可手摆图层，缺少网格生成器 | — / — / — | A B `--cols 2 --rows 1` |
| `caption` | 部分 | 逐字稿可导入 SRT/VTT、生成字幕、导出 SRT。转录另需 Whisper 和模型或已授权服务。动画支持滑入、淡入淡出、弹出和卡拉 OK。JSON 只支持同目录 SRT、统一样式、无重叠，缺少 ASS 或软字幕轨 | 有 / 烧录 / 有 | A `--srt lines.srt` · [交换](../tests/interchange.test.ts) |
| `graphics` | 部分 | 「效果 → 动态图形」9 个模板，文字最多 500 字，倒计时起点 1–60。客户端生成透明 PNG，外部使用 `drawtext`。默认位置等模板字段可交换，字体、排版可能不同 | 有 / 有 / 有 | A `--template progress` · [图文](../tests/graphics.test.ts) |
| `color` | 部分 | 「基础调色」亮度 −0.6–0.6、对比度 0.2–2、饱和度 0–3。「LUT 调色」支持 2–49 阶三维 .cube 文件，最多 5 MB。无完整 HDR 转 SDR 流程 | 有 / 有 / 无 | A `--correct --exposure 0.2 --contrast 1.05 --saturation 1.1` · [调色](../tests/effects.test.ts) |
| `denoise` | 部分 | 「视频降噪」使用 `hqdn3d`，强度 1–12，步长 0.5。外部按预设名选强度 | 有 / 有 / 无 | A `--strength medium` · [效果](../src/core/effects.ts) |
| `stabilize` | 部分 | 「镜头防抖」使用 `deshake`，搜索半径 16、32、48、64，镜像填边。外部使用两遍 `vidstabdetect` 和 `vidstabtransform` | 有 / 有 / 无 | A 直接防抖 · [滤镜](../src/desktop/effects.ts) |
| `redact` | 部分 | 「马赛克」像素块 4–96，「局部模糊」强度 1–60。固定宽高各 2–100%，位置相对剩余空间计算，无跟踪或去标插值 | 有 / 有 / 无 | A `--x 10 --y 10 --width 50 --height 40 --mode pixelate` · [预览缩放](../tests/delivery.test.ts) |
| `deinterlace` | 仅外部 | 交错视频去隔行，需要 `yadif`。此处 A 仅校验执行路径，交错源画质未验证 | — / — / — | A 默认去隔行 |
| `straighten` | 仅外部 | 任意角度主轨水平校正，依赖 `rotate`。叠加轨旋转不会校正主轨 | — / — / — | A `--degrees 2.5` |
| `sphere` | 仅外部 | 球形全景转平面视角，依赖 `v360`。普通样片仅核对执行路径 | — / — / — | A `--yaw 90 --h-fov 90 --width 320 --height 180` |
| `multicam` | 部分 | 「多机位切换」逐段选择第二路视频和素材入点，沿用主轨声音。连续同速区域可自动对齐，不接受整套切换表 | 有 / 有 / 无 | A C `--switch 0-2:0,2-4:1` · [切换](../tests/effects.test.ts) |
| `sync` | 部分 | 多机位中的「匹配原声并对齐」。对比前 45 秒，偏移 ±20 秒，至少 2 秒共同原声。只应用固定入点，无长录音漂移校正 | 切换结果 / 切换结果 / 无 | A C `--json` · [同步](../tests/sync.test.ts) |

## 声音、分析与交付

| 工具 | 覆盖 | 桌面入口、参数与边界 | 预览 / 成片 / JSON | 外部样例与证据 |
| --- | --- | --- | --- | --- |
| `audio` | 部分 | 原声和配乐音量 0–100%。「效果」提供人声增强、三段 EQ、降噪、压缩、闪避。「分离音频」提取第一音轨为 24 位 FLAC。JSON 仅支持全片统一增益和从头开始的一条完整或循环配乐，增益 −96 至 0 dB | 有 / 有 / 有 | A `--voice medium` · [音频](../tests/detachedRender.test.ts) |
| `loudness` | 部分 | 「响度标准化」整部成片单遍 `loudnorm`，−36 至 −5 LUFS，真峰值 −9 至 0 dBTP。未提供独立测量报告及两遍处理 | 有 / 有 / 有 | A `-I -16` · [响度](../tests/delivery.test.ts) |
| `silence` | 部分 | 助手「删除静音」，阈值固定 −35 dB，至少 0.55 秒，两端各保留 0.1 秒。JSON 仅交换剩余片段 | 有 / 有 / 片段 | A `--threshold -35 --min-silence 0.55` · [检测](../src/desktop/silence.ts) |
| `waveform` | 部分 | 「导出 → 音频波形视频」在 16∶9 视频底部加入混音波形，`showwaves` 高度约 16%。需要主轨画面，无独立频谱编辑器 | 模板 / 模板 / 无 | A `--width 320 --height 180` · [波形](../tests/delivery.test.ts) |
| `scenes` | 部分 | 「场景检索 → 分析场景」，每次 5 分钟，每秒 4 帧，保留最近 4 次结果。只检测明显切镜，支持按颜色和相似度追加，不提供节奏或高潮打分 | 场景 / 追加后 / 片段 | A `--shots` · [检索](../tests/scenes.test.ts) |
| `probe` | 部分 | 导入时自动读取时长、显示尺寸、帧率及音轨信息。不提供完整流报告和关键帧查询 | — / — / — | A 读取 JSON · [探测](../src/desktop/media/assets.ts) |
| `proxy` | 部分 | 不适合直放时自动缓存 H.264 代理，长边 ≤1280、短边 ≤720，超过 30 fps 时降至 30。合成与导出读取原片。无单独代理导出设置 | 定位播放 / 原片 / 无 | A `--width 240` · [代理](../tests/media.test.ts) |
| `look` | 部分 | 时间线缩略图带取 8 帧，播放器可以定位检查。无法指定排版并导出 PNG 联系表 | 定位播放 / — / — | A `--tiles 3x2` · [缩略图](../tests/media.test.ts) |
| `check` | 部分 | 编码后自动核验视频编码、尺寸、帧数、帧率、音轨编码与时长。不提供用户文件的平台合规对照报告 | 自动 / 自动 / — | A `--compare` C · [成片校验](../tests/mediaOutput.test.ts) |
| `export` | 部分 | MP4，H.264 或 HEVC + AAC。720p、1080p、2160p，24–60 整数及 23.976、29.97、59.94 fps，视频目标 1–200 Mbps。支持 VideoToolbox 回退。JSON 不保存本次编码设置 | 360p / 有 / 无 | A `--preset x` · [编码](../scripts/encoding.mjs) |
| `batch` | 部分 | 「导出 → 批量处理」按素材逐个处理，复用模板和全片调色、LUT、降噪、防抖及主轨音效、响度，忽略剪切和配乐。不运行任意目录配方 | — / 有 / 无 | 单文件目录 `--recipe recipe.json --jobs 1` · [批量](../src/core/delivery.ts) |
| `render` | 部分 | 「打开工程」读取剪辑子集，「导出」可保存可编辑或合成工程。可编辑 JSON 的 `frame.fps` 可省略，显式值必须为 30。成片另有 10 种模板，视频播客仍输出 MP4 | 有 / 有 / 有 | `project.json --cache cache --progress` · [转换规则](../src/core/interchange.ts) |
| `metadata` | 仅外部 | 封装章节、标题和艺术家标签。桌面动态图形的章节标签是画面元素 | — / — / — | A `--title Cutflow` |
| `report` | 仅外部 | 生成交付 HTML，含前后对照、响度和合规信息，需要 `loudnorm` | — / — / — | `--before` A `--after` B `--platform youtube` |
| `verify` | 仅外部 | 针对给定素材运行外部工具链验证，依赖各被调用工具。桌面自动校验只检查本次编码 | — / — / — | A `--json` |

## 复核方法与结果

在 Cutflow 根目录执行。第一行仅对照工具清单、别名及本文表格，不运行媒体任务。第二行重测全部外部样例，也可以像第三行那样指定单个工具。样片写在独立临时目录，执行后清理。脚本使用仓库准备的 `bin/darwin-arm64`，实际安装包的离线能力另行验收。

```sh
node --import tsx scripts/skill-matrix.mjs --inventory
node --import tsx scripts/skill-matrix.mjs
node --import tsx scripts/skill-matrix.mjs render
node --import tsx --test --test-concurrency=1 tests/{animatedLayers,delivery,detachedRender,effects,graphics,interchange,media,mediaOutput,proofTransitions,proofWindow,scenes,skillMatrix,stills,sync,transitions}.test.ts
```

- **入口核对**　[复核脚本](../scripts/skill-matrix.mjs)从外部源码的 `scripts/_contract.py --json` 取得清单，与 [Cutflow 入口](../scripts/skill.mjs)和本文表格逐一比对。41 个工具及 1 个别名匹配。
- **外部执行**　每行通过 `scripts/skill.mjs` 实跑 1 个样例，42/42 通过，未报告降级。`verify` 的 11 个子检查全部通过。复用旧审计的样例参数，本轮重新制作临时输入，检查退出状态、JSON 结果及写出的文件，对 MP4 成品再用 FFmpeg 解码。个别用途如全景展开、去隔行只验证执行路径，未用专门的全景或交错拍摄原片判断画质。
- **跨工具对照**　外部 24 fps 样例成功生成视频，桌面可编辑导入按预期拒绝该帧率。另用 30 fps 工程保留 A 的 0.5–2.5 秒和 B 的 0–1.5 秒，交叠淡化 0.3 秒。经桌面导入、导出、JSON 序列化和回读后，工程再次导出的字段相同。调用桌面后端生成 CPU 合成预览和 MP4，再将同一份 JSON 交给外部工具渲染，三份输出均为 30 fps、3.2 秒且包含音轨。没有比较这三份文件的逐帧画面或声道采样。
- **桌面后端**　第四条命令执行 15 个测试文件，72 项通过、无跳过，覆盖实际 FFmpeg 合成、预览时间窗、图层、转场、声音、模板、素材和交换规则。此处没有启动 Electron 界面。
- **编辑能力**　[效果矩阵测试](../tests/skillMatrix.test.ts)与[工程交换测试](../tests/interchange.test.ts)合计 11 项通过，已包含在上述 72 项中。按[桌面效果登记表](../src/core/effects.ts)的 18 类逐项检查。交叠转场 15 种、图形 9 种、动画字幕 4 种、响度 1 组，共 29 组单独使用时可导出并重读 JSON，需要时带 SRT。其他 14 类启用时会拒绝可编辑导出并指明效果名，停用后可以导出。桌面效果类型和外部工具分组不同，两个统计不能相加。
