# Cutflow 代码架构

面向维护者，基线为 v0.12。此轮保留 Electron、React、TypeScript、FFmpeg 与 Whisper 的组合，不改工程格式、导出默认值、界面操作和离线边界。后续工作见[交付与需求选择清单](delivery-checklist.md)。

## 修改前先定位

| 要改的行为 | 首选入口 | 验证重点 |
| --- | --- | --- |
| 工程、指令、撤销、时间映射 | [core/document](../src/core/document.ts)、[core/history](../src/core/history.ts)、[core/timeline](../src/core/timeline.ts) | 旧工程读回、原片与成片时间互转、修改后可撤销 |
| UI 交互与人工接管 | [编辑器](../src/main.tsx)、[ui](../src/ui) | 暂停后拒绝迟到结果，切换工程隔离历史 |
| 草稿自动保存 | [useDraftBackup](../src/ui/useDraftBackup.ts)、[ProjectStore](../src/desktop/projectStore.ts) | 空闲 1.2 秒、连续编辑最长等待 5 秒触发写入，切换时清理计时器，恢复时保留草稿标识 |
| 窗口与系统能力 | [Bridge 类型](../src/core/bridge.ts)、[preload](../src/desktop/preload.ts)、[主进程](../src/desktop/main.ts) | 渲染进程只调用公开方法，主进程检查来源及参数。引入或修改通道要核对三处 |
| 输出画幅、帧率与码率 | [frameSize](../src/core/frameSize.ts)、[encoding](../src/core/encoding.ts) | 界面摘要、队列、工程交换与导出使用同一尺寸算法。帧率用精确分数计算 |
| 批量、预览缓存、后台队列 | [delivery](../src/desktop/delivery.ts)、[exportQueue](../src/desktop/exportQueue.ts) | 每项任务使用自己的输入快照，取消、重试、路径冲突及缓存命中 |
| 素材准备与渲染 | [media 兼容入口](../src/desktop/media.ts)、[实现目录](../src/desktop/media) | 见下方模块职责与回归命令 |

## 依赖方向

```mermaid
flowchart TD
  UI["编辑器 / React"] --> Core["core · 工程和剪辑规则"]
  UI -->|window.cutflow| Preload["preload · 受限接口"]
  Preload -->|IPC| Main["desktop/main · 窗口与任务"]
  Main --> Core
  Main --> Assets["assets · 探测和代理"]
  Main --> Delivery["直接导出 / 合成预览 / 批量 / 队列"]
  Delivery --> Render["render · 合成与写入目标"]
  Render --> Output["output · 输出参数和轨道校验"]
  Render --> Captions["captions · 字幕帧"]
  Render --> Encode["encode · 临时文件编码"]
  Encode --> Output
  Encode --> Mac["macEncoding · 硬件探测与回退"]
  Encode --> Runtime["runtime · FFmpeg / FFprobe 进程"]
  Assets --> Runtime
  Captions --> Runtime
  Render --> Runtime
```

- `core` 不加载 UI、React、Electron 或 Node 系统模块。工程与剪辑规则可以直接在 Node 测试中验证。画幅计算已从接口定义中移出，旧的 `bridge` 导出仍可使用。
- 界面和主进程都依赖核心规则，两边通过桥接通信。工程切换和手动保存仍由编辑器编排，自动保存由独立 Hook 处理。语音、助手和版本管理仍有部分状态集中在编辑器中。
- 原有 `media.ts` 继续导出 `binary`、`run`、`probe`、`prepare`、`filmstrip`、`detectSilence`、`render`。媒体内部直接依赖所需模块。静音区间检测与分析缓存编排在 [silence](../src/desktop/silence.ts) 中。

## 媒体处理的边界

| 文件 | 负责的决策 |
| --- | --- |
| [runtime.ts](../src/desktop/media/runtime.ts) | 解析工具路径、创建子进程、读取输出、传递取消，按本地输入规则构建参数 |
| [assets.ts](../src/desktop/media/assets.ts) | 探测素材、选择直放或代理、生成海报、缩略图和波形 |
| [format.ts](../src/desktop/media/format.ts) | 统一媒体流字段、时间格式、偶数尺寸、透明图片底色和混音采样率 |
| [output.ts](../src/desktop/media/output.ts) | 计算目标帧区间、时长和编码参数，按同一目标校验成片。单测无需启动 FFmpeg |
| [captions.ts](../src/desktop/media/captions.ts) | 把字幕和图形的 PNG 帧整理为稀疏时间序列。保持透明通道与帧时钟 |
| [render.ts](../src/desktop/media/render.ts) | 保护源文件，构造音画滤镜图，处理预览范围与最终文件替换，清理临时目录 |
| [encode.ts](../src/desktop/media/encode.ts) | 发起硬件或软件编码，保持重试进度单调，校验后只返回临时文件路径和实际编码器 |

**导出约束**　先校验时间线与尺寸，在目标目录所在卷创建临时文件。两个编码尝试使用不同文件，只有通过轨道校验、预览发布前检查和取消检查后才替换目标。硬件不可用时可以重试软件编码，用户取消不会触发重试。合成预览保留 CPU 路径。

## 回归入口

先按 [README](../README.md) 准备媒体工具和离线语音资源。命令在仓库根目录运行。

| 覆盖范围 | 命令 |
| --- | --- |
| 类型检查和构建 | `npm run build` |
| 快速检查运行时依赖和音画参数 | `node --import tsx --test tests/architecture.test.ts tests/mediaOutput.test.ts` |
| 自动化测试和真实媒体验证 | `npm test`、`npm run test:render` |
| 草稿、接管和重开 | `npm run test:recovery`、`npm run test:resume`、`npm run test:conversation` |
| 预览、排队与成片 | `npm run test:proof`、`npm run test:queue`、`npm run test:encoding` |

[架构测试](../tests/architecture.test.ts) 检查 esbuild 从编辑器、主进程、预加载和媒体入口解析到的运行时依赖。它检查分层和静态导入环，不检查纯类型依赖、未被入口引用的文件或运行时 IPC 数据。桌面回归与真实产物校验仍需单独执行。
