# 剪辑软件交接

在「导出 → 导出内容 → 剪辑软件交接」选择软件或专业格式。交接导出**全片**，使用工程帧率。查看交接清单，核对原片、预计空间和转换说明。处理离线素材等阻断项后，点「选择位置并导出」。每次会在所选目录新建一个文件夹，内含操作说明 `README.txt` 和机器可读清单 `handoff.json`。

**发送前请核对原片。** 下表前七种目标都会把主轨用到的完整原片复制到 `media/`，包括已剪掉或静音的内容。交接文件还可能包含本机路径。无需对方重剪原片时，可用 `clips` 交付合成镜头，或用 ProRes 交付母版。若只需成片，请勿连同分轨发送。

## 选择目标

| CLI 的 `--target` | 目标和入口 | 可继续处理的内容 |
| --- | --- | --- |
| `jianying` | 剪映专业版，`draft/` | 实验性草稿，含主轨切点、混音和字幕，附 `shots/` |
| `capcut` | CapCut Desktop，`draft/` | 实验性草稿，另附镜头、音轨和外置字幕 |
| `premiere` | Adobe Premiere Pro，`timeline.xml` | 按 [Adobe 导入说明](https://helpx.adobe.com/ph_fil/premiere-pro/how-to/migrate-from-final-cut-pro.html)导入 Final Cut Pro 7 XML |
| `finalcut` | Final Cut Pro，`timeline.fcpxml` | 通过[文件 → 导入 → XML](https://support.apple.com/zh-cn/guide/final-cut-pro/verdbd66ae/mac)导入 FCPXML 1.10 |
| `resolve` | DaVinci Resolve，`timeline.otio` 或 `timeline.xml` | 支持 [OpenTimelineIO 的版本](https://documents.blackmagicdesign.com/SupportNotes/DaVinci_Resolve_18.5_New_Features_Guide.pdf?_v=1681801210000#page=10)可用 OTIO，两份时间线任选其一 |
| `otio` | Kdenlive 等，`timeline.otio` | 在 [Kdenlive 文件菜单](https://docs.kdenlive.org/zh_CN/user_interface/menu/file_menu.html)导入 OpenTimelineIO，核对工程尺寸 |
| `edl` | Avid Media Composer 等，`timeline.edl` | 通用 CMX 3600 主视频轨剪辑清单，音频需另加 |
| `clips` | iMovie、Filmora 等，`shots/` 或 `picture.mp4` | 手动排列无声镜头，保留合成画面，不附主轨原片 |
| `prores` | Apple ProRes 422，`master.mov` | 10 位 4:2:2 合成母版，含画面效果、烧录字幕和 24 位 PCM |
| `prores-hq` | Apple ProRes 422 HQ，`master.mov` | 同样的合成内容，码率和空间需求更高 |
| `stems` | 混音与分轨，`audio/` | 48 kHz、24 位立体声 WAV，可独立调音 |

## 剪映和 CapCut

**两种草稿均未经目标软件实机导入验证，不保证跨版本兼容。** 保留交接包原位置，先备份已有草稿。仅在软件支持时尝试打开 `draft/`。请勿覆盖用户草稿库、替换已有工程或修改草稿索引。草稿中的主轨原声已静音，混音单独放置。

如果草稿无法打开，或希望保留合成后的转场、贴纸和特效，可按以下步骤继续剪辑。

1. 新建相同帧率的工程。把 `shots/` 内镜头按文件名顺序无缝排列，或从零点放入整条 `picture.mp4`，两者选一。
2. 从零点放入 `audio/mix.wav`。使用分轨重新混音时先静音混音轨。
3. 有字幕时导入 `captions.srt`，已有字幕轨时避免重复导入。可参考 [CapCut 桌面端字幕导入说明](https://www.capcut.com/help/how-to-import-subtitles)。SRT 保留文字和时间码，字体、位置和强调动画需重设。

## 重连与核对

- **重连**　搬移时保留整个目录。若媒体离线，将视频重连到 `media/` 的编号文件，将混音重连到 `audio/mix.wav`。XML 和 OTIO 已引用混音。核对首尾、变速段、切点及音画同步。
- **画面**　前八种目标均附无声合成画面 `picture.mp4`、音轨和可用的字幕文件。可编辑主轨将交叠转场改为中点硬切。调色、运镜、叠加层和贴纸关键帧等可能需要重建，可对照合成画面。独立 MOV 母版保留成片外观，不能还原单独图层。
- **EDL**　使用工程帧率和非丢帧时码。支持 23.976、24、25、29.97 和 30 fps，最多 999 个可见镜头。源时码从文件零点换算，忽略内嵌时码。变速按 M2 写入，需复核混合帧率和变速镜头。
- **分轨**　`audio/` 包含完整混音及可用的 `sound.wav` 原声、`recording.wav` 分离音频、`music.wav` 配乐。各轨从零点对齐。分轨未合入全局音效、闪避和响度处理，直接叠加可能与混音不同。

## 预检与验证

```sh
cutflow handoff demo.cutflow --target jianying --dry-run --json
cutflow handoff demo.cutflow --target jianying -o . --height 1080 --progress --json
```

预检无需输出目录。核对 `result.originals`、`warnings` 和 `estimatedBytes`，确保 `blockers` 为空再执行。详见 [CLI 用法](cli.md#剪辑软件交接)。

开发验证可运行 `node --import tsx --test tests/handoff*.test.ts tests/jianying.test.ts`。构建后在 Mac 执行 `npm run test:handoff`，检查桌面端和 CLI 生成的文件。格式解析和文件核验通过后，实际交付前仍应在接收方的软件版本中试导入。
