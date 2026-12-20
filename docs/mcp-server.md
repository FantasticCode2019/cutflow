# 通过 MCP 调用 Cutflow

外部客户端可以启动 Mac 包内的 `cutflow mcp serve`，通过标准输入输出读取、预演、另存和导出工程。桌面端设置里的 [MCP 客户端](ai-services.md) 则用于调用外部 HTTP 工具。两个入口相互独立。

建议在导出前调用 `cutflow_preflight`，在导出完成后调用 `cutflow_inspect`。两者仅在本机读取文件。预检需要工程引用的素材已在工作区内且可读取。目录外或缺失的引用会在载入阶段被拒绝。具体阈值和复核方法见[成片质检](quality.md)。

## 准备一个专用目录

先把已保存的工程和素材放在同一工作目录下。若素材散落在各处，用 `cutflow package demo.cutflow -o /已存在的目录 --scope current --json` 打包。将新生成的含 `project.cutflow` 和媒体的子目录作为下文的工作目录。

支持 stdio 的客户端可以参考以下配置。替换应用路径和工作目录，按客户端要求填写。不要附加 `--json` 或 `--progress`。

```json
{
  "mcpServers": {
    "cutflow": {
      "command": "/Applications/Cutflow.app/Contents/Resources/cutflow",
      "args": ["mcp", "serve", "--root", "/Users/me/Movies/CutflowDemo"]
    }
  }
}
```

目录必须已存在，不能是文件系统根目录。工具参数只使用该目录内的相对路径，例如 `project.cutflow`，不能包含 `..`。工程引用的素材及路径解析后的实际位置也必须在工作目录内。输出父目录需存在，使用新文件名。只授权可信目录，避免在运行时移动目录、替换链接或共享给不受信任的写入方。

## 按需要添加权限

启动时默认只读。将需要的选项分别加入 args 数组，重启服务。工具不会弹出桌面确认框，请在调用端为写入、导出及远程请求安排确认。

| 启动参数 | 工具 | 用途 |
| --- | --- | --- |
| 默认 | cutflow_preflight | 通过工程相对路径、revision 和可选导出 options 预检选区、素材、字幕及遮挡 |
| 默认 | cutflow_inspect | 只读扫描工作区内的 MP4 成片，返回秒级问题区间及 needsReview |
| 默认 | cutflow_schema | 查询本机版本支持的剪辑步骤、任务、创作能力和特效参数。无需打开工程 |
| 默认 | cutflow_info | 取得 revision、素材编号和工程摘要。可选 detail 为 true 时返回片段与操作，可能含台词 |
| 默认 | cutflow_preview | 用 [steps](cli-editing.md) 本地预演，返回前后摘要、变化、移除项及临时提案编号 |
| `--allow-write` | cutflow_create、cutflow_apply | 用 inputs 新建工程，或将预演通过的提案另存为新工程 |
| `--allow-export` | cutflow_export、cutflow_job_status、cutflow_job_cancel | 后台导出 MP4，按 id 查询或取消本会话提交的任务 |
| `--allow-remote` | cutflow_plan | 调用[已配置的剪辑模型](cli.md)生成临时提案，可能计费。每次必须再传 confirmRemote 为 true |

模型设置可用 `--config` 指定配置文件。请勿将密钥写入工程或工具参数。即使只用本地预演，外部客户端也可能把工具返回的素材名称、文字和时间线交给它自己的模型，请检查客户端设置。

## 查询参数和示例

`tools/list` 中的 `cutflow_preview` 列出可用的 `steps[].kind`。要了解某个操作的完整参数，调用 `cutflow_schema`。可以先查目录，也可以直接按名称查询。下面每行是一次调用的参数。

```jsonl
{"name":"cutflow_schema","arguments":{}}
{"name":"cutflow_schema","arguments":{"section":"step"}}
{"name":"cutflow_schema","arguments":{"section":"step","name":"overlay"}}
```

- `section` 可选 `step`（剪辑步骤）、`task`（任务）、`creative`（创作能力）、`effect`（特效）。省略 `name` 时，`structuredContent.entries` 返回对应目录，包含名称、标题和最低工程版本。
- 同时传入 `section` 和 `name` 可取得 `schema` 与 `example`。上例与 `cutflow schema step overlay --json` 的 `result` 一致。查询参数不会调用模型或执行任务。
- 只有 `step` 示例可以直接放进 `cutflow_preview` 的 `steps` 数组。以 `overlay` 为例，先用 `cutflow_info` 确认 `@2` 对应第二份素材、格式为 GIF，原片至少有 1.5 秒。根据实际素材调整示例的 `assetId` 和时间，再带上工程路径与最新 `revision` 预演。

参数不合法时，工具返回 `isError: true` 和文字提示。客户端也可读取 `structuredContent.error`。例如第二步指定 `layer.track` 为 9 时，返回 `{"code":"USAGE","path":"steps[1].layer.track","step":2}`。字段路径中的数组下标从 0 开始，步骤序号从 1 开始。修正参数后重新预演，失败的预演不会修改工程。

## 从预演到导出

以下每行是一次工具调用中的 name 和 arguments。请将示例版本和编号替换成实际返回值。预演例子删掉原片首秒。先查看返回的 changes 和时长，再决定是否另存。最后使用新工程自身的 revision 导出。

```jsonl
{"name":"cutflow_info","arguments":{"project":"project.cutflow"}}
{"name":"cutflow_preview","arguments":{"project":"project.cutflow","revision":3,"steps":[{"kind":"cut","start":0,"end":1}]}}
{"name":"cutflow_apply","arguments":{"proposal":"预演返回的编号","destination":"reviewed.cutflow"}}
{"name":"cutflow_info","arguments":{"project":"reviewed.cutflow"}}
{"name":"cutflow_export","arguments":{"project":"reviewed.cutflow","revision":4,"destination":"reviewed.mp4","options":{"height":720}}}
{"name":"cutflow_job_status","arguments":{"id":"导出返回的编号"}}
```

- 也可从 `cutflow_create` 开始，例如 `{"inputs":["media/0001.mp4"],"destination":"demo.cutflow"}`。生成模型提案时传 `{"project":"demo.cutflow","revision":1,"prompt":"剪掉开头 1 秒","confirmRemote":true}`。
- 同一进程保留最近 8 个临时提案。采纳后编号失效，若源工程已变化请重新预演。需要跨会话逐条修改时，请使用 [AI 提案文件](proposals.md)。
- 每个会话最多提交 100 个导出。断开连接后独立任务仍可运行，使用 `cutflow jobs wait 任务编号 --json` 或桌面导出队列跟进。详见[任务管理](automation.md)。

## 接入验证

服务使用 [MCP stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)，每行一条 UTF-8 JSON-RPC 消息，单条输入最多 2 MiB，同时最多处理 4 个工具请求。客户端完成[初始化](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)并发送 notifications/initialized 后，可通过 [tools/list 和 tools/call](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) 发现和调用工具。支持协商 2025-11-25、2025-06-18、2025-03-26。服务不监听网络端口，不提供通用 shell。

构建 CLI 后运行 `npm run test:mcp-server`，或用 CUTFLOW_CLI 指向 Mac 包内启动器。测试由本地进程进行协议交互，第三方客户端和真实模型需要按所选服务单独联调。
