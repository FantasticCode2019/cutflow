# Cutflow 代码架构

本轮在 v0.12 基础上完成 A01 至 A04，沿用 Electron、React、TypeScript、FFmpeg 与 Whisper。工程格式、导出默认值和离线边界保持兼容。后续工作见[交付与需求选择清单](delivery-checklist.md)。

## 修改前先定位

| 要改的行为 | 首选入口 | 验证重点 |
| --- | --- | --- |
| 工程、指令、撤销、时间映射 | [core/document](../src/core/document.ts)、[core/history](../src/core/history.ts)、[core/timeline](../src/core/timeline.ts) | 旧工程读回、原片与成片时间互转、修改后可撤销 |
| 命令行与自动化 | [CLI 入口](../src/cli/main.ts)、[命令分发](../src/cli/commands.ts)、[任务文件](../src/cli/run.ts) | JSON 协议、版本冲突、退出码、桌面端互通和无窗口渲染 |
| UI 交互与人工接管 | [编辑器](../src/main.tsx)、[ui](../src/ui) | 暂停后拒绝迟到结果，切换工程隔离历史 |
| 草稿自动保存 | [useDraftBackup](../src/ui/useDraftBackup.ts)、[ProjectStore](../src/desktop/projectStore.ts) | 空闲 1.2 秒、连续编辑最长等待 5 秒触发写入，切换时清理计时器，恢复时保留草稿标识 |
| 进程通信与窗口 | [Bridge](../src/core/bridge.ts)、[ipc](../src/desktop/ipc)、[主进程入口](../src/desktop/main.ts) | 接口清单、参数与响应、窗口来源、重复或遗漏注册 |
| 输出画幅、帧率与码率 | [frameSize](../src/core/frameSize.ts)、[encoding](../src/core/encoding.ts) | 界面摘要、队列、工程交换与导出使用同一尺寸算法。帧率用精确分数计算 |
| 批量、预览缓存、后台队列 | [delivery](../src/desktop/delivery.ts)、[exportQueue](../src/desktop/exportQueue.ts) | 每项任务使用自己的输入快照，取消、重试、路径冲突及缓存命中 |
| FFmpeg 工具 | [参数定义与能力](../src/core/skills)、[面板](../src/ui/SkillPanel.tsx)、[IPC](../src/desktop/ipc/skills.ts)、[处理与文件发布](../src/desktop/skills) | 渲染进程仅传工具名、素材 ID、字段和可选预览时间。主进程复核参数、指纹与输出，导入新素材后通过工程历史记录撤销 |
| 工程转换检查 | [转换器](../src/core/interchange.ts)、[指令归类](../src/core/recipeAudit.ts)、[转换清单](../src/ui/RecipeReview.tsx) | 预检查和实际写入共用转换器。带 SRT 的可编辑工程先模拟重新导入，转换前复核源文件 |
| 模型和外部工具 | [智能任务](../src/desktop/aiTasks.ts)、[连接](../src/desktop/connections.ts)、[外部协议](../src/desktop/externalTools.ts)、[IPC](../src/desktop/ipc/services.ts) | 仅主进程解密请求密钥，模型只拟定参数。用户单独批准调用，工具输出仅展示 |
| 逐字稿与多语字幕 | [独立译文](../src/core/subtitleLibrary.ts)、[字词时间](../src/core/wordTiming.ts)、[口误剪辑](../src/core/wordCuts.ts)、[跨素材分组](../src/core/speakerReview.ts) | 时间对齐和编号先校验，无法一一匹配时保留待核对内容 |
| 创作与剪辑审阅 | [创作规则](../src/core/creative.ts)、[索引与节拍](../src/desktop/creativeMedia.ts)、[审阅](../src/core/planReview.ts) | 先生成候选，再用本地时间线和轨道锁校验，确认后写入 |
| 帧率和流畅播放 | [帧时钟](../src/core/editClock.ts)、[运行时代理切换](../src/ui/usePlaybackQuality.ts) | 成片时间和编辑帧率共用一个时钟。流畅代理只用于预览 |
| 素材准备与渲染 | [media 兼容入口](../src/desktop/media.ts)、[实现目录](../src/desktop/media) | 见下方模块职责与回归命令 |

## 依赖方向

```mermaid
flowchart TD
  UI["编辑器 / React"] --> Core["core · 工程和剪辑规则"]
  UI -->|window.cutflow| Preload["preload · 受限接口"]
  Preload -->|IPC| Router["ipc/router · 来源、校验与路由"]
  Main["desktop/main · 窗口与退出"] --> Router
  Router --> Handlers["应用 / 素材 / 工程 / 助手 / 交付"]
  CLI["CLI · 参数、标准输入与文件"] --> Core
  CLI --> Render
  CLI --> AI
  Handlers --> Core
  Handlers --> AI["剪辑模型、语音与经确认的 API / MCP 调用"]
  Handlers --> Jobs["DesktopJobs · 取消与进度"]
  Handlers --> Registry["AssetRegistry · 素材和本地地址"]
  Registry --> Assets["assets · 探测和代理"]
  Handlers --> Delivery["直接导出 / 合成预览 / 批量 / 队列"]
  Delivery --> Render["render · 合成与写入目标"]
  Render --> Graph["renderGraph · 主轨、叠加、混音和时间窗"]
  Render --> Captions["captions · 字幕帧"]
  Render --> Encode["encode · 编码和校验"]
  Encode --> Output["output · 输出参数和轨道校验"]
  Encode --> Mac["macEncoding · 硬件探测与回退"]
  Encode --> Runtime["runtime · FFmpeg / FFprobe"]
  Assets --> Runtime
  Captions --> Runtime
  Runtime --> Children["childProcesses · 等待进程和管道关闭"]
```

`core` 不加载 UI、React、Electron 或 Node 系统模块。编辑器与主进程共享剪辑规则。原有 [media.ts](../src/desktop/media.ts) 仍导出媒体工具，内部实现直接依赖所需模块。

[CLI](cli.md) 直接调用核心规则和桌面端的文件、媒体与服务模块，独立管理配置和信号。无窗口渲染用原生 Canvas 调用与预览共享的字幕、图形绘制函数。架构测试限制 CLI 对 UI 的依赖。[工程写入模块](../src/desktop/projectWrites.ts) 使用 `.cli.lock` 协调桌面和 CLI 写入，替换前复查原文件。IPC 传递打开时的版本，冲突时可保留独立草稿后重载。

[工作流](../src/cli/pipeline.ts) 将清单展开为剪辑任务。[后台进程](../src/cli/jobs.ts) 按步骤保存检查点，桌面队列通过 [IPC](../src/desktop/ipc/automation.ts) 和 CLI 共用[任务状态](../src/desktop/automation.ts)。[本地 MCP 服务](mcp-server.md) 在单独进程里约束工作目录、工具权限和临时提案，复用相同的编辑、工程和导出实现。

## A01 · 增加通信接口

1. 在 [Bridge](../src/core/bridge.ts) 定义方法，在 [channels](../src/desktop/ipc/channels.ts) 为请求、单向消息或订阅指定唯一通道。预加载通过 [client](../src/desktop/ipc/client.ts) 生成白名单。拖入的 `File` 只在预加载中转换成本地路径。
2. 在 [validation](../src/desktop/ipc/validation.ts) 补充参数、返回值或事件检查。这里只验证通信数据的结构。完整工程规则由 `checkProject` 验证，素材引用由主进程按照已登记的 ID 还原。
3. 在 [ipc](../src/desktop/ipc) 下选择 `application`、`media`、`projects`、`assistant` 或 `delivery` 注册处理器。[router](../src/desktop/ipc/router.ts) 在绑定前检查通道和注册完整性，只接收当前窗口主框架且地址完全匹配的请求和单向消息。
4. 在 [ipc.test.ts](../tests/ipc.test.ts) 增加合法与非法样例，运行类型检查和对应的桌面流程。

## A02 · 编辑器状态

| 操作 | 模块与约束 |
| --- | --- |
| 打开、保存、恢复和撤销 | [useProjectFiles](../src/ui/useProjectFiles.ts) 管导入、最近工程和素材事件。[useEditorProject](../src/ui/useEditorProject.ts) 管当前快照和保存状态。按请求编号和快照身份忽略迟到结果，避免两个工程恰好有相同修订号时串写。 |
| 修改与定位 | [editorHistory](../src/core/editorHistory.ts) 维护最多 80 条内存历史。[useEditorPlayback](../src/ui/useEditorPlayback.ts) 单独处理原片对比、选区和播放头。撤销重排时优先匹配原素材和素材内时间。同一素材多次覆盖该帧时，选择最靠近原拼接位置的一次。 |
| 助手暂停与恢复 | [useAssistantSession](../src/ui/useAssistantSession.ts) 管会话，[useAssistantActivity](../src/ui/useAssistantActivity.ts) 管执行与取消，[useAssistantCommands](../src/ui/useAssistantCommands.ts) 管指令流程。会话随工程保存，撤销剪辑不会倒退对话。 |

### 时间线拖动与叠加预览

[Tracks](../src/ui/Tracks.tsx) 在一次屏幕刷新内只调度一次拖动更新，始终保留最新的指针位置和 Alt 状态。松手时立即应用最终位置并取消待执行的回调，吸附到相同时间时跳过重复定位。

Apple Silicon Mac 上，[layerSources](../src/core/layerPlayback.ts) 按素材和素材内时间确定能否共用画面。只有完整落在同一段正常速度、无交叠转场且未单独裁切视频时钟的叠加片段可以跟随主轨。其余叠加片段只有素材、起止时间和入点全部相同才共用一路。每条订阅直接指向拥有视频元素的轨道。

[PreviewFrames](../src/ui/previewFrames.ts) 按需监听新帧和暂停定位完成事件。[LayerCanvas](../src/ui/LayerCanvas.tsx) 将原始画面绘制到各自的二维画布，位置、旋转、关键帧和手势仍由每层独立处理。绘制失败或画布上下文丢失时，该层恢复独立静音播放。最后一个订阅者离开时移除回调。静态图片、音频和 FFmpeg 导出沿用原路径。

## A03 · 任务、素材和退出

- [DesktopJobs](../src/desktop/jobs.ts) 按通道跟踪当前任务。新任务替换同类旧任务，过期回调无法发布进度或清除新任务。[ExportQueue](../src/desktop/exportQueue.ts) 单独持有后台导出快照。
- [openProject](../src/desktop/openProject.ts) 把查找原片、导入、校验和 ID 重映射放进同一次请求。[AssetRegistry](../src/desktop/assetRegistry.ts) 在取消或校验失败时只撤销该批新素材及对应的预览地址。成功后缩略图和波形继续生成，释放素材时一并取消。
- 关闭最后一个窗口和应用菜单退出共用一次清理。先停止接收请求，取消活动任务，等待在途请求（包括保存）、队列和素材工作结束，再回收遗留的探测进程。[childProcesses](../src/desktop/childProcesses.ts) 跟踪 FFmpeg、FFprobe 和 Whisper，等待进程及管道关闭。强制结束进程仍需依靠草稿恢复。

## A04 · 媒体处理的边界

| 文件 | 负责的决策 |
| --- | --- |
| [runtime.ts](../src/desktop/media/runtime.ts) | 解析工具路径、创建子进程、读取输出、传递取消，按本地输入规则构建参数 |
| [assets.ts](../src/desktop/media/assets.ts) | 探测素材、选择直放或代理、生成海报、缩略图和波形 |
| [format.ts](../src/desktop/media/format.ts) | 统一媒体流字段、时间格式、偶数尺寸、透明图片底色和混音采样率 |
| [output.ts](../src/desktop/media/output.ts) | 计算目标帧区间、时长和编码参数，按同一目标校验成片。单测无需启动 FFmpeg |
| [captions.ts](../src/desktop/media/captions.ts) | 把字幕和图形的 PNG 帧整理为稀疏时间序列。保持透明通道与帧时钟 |
| [render.ts](../src/desktop/media/render.ts) | 保护源文件，编排滤镜、字幕和编码，替换最终文件，清理临时目录 |
| [renderGraph.ts](../src/desktop/media/renderGraph.ts) | 分配输入编号，统一边界检查。叠加、转场和字幕处理完成后按帧与采样裁取预览范围 |
| [mainTrack.ts](../src/desktop/media/mainTrack.ts) | 组织主轨片段、变速、静帧和交叠转场，通过注入的函数取得已核实的原片起读点 |
| [videoGraph.ts](../src/desktop/media/videoGraph.ts) | 画面适配、关键帧叠加及字幕与图形清单 |
| [audioGraph.ts](../src/desktop/media/audioGraph.ts) | 原声、分离音轨与循环配乐的裁剪、变速、延迟和混音 |
| [encode.ts](../src/desktop/media/encode.ts) | 发起硬件或软件编码，保持重试进度单调，校验后只返回临时文件路径和实际编码器 |

**导出约束**　先校验时间线与尺寸，在目标目录所在卷创建临时文件。两个编码尝试使用不同文件，只有通过轨道校验、预览发布前检查和取消检查后才替换目标。硬件不可用时可以重试软件编码，用户取消不会触发重试。合成预览保留 CPU 路径。

## 回归入口

先按 [README](../README.md) 准备媒体工具和离线语音资源。命令在仓库根目录运行。

| 覆盖范围 | 命令 |
| --- | --- |
| 类型检查和构建 | `npm run build` |
| 快速检查运行时依赖和音画参数 | `node --import tsx --test tests/architecture.test.ts tests/mediaOutput.test.ts` |
| 通信与编辑状态 | `node --import tsx --test tests/ipc.test.ts tests/editorHistory.test.ts` |
| 并发、素材和进程回收 | `node --import tsx --test tests/jobs.test.ts tests/assetRegistry.test.ts tests/childProcesses.test.ts` |
| 轨道滤镜与真实合成 | `node --import tsx --test tests/renderGraph.test.ts` |
| 自动化测试和真实媒体验证 | `npm test`、`npm run test:render` |
| 草稿、接管和重开 | `npm run test:recovery`、`npm run test:resume`、`npm run test:conversation` |
| 导出中关闭窗口与退出应用 | `npm run test:shutdown`，检查旧成片和临时目录 |
| 多轨画面与播放时钟 | `node --import tsx --test tests/layerPlayback.test.ts`、`npm run test:layer-playback`（Apple Silicon Mac） |
| 后台导出恢复 | `desktop/exportRecovery.ts`、`queuedBatch.ts` 管理快照和已完成文件，`npm run test:queue-recovery` |
| 时间线 | `core/groupEditing.ts`、`trackLocks.ts`、`extendTrim.ts` 校验变更，`npm run test:timeline-tools` |
| 选区 | `core/exportRange.ts` 计算输出帧边界，`tests/exportRange.test.ts` 对照全片 |
| 模型、缓存和诊断 | `desktop/ipc/preferences.ts` 调用主进程配置和检查服务，`npm run test:settings-center` |
| 独立媒体播放 | `desktop/streams.ts` 限制预读，`ui/TrackMedia.tsx` 按可见范围绘制，`npm run test:mac-performance -- --independent` |
| 预览、排队与成片 | `npm run test:proof`、`npm run test:queue`、`npm run test:encoding` |

[架构测试](../tests/architecture.test.ts) 检查 esbuild 从编辑器、主进程、预加载和媒体入口解析到的运行时依赖。它检查分层和静态导入环，不检查纯类型依赖、未被入口引用的文件或运行时 IPC 数据。桌面回归与真实产物校验仍需单独执行。

### 本轮对照结果

以 `5008160` 为重构前基线。在同一台 Apple Silicon Mac、同一 FFmpeg 构建上，为两段 160 × 90 视频加入 0.8 倍速、0.4 秒交叠转场、带关键帧的画中画、动画字幕及配乐。编译后时间线长 1.85 秒。对照重构前后的流信息、解码 RGB 帧和双声道 PCM 数据，以下四组逐一相同。

| 输出 | 解码帧数 | 每声道采样数 |
| --- | ---: | ---: |
| 软件 H.264，59.94 fps | 111 | 88,800 |
| 软件 HEVC，23.976 fps | 44 | 88,800 |
| CPU 全片预览，30 fps | 56 | 88,800 |
| CPU 选区预览，第 24 至 36 帧，右端不含 | 12 | 19,200 |

另用 `npm run test:render -- --full` 从十分钟素材的第 587 秒起取 4 秒，叠加四轨并输出 3840 × 2160。H.264 与 HEVC 各验证一次软件编码和一次 VideoToolbox 编码，四份文件均解码成功，120 帧，音频 4.000 秒、视频 4.004 秒。以上对照仅适用于本次样例。不同机器、FFmpeg 版本和硬件编码器的输出可能有差异。
