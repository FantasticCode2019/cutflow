# Mac 版 FFmpeg 技能兼容矩阵

在成片模式点击工具栏的「工具」，输入中文名称或命令名即可找到全部 **41 个公开工具和 1 个别名**。例如，搜索 `cropdetect` 检测黑边，点击「使用建议矩形裁切」，在 `crop` 核对位置，选择「预览单帧」，确认后再生成视频。外部脚本用 `crop` 指代 `fit --rect`，客户端为它提供独立面板。

**这 42 项在 Mac 均有桌面入口，按外部命令行契约均属部分覆盖。** 这里的覆盖按用途、参数范围、输入输出和工程交换判定。桌面工具只接受各面板定义的参数，不能直接运行任意命令行或脚本。只有逐项等效才算完整覆盖。Windows 暂未复测。

- **工具**共 22 个参数面板。可在助手输入英文命令名、面板标题或「定格 1.5 秒」等本地指令，确认后执行。下方[参数速查](#桌面参数速查)列出字段、范围、可选值和初值。
- **编辑**共 20 个快捷入口，打开已有时间线、效果、分析和导出功能，沿用原有的撤销和保存方式。部分操作需要先添加主轨视频、第二路素材或选区。
- **预览 / 成片 / JSON** 依次表示桌面预览、输出和外部可编辑工程往返。「单帧」在保存前用 CPU 抽取处理后的画面。「生成后」可回看新文件。「有」只覆盖表中限定功能。「片段」保留裁剪的时间和速度等结果。「引用」仅保留加入主轨的新视频路径，无法还原生成参数。「无」表示不能保留。「—」表示不适用。
- **外部样例**列出脚本的关键参数。A 取英文口播前 4 秒，B 取海边前 4 秒，均为 320 × 180，C 是 A 的副本。完整命令参数见[样例数据](ffmpeg-audit.json)的 `cases`。`graphics` 用 `graphics-progress`，`join` 用 `join-fade`，`verify` 直接用 A。样例和结果以本页复核脚本为准。

## 素材、成片与工程

工具面板默认处理**整份原始素材**，包括时间线上已剪掉的部分。要处理剪辑结果，请先导出成片并将其导入素材库。分析只显示结果，报告单独保存为 HTML，视频和联系表另存为 MP4 或 PNG。新媒体默认加入素材库，空主轨时默认追加。项目最多容纳 1000 份素材。撤销项目变更会保留磁盘上的文件。

替换主轨素材只影响所选实例。`cut`、`sequence`、`grid`、`background`、`proxy`、`look` 不能直接替换。`freeze`、`pad`、`reverse`、`loop` 仅允许在单一未裁剪、没有指令和逐字稿的主轨上替换。若新文件时长无法容纳原有剪辑，客户端保留时间线并将结果加入素材库。

继续编辑请保留 `.cutflow` 和引用的媒体文件。「工具 → 转换工程」会分列可编辑保留、需要合成、不随工程导出及异常原片。可定位相关指令，或取消后继续剪辑。可编辑 JSON 引用素材路径，遇到无法表达的操作会阻止导出。合成工程把当前音画写入 MP4，JSON 引用这份成片，原图层和参数无法单独编辑。详见[转换检查](../src/core/recipeAudit.ts)和[测试](../tests/recipeAudit.test.ts)。

## 时间线、画幅与素材

| 工具 | Mac 入口（均为部分覆盖） | 桌面参数与边界 | 预览 / 成片 / JSON | 外部样例与证据 |
| --- | --- | --- | --- | --- |
| `cut` | 工具 · 截取原片 | 按原片时间指定起止点，终点 0 表示片尾。截取首路视频和第一音轨。关键帧复制可能多留画面，删除敏感内容请选精确重编码并复核。时间线分割和裁剪仍可按片段交换 | 生成后 / MP4 / 引用 | A `--start 0.5 --end 2.5 --accurate` · [实测](../tests/pictureSkills.test.ts) |
| `join` | 编辑 · 拼接与交叠转场 | 追加素材或「效果 → 交叠转场」。15 种样式，0.07–3 秒，按工程帧率量化，短片段自动收窄。JSON 需所有镜头间转场一致，每个镜头长于两倍转场 | 有 / 有 / 有 | A B `--transition fade --duration 0.4` · [转场](../tests/transitions.test.ts) |
| `speedramp` | 编辑 · 分段变速 | 选区变速，可连续设置多段 0.25–4 倍恒速。外部范围 0.05–20 倍 | 有 / 有 / 片段 | A `--segment 0-2:2 --segment 2-4:0.75` · [重定时](../tests/interchange.test.ts) |
| `fit` | 工具 · 画幅适配 | 选择偶数尺寸，模糊填充、完整留黑或居中裁切。可编辑工程另支持原比例、16∶9、9∶16、1∶1 和留边。无跟随路径裁切 | 单帧 / MP4 / 引用 | A `--aspect 9:16 --width 180 --fit blur` · [实测](../tests/pictureSkills.test.ts) |
| `crop` | 工具 · 指定区域裁切 | 以画面显示方向的左上角为原点，按像素指定起点和偶数宽高，矩形不能越界。可接收黑边检测建议 | 单帧 / MP4 / 引用 | A `--x 20 --y 10 --width 280 --height 160` · [实测](../tests/pictureSkills.test.ts) |
| `cropdetect` | 工具 · 检测黑边 | 用 `cropdetect` 分段采样，合并有效画面边界。可调段数、总采样时长和阈值。手动确认后转到 `crop`，不会自动剪掉画面 | 建议矩形 / — / — | A `--json` · [实测](../tests/pictureSkills.test.ts) |
| `insert` | 编辑 · 导入图片或视频 | 导入单帧 PNG、JPEG、WebP，默认 5 秒，可裁剪、变速或叠加。最大 64 MiB、长边 16384、4000 万像素。主轨静图无法保真交换 | 有 / 有 / 无 | 幻灯片 `--duration 2 --zoom in --pan right` · [静图](../tests/stills.test.ts) |
| `sequence` | 工具 · 图片序列转视频 | 按文件名中的数字或手动顺序排列 1–1000 张同尺寸、同格式的 PNG、JPEG 或 WebP，每张占一帧。支持素材库和本地多选，无通配符扫描 | 生成后 / MP4 / 引用 | `--dir frames --pattern frame_%04d.png --start-number 1 --fps 2` · [实测](../tests/pictureSkills.test.ts) |
| `loop` | 工具 · 循环播放 | 将整份视频和原声连续播放 2–100 次，合计不超过 24 小时。无循环间淡化或往返播放 | 生成后 / MP4 / 引用 | A `--times 2 --crossfade 0.3` · [实测](../tests/pictureSkills.test.ts) |
| `freeze` | 工具 · 画面定格 | 在原片指定位置插入静音定格，或延长最后一帧。有原声时，后续声音与画面一起顺延，时间按输出帧取整 | 生成后 / MP4 / 引用 | A `--hold 1` · [实测](../tests/motionSkills.test.ts) |
| `pad` | 工具 · 片头片尾补黑 | `tpad` 为片头、片尾各添加最多 600 秒纯色画面，至少一端非零。有原声时补等长静音 | 生成后 / MP4 / 引用 | A `--start 0.5` · [实测](../tests/motionSkills.test.ts) |
| `reverse` | 工具 · 视频倒放 | 整段倒放，最长 120 秒。选同步倒放原声或静音。`reverse` 与 `areverse` 分段处理，需要临时磁盘空间。长片请先用 `cut` 截取 | 生成后 / MP4 / 引用 | A 直接倒放 · [实测](../tests/motionSkills.test.ts) |
| `background` | 工具 · 生成背景 | 无需输入素材。生成无声纯色或两色线性渐变，0° 向右、90° 向下。不输出透明通道 | 生成后 / MP4 / 引用 | `--duration 1 --width 320 --height 180 --color 0x225588` · [实测](../tests/motionSkills.test.ts) |

## 画面、字幕与机位

| 工具 | Mac 入口（均为部分覆盖） | 桌面参数与边界 | 预览 / 成片 / JSON | 外部样例与证据 |
| --- | --- | --- | --- | --- |
| `broll` | 编辑 · 补充画面 | 素材库或助手匹配补充画面，按原速覆盖选段，保留主轨声音，范围受素材剩余时长限制 | 有 / 有 / 无 | A `--insert` B `--at 1 --end 2.5` · [音画](../tests/media.test.ts) |
| `overlay` | 编辑 · 画中画 | 「叠加到视频轨」可用 4 轨，每段最多 16 个关键帧，缩放 5–200%、旋转 ±180°、透明度 0–100%。「效果」另有画中画和蓝绿幕。JSON 无法保留叠加视频轨、画中画或抠像 | 有 / 有 / 无 | A `--video` B `--position bottom-right --scale 100` · [动画](../tests/animatedLayers.test.ts) |
| `grid` | 工具 · 多画面网格 | 按列表顺序填满 2–9 格，至少一路视频，可混静图。可选时长、格间距、底色及一路原声或静音。长片模式会定格短片末帧并补静音。输入总像素不超过 4 × 4096 × 2160 | 生成后 / MP4 / 引用 | A B `--cols 2 --rows 1` · [实测](../tests/motionSkills.test.ts) |
| `caption` | 编辑 · 添加字幕 | 逐字稿可导入 SRT/VTT、生成字幕、导出 SRT。转录另需 Whisper 和模型或已授权服务。动画支持滑入、淡入淡出、弹出和卡拉 OK。JSON 只支持同目录 SRT、统一样式、无重叠，缺少 ASS 或软字幕轨 | 有 / 烧录 / 有 | A `--srt lines.srt` · [交换](../tests/interchange.test.ts) |
| `graphics` | 编辑 · 动态图形 | 「效果 → 动态图形」9 个模板，文字最多 500 字，倒计时起点 1–60。客户端生成透明 PNG，外部使用 `drawtext`。默认位置等模板字段可交换，字体、排版可能不同 | 有 / 有 / 有 | A `--template progress` · [图文](../tests/graphics.test.ts) |
| `color` | 编辑 · 基础调色 | 「基础调色」亮度 −0.6–0.6、对比度 0.2–2、饱和度 0–3。「LUT 调色」支持 2–49 阶三维 .cube 文件，最多 5 MB。无完整 HDR 转 SDR 流程 | 有 / 有 / 无 | A `--correct --exposure 0.2 --contrast 1.05 --saturation 1.1` · [调色](../tests/effects.test.ts) |
| `denoise` | 编辑 · 视频降噪 | 「视频降噪」使用 `hqdn3d`，强度 1–12，步长 0.5。外部按预设名选强度 | 有 / 有 / 无 | A `--strength medium` · [效果](../src/core/effects.ts) |
| `stabilize` | 编辑 · 镜头防抖 | 「镜头防抖」使用 `deshake`，搜索半径 16、32、48、64，镜像填边。外部使用两遍 `vidstabdetect` 和 `vidstabtransform` | 有 / 有 / 无 | A 直接防抖 · [滤镜](../src/desktop/effects.ts) |
| `redact` | 编辑 · 遮挡敏感信息 | 「马赛克」像素块 4–96，「局部模糊」强度 1–60。固定宽高各 2–100%，位置相对剩余空间计算，无跟踪或去标插值 | 有 / 有 / 无 | A `--x 10 --y 10 --width 50 --height 40 --mode pixelate` · [预览缩放](../tests/delivery.test.ts) |
| `deinterlace` | 工具 · 去隔行 | `yadif` 可选自动、顶场或底场优先，处理全部帧或仅标记为隔行的帧。每场输出通常使帧率翻倍 | 单帧 / MP4 / 引用 | A 默认去隔行 · [实测](../tests/pictureSkills.test.ts) |
| `straighten` | 工具 · 水平校正 | `rotate` 按角度旋转，正值顺时针。可放大裁掉黑边或保留黑边，不自定义填色 | 单帧 / MP4 / 引用 | A `--degrees 2.5` · [实测](../tests/pictureSkills.test.ts) |
| `sphere` | 工具 · 全景转平面 | `v360` 将等距柱状全景视频投影到平面。可调水平朝向、俯仰、滚转、水平视场角和尺寸。无双目立体模式 | 单帧 / MP4 / 引用 | A `--yaw 90 --h-fov 90 --width 320 --height 180` · [实测](../tests/pictureSkills.test.ts) |
| `multicam` | 编辑 · 多机位切换 | 「多机位切换」逐段选择第二路视频和素材入点，沿用主轨声音。连续同速区域可自动对齐，不接受整套切换表 | 有 / 有 / 无 | A C `--switch 0-2:0,2-4:1` · [切换](../tests/effects.test.ts) |
| `sync` | 编辑 · 按原声同步机位 | 多机位中的「匹配原声并对齐」。对比前 45 秒，偏移 ±20 秒，至少 2 秒共同原声。只应用固定入点，无长录音漂移校正 | 切换结果 / 切换结果 / 无 | A C `--json` · [同步](../tests/sync.test.ts) |

## 声音、分析与交付

| 工具 | Mac 入口（均为部分覆盖） | 桌面参数与边界 | 预览 / 成片 / JSON | 外部样例与证据 |
| --- | --- | --- | --- | --- |
| `audio` | 编辑 · 音频处理 | 原声和配乐音量 0–100%。「效果」提供人声增强、三段 EQ、降噪、压缩、闪避。「分离音频」提取第一音轨为 24 位 FLAC。JSON 仅支持全片统一增益和从头开始的一条完整或循环配乐，增益 −96 至 0 dB | 有 / 有 / 有 | A `--voice medium` · [音频](../tests/detachedRender.test.ts) |
| `loudness` | 工具 · 测量响度 | 测量音频或视频第一音轨的综合响度、真峰值与响度范围。另可用「响度标准化」对成片做单遍 `loudnorm`，仅该效果参数可交换 | 测量值 / 标准化效果 / 仅效果 | A `-I -16` · [实测](../tests/inspectionSkills.test.ts) |
| `silence` | 编辑 · 检测并剪除静音 | 助手「删除静音」，阈值固定 −35 dB，至少 0.55 秒，两端各保留 0.1 秒。JSON 仅交换剩余片段 | 有 / 有 / 片段 | A `--threshold -35 --min-silence 0.55` · [检测](../src/desktop/silence.ts) |
| `waveform` | 编辑 · 音频波形视频 | 「导出 → 音频波形视频」在 16∶9 视频底部加入混音波形，`showwaves` 高度约 16%。需要主轨画面，无独立频谱编辑器 | 模板 / 模板 / 无 | A `--width 320 --height 180` · [波形](../tests/delivery.test.ts) |
| `scenes` | 编辑 · 场景检索 | 「场景检索 → 分析场景」，每次 5 分钟，每秒 4 帧，保留最近 4 次结果。只检测明显切镜，支持按颜色和相似度追加，不提供节奏或高潮打分 | 场景 / 追加后 / 片段 | A `--shots` · [检索](../tests/scenes.test.ts) |
| `probe` | 工具 · 查看媒体信息 | 列出音视频容器、流、编码、颜色、标签及前 100 章。可显示开头 300 个视频包的关键帧时间，无全片索引 | 信息 / — / — | A 读取 JSON · [实测](../tests/inspectionSkills.test.ts) |
| `proxy` | 工具 · 生成代理视频 | 另存短关键帧间隔 H.264 代理，可选最长边、最高帧率和 CRF。工程的自动播放缓存独立管理，未更换主轨时仍用原片导出 | 生成后 / MP4 / 引用 | A `--width 240` · [实测](../tests/pictureSkills.test.ts) |
| `look` | 工具 · 生成缩略图联系表 | 均匀取样，指定 1–8 行和 1–8 列、单格尺寸，等比例留边。无时间码与安全区标记。联系表可作为普通静图使用 | 生成后 / PNG / 无 | A `--tiles 3x2` · [实测](../tests/pictureSkills.test.ts) |
| `check` | 工具 · 交付规格检查 | 按本地交付模板分别检查一至两份视频的画幅、编码、帧率和首条音轨响度，另可设置时长和文件上限。不做画面差异或删减内容验证 | 检查结果 / — / — | A `--compare` C · [实测](../tests/inspectionSkills.test.ts) |
| `export` | 编辑 · 导出视频 | MP4，H.264 或 HEVC + AAC。720p、1080p、2160p，24–60 整数及 23.976、29.97、59.94 fps，视频目标 1–200 Mbps。支持 VideoToolbox 回退。JSON 不保存本次编码设置 | 360p / 有 / 无 | A `--preset x` · [编码](../scripts/encoding.mjs) |
| `batch` | 编辑 · 批量处理 | 「导出 → 批量处理」按素材逐个处理，复用模板和全片调色、LUT、降噪、防抖及主轨音效、响度，忽略剪切和配乐。不运行任意目录配方 | — / 有 / 无 | 单文件目录 `--recipe recipe.json --jobs 1` · [批量](../src/core/delivery.ts) |
| `render` | 编辑 · 转换工程 | 可编辑 JSON 导入支持剪辑子集，`frame.fps` 默认 30，支持 24 至 60 的整数以及 23.976、29.97、59.94。导出前核对素材和操作，选择可编辑工程或合成工程。两者均可重开 | 有 / 有 / 有 | `project.json --cache cache --progress` · [检查](../tests/recipeAudit.test.ts) |
| `metadata` | 工具 · 写入标签和章节 | 无重编码复制兼容 MP4 的媒体流。支持 6 类标签，空白保留旧值。章节可保留、替换或清空。新章节从 0 起严格递增，最多 255 章，章名不超过 255 个 UTF-8 字节。再次剪辑导出未承诺保留这些标签 | 生成后 / MP4 / 引用 | A `--title Cutflow` · [实测](../tests/inspectionSkills.test.ts) |
| `report` | 工具 · 交付报告 | 选成片，或依次选原片与成片。填写标题、说明及 `check` 的目标，输出离线 HTML，含文件名、截帧、第一音轨响度与规格对照。分享前请核对内容 | — / HTML / — | `--before` A `--after` B `--platform youtube` · [实测](../tests/inspectionSkills.test.ts) |
| `verify` | 工具 · 工具链验证 | 抽测开头 1–30 秒。快速模式做 5 项读流、流复制、合成转码、回读和解码检查。完整模式加缩略图，有原声时再测响度及静音。临时文件自动清理，项目数与外部验证脚本不同 | 检查结果 / — / — | A `--json` · [实测](../tests/inspectionSkills.test.ts) |

## 桌面参数速查

字段名对应[面板定义](../src/core/skills/catalog.ts)。表内初值取自静态定义。选中素材后，`crop` 默认按画面尺寸向下取偶数，`freeze` 对应当前片段时按播放头换算原片时间。黑边检测和助手也可以预填参数。时间以秒为单位，颜色使用 `#RRGGBB`，空白文本默认为空。跨字段和素材相关限制见上表。

| 工具面板 | 字段、范围和初值 |
| --- | --- |
| 生成背景 | `mode` 背景类型 纯色 `solid`（默认）、线性渐变 `gradient`<br>`color` 起始颜色 默认 `#225588`<br>`color2` 渐变终点颜色 默认 `#63cdb2`<br>`angle` 渐变角度（度） -360–360，步长 0.1，默认 0<br>`width` 宽度（像素） 16–4096，步长 2，默认 1280<br>`height` 高度（像素） 16–4096，步长 2，默认 720<br>`duration` 时长（秒） 0.01–600，步长 0.01，默认 5<br>`fps` 输出帧率 1–60，步长 0.001，默认 30 |
| 交付规格检查 | `platform` 交付模板 通用视频 `current`、YouTube `youtube`（默认）、YouTube Shorts `youtube-shorts`、Shorts `shorts`、Instagram Reels `reels`、TikTok `tiktok`、Facebook `facebook`、LinkedIn `linkedin`、X `x`、视频播客 `podcast`、音频波形视频 `audiogram`<br>`maxSeconds` 时长上限（秒，0 不限） 0–86400，步长 0.01，默认 0<br>`maxMiB` 文件上限（MiB，0 不限） 0–100000，步长 0.1，默认 0 |
| 指定区域裁切 | `x` 起点 X 0–16384，步长 1，默认 0<br>`y` 起点 Y 0–16384，步长 1，默认 0<br>`width` 裁切宽度 2–16384，步长 2，默认 320<br>`height` 裁切高度 2–16384，步长 2，默认 180 |
| 检测黑边 | `samples` 采样段数 1–30，步长 1，默认 5<br>`seconds` 总采样时长（秒） 1–120，步长 0.1，默认 10<br>`limit` 黑色阈值（0–255） 0–254，步长 1，默认 24 |
| 截取原片 | `start` 起点（秒） 0–86400，步长 0.001，默认 0<br>`end` 终点（秒，0 到片尾） 0–86400，步长 0.001，默认 0<br>`mode` 剪切方式 精确重编码 `accurate`（默认）、关键帧复制 `copy` |
| 去隔行 | `mode` 输出时序 每帧 `send_frame`（默认）、每场 `send_field`<br>`parity` 场序 自动 `auto`（默认）、顶场优先 `tff`、底场优先 `bff`<br>`interlaced` 处理范围 全部帧 `all`（默认）、仅标记为隔行的帧 `interlaced` |
| 画幅适配 | `mode` 适配方式 模糊背景 `blur`（默认）、完整画面 · 留黑 `contain`、填满画面 · 居中裁切 `cover`<br>`width` 输出宽度（像素） 16–4096，步长 2，默认 1280<br>`height` 输出高度（像素） 16–4096，步长 2，默认 720 |
| 画面定格 | `mode` 定格位置 指定时刻 `insert`（默认）、片尾 `extend`<br>`at` 素材时间（秒） 0–86400，步长 0.001，默认 0<br>`hold` 定格时长（秒） 0.001–600，步长 0.001，默认 2 |
| 多画面网格 | `cols` 列数 1–9，步长 1，默认 2<br>`rows` 行数 1–9，步长 1，默认 1<br>`cellWidth` 单格宽度（像素） 16–4096，步长 2，默认 640<br>`cellHeight` 单格高度（像素） 16–4096，步长 2，默认 360<br>`gap` 格间距（像素） 0–256，步长 2，默认 0<br>`color` 留边与间隔颜色 默认 `#000000`<br>`duration` 网格时长 按最短视频 `shortest`（默认）、按最长视频 `longest`<br>`audioFrom` 原声素材序号（1 起，0 静音） 0–9，步长 1，默认 0<br>`fps` 输出帧率 1–60，步长 0.001，默认 30 |
| 生成缩略图联系表 | `cols` 列数 1–8，步长 1，默认 4<br>`rows` 行数 1–8，步长 1，默认 3<br>`width` 单格宽度 64–640，步长 2，默认 240<br>`height` 单格高度 36–640，步长 2，默认 136 |
| 循环播放 | `times` 总播放次数 2–100，步长 1，默认 2 |
| 测量响度 | `lufs` 目标响度（LUFS） -36–-5，步长 0.1，默认 -14<br>`tp` 真峰值上限（dBTP） -9–0，步长 0.1，默认 -1 |
| 写入标签和章节 | `title` 标题 单行，最多 200 字符<br>`artist` 艺术家 单行，最多 200 字符<br>`album` 专辑 单行，最多 200 字符<br>`genre` 流派 单行，最多 200 字符<br>`date` 日期 单行，最多 200 字符<br>`comment` 备注 单行，最多 1000 字符<br>`chapters` 新章节（留空保留原章节） 多行，最多 16000 字符<br>`clear` 原章节处理 保留，填写新章节则替换 `keep`（默认）、移除全部章节 `remove` |
| 片头片尾补黑 | `start` 片头（秒） 0–600，步长 0.001，默认 1<br>`end` 片尾（秒） 0–600，步长 0.001，默认 1<br>`color` 填充颜色 默认 `#000000` |
| 查看媒体信息 | `keyframes` 关键帧时间 显示 `show`（默认）、跳过 `hide` |
| 生成代理视频 | `width` 最长边（像素） 64–3840，步长 2，默认 1280<br>`fps` 最高帧率 1–60，步长 0.001，默认 30<br>`crf` 压缩系数（越小越清晰） 14–36，步长 1，默认 24 |
| 交付报告 | `title` 报告标题 单行，最多 200 字符，默认「视频交付报告」<br>`platform` 交付模板 通用视频 `current`、YouTube `youtube`（默认）、YouTube Shorts `youtube-shorts`、Shorts `shorts`、Instagram Reels `reels`、TikTok `tiktok`、Facebook `facebook`、LinkedIn `linkedin`、X `x`、视频播客 `podcast`、音频波形视频 `audiogram`<br>`maxSeconds` 时长上限（秒，0 不限） 0–86400，步长 0.01，默认 0<br>`maxMiB` 文件上限（MiB，0 不限） 0–100000，步长 0.1，默认 0<br>`notes` 交付说明 多行，最多 2000 字符 |
| 视频倒放 | `audio` 原声 同步倒放 `reverse`（默认）、去掉原声 `mute` |
| 图片序列转视频 | `fps` 帧率（帧/秒） 1–120，步长 0.001，默认 24<br>`order` 图片顺序 按文件名中的数字 `name`（默认）、按列表顺序 `manual` |
| 全景转平面 | `yaw` 水平朝向 -180–180，步长 0.1，默认 0<br>`pitch` 俯仰 -90–90，步长 0.1，默认 0<br>`roll` 滚转 -180–180，步长 0.1，默认 0<br>`fov` 水平视场角 10–170，步长 0.1，默认 90<br>`width` 输出宽度（像素） 16–4096，步长 2，默认 1280<br>`height` 输出高度（像素） 16–4096，步长 2，默认 720 |
| 水平校正 | `degrees` 旋转角度（度） -180–180，步长 0.1，默认 2.5<br>`fit` 边缘处理 放大去黑边 `zoom`（默认）、保留黑边 `black` |
| 工具链验证 | `seconds` 验证片段（秒） 1–30，步长 1，默认 3<br>`mode` 检查范围 完整检查 `full`（默认）、快速检查 `quick` |

## 复核方法与结果

**环境**　2026-12-19，Cutflow 0.12 开发版，macOS 14.5 Apple Silicon，Node.js 24.15.0，Python 3.14.4，FFmpeg 与 FFprobe `20261216-2a475454f8`，外部 `ffmpeg-skill` 4.40.24（`cd9c68ee`）。客户端直接调用随包 FFmpeg 和 FFprobe。上表 5 个单帧预览按同一组滤镜缩小到 640 × 360 以内，不保存文件。当时的时间线合成预览使用 CPU、360p 和 30 fps。当前版本按工程帧率渲染。

**桌面验证**　工具面板用本地 FFmpeg 处理。常规视频工具重编码为 H.264 和可选 AAC。关键帧截取、标签和章节采用流复制，要求源媒体流能够封装为 MP4。`background`、`grid`、`freeze`、`pad` 和 `reverse` 输出长边不超过 4096，像素总量不超过 4096 × 2160，帧率上限 60 fps。交付规格检查以 Cutflow 本地模板为准，上传前请再核对平台要求。

在 Cutflow 根目录运行[媒体测试](../tests/pictureSkills.test.ts)和[桌面流程](../scripts/desktop-skills.mjs)。下列 6 个测试文件共 28 项通过，无跳过。桌面流程另用 Playwright 控制 Electron，为文件对话框提供临时目录，逐一执行 22 个素材工具和 20 个编辑入口，检查编码中途取消、单帧预览、替换主轨实例、撤销、保存重开和成品解码。可通过 `CUTFLOW_APP` 指定打包应用的可执行文件。

```sh
export PATH="$PWD/bin/darwin-arm64:$PATH"
node --import tsx --test --test-concurrency=1 tests/{desktopSkills,inspectionSkills,motionSkills,pictureSkills,recipeAudit,skillMatrix}.test.ts
npm run build
npm run test:desktop-skills
```

**外部验证**　另需同级 `ffmpeg-skill` 源码和 Python 3.10+，见[开发者入口](skill.md)。复核脚本使用 `bin/darwin-arm64`，新建临时样片并在完成后清理。可依次核对清单、输出参数表、复核单个工具或重测全部样例。

```sh
npm run test:mac-skills -- --inventory
npm run --silent test:mac-skills -- --parameters
npm run test:mac-skills -- render
npm run test:mac-skills
```

- **入口核对**　[复核脚本](../scripts/skill-matrix.mjs)对照外部 `scripts/_contract.py --json`、[命令行桥接](../scripts/skill.mjs)、[工具面板](../src/core/skills/catalog.ts)、[编辑入口](../src/core/skills/editorTools.ts)和本文。22 个面板、20 个编辑入口、79 个表单字段、单帧预览名单、输出格式和外部样例开关均通过检查。
- **外部执行**　每行通过 `scripts/skill.mjs` 实跑 1 个样例，42/42 通过，未报告降级。`verify` 的 11 个子检查全部通过。复用旧审计的样例参数，本轮重新制作临时输入，检查退出状态、JSON 结果及写出的文件，对 MP4 成品再用 FFmpeg 解码。个别用途如全景展开、去隔行只验证执行路径，未用专门的全景或交错拍摄原片判断画质。
- **跨工具对照**　2026-12-20 复测 `render`，外部 24 fps 样例成功生成视频，桌面可编辑导入、导出均保留 24 fps，0.3 秒交叠转场按 7 帧计算。另用 30 fps 工程保留 A 的 0.5–2.5 秒和 B 的 0–1.5 秒，交叠淡化 0.3 秒。经桌面导入、导出、JSON 序列化和回读后，工程再次导出的字段相同。调用桌面后端生成 CPU 合成预览和 MP4，再将同一份 JSON 交给外部工具渲染，三份输出均为 30 fps、3.2 秒且包含音轨。没有比较这三份文件的逐帧画面或声道采样。
- **编辑能力**　[效果矩阵测试](../tests/skillMatrix.test.ts)和[工程交换测试](../tests/interchange.test.ts)按[桌面效果登记表](../src/core/effects.ts)的 18 类逐项检查。交叠转场 15 种、图形 9 种、动画字幕 4 种、响度 1 组，共 29 组单独使用时可导出并重读 JSON，需要时带 SRT。其他 14 类启用时会拒绝可编辑导出并指明效果名，停用后可以导出。桌面效果类型和外部工具分组不同，两个统计不能相加。
