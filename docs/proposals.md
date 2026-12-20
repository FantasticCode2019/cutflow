# 先审阅，再采纳剪辑提案

已有一个保存好的 `.cutflow` 工程时，给 `plan` 或 `rough` 加上 `--proposal`，即可把本次建议保存为新的 JSON 文件。生成和审阅都不会修改工程，也不会继续桌面端暂停的任务。只有采纳所选步骤才会产生一次工程编辑。

## 生成提案

下面两种方法任选一种。第一种使用已配置的语言模型。指令、播放位置和时间线摘要会发送到模型服务，只有加上 `--include-text` 才附带逐字稿节选。

```sh
cutflow plan demo.cutflow --prompt "开头两秒音量减半，第三秒加标题「抵达」" \
  --allow-remote --proposal plan.json --json
```

第二种使用本地粗剪，适用于已有逐字稿或已配置本地语音识别的工程。去掉 `--local` 时，若需调用远程语音识别或模型，仍需明确添加 `--allow-remote`。粗剪时的远程识别默认仅发送成片保留的主轨原声，详见[转录范围](transcription-scope.md)。

```sh
cutflow rough demo.cutflow --prompt "剪辑成 30 秒的产品介绍，加字幕" \
  --local --proposal rough.json --json
```

提案必须使用尚未存在的 `.json` 文件名。生成时不能同时指定 `-o` 或 `--dry-run`。没有可采纳的更改时不会生成空提案。不带 `--proposal` 的 `plan` 和 `rough` 仍沿用直接编辑工程的行为。

## 离线审阅和采纳

查看全部建议，随后按实际返回的编号筛选。以下示例假设提案有两步，只采纳第一步。

```sh
cutflow review demo.cutflow --proposal plan.json --json
cutflow review demo.cutflow --proposal plan.json --select 1 --json
cutflow review demo.cutflow --proposal plan.json --select 1 --apply -o approved.cutflow --json
cutflow undo approved.cutflow
```

- `result.before` 和 `result.after` 给出选中步骤生效前后的时长、片段数、字幕数、逐字稿行数、画幅和指令数。未传 `--apply` 时 `applied` 为 `false`，工程版本不变。
- `result.steps` 的 `index` 从 1 开始，`selected` 表示当前选择。每项可以是画幅变更、整份新增逐字稿或单条指令。指令的 `op.start` 和 `op.end` 按拼接原片的秒数计算，包含已剪去的部分。
- `--select 1,3,5-7` 支持单个编号和闭区间，按提案中的原顺序执行。省略时全选。重复、倒序、越界或空选择都会报错。依赖逐字稿的字幕、依赖配乐的自动压低以及依赖切点的转场均会重新校验，缺少依赖时不会自动增加步骤。
- `--apply` 不加 `-o` 会更新原工程。加 `-o` 会写入新的 `.cutflow`，原文件保留。所有选中步骤合并成一次编辑，沿用工程的撤销历史和容量限制。省略 `--proposal` 的 `review` 仍审阅桌面端暂停的剪辑。
- 审阅、采纳和撤销无需模型或远程服务。仍需能访问原工程和素材。

## 自动化审批

审批程序应独立保存经核对的 `result.digest`、`result.baseRevision` 和选中编号。重放时从可信审批记录读取它们，避免从待执行文件里重新获取摘要。下面的 shell 变量需由调用方提供。

```sh
cutflow review demo.cutflow --proposal plan.json --apply \
  --if-revision "$BASE_REVISION" --digest "$APPROVED_DIGEST" --select "$APPROVED_STEPS" --json
```

摘要是对整个提案内容计算的 SHA-256，采用规范化的 JSON 键顺序，不包含摘要自身。它不证明作者身份，也不包含用户后续的选择。只校验文件内的摘要可以发现意外修改，能同时重写提案及摘要的人仍可替换提案。传入独立保存的 `--digest` 可拒绝这种替换。摘要不符、原工程文件被替换或版本发生变化时，CLI 返回 `CONFLICT` 和退出码 3。请重新生成并审阅。

提案绑定生成时的工程路径、磁盘版本、素材顺序、路径和采样指纹，以及剪辑内容、锁轨和已保存方案。即使复制出的工程版本号相同，也需重新生成。文件不打包媒体，可能含有提示词、字幕、逐字稿和说话人信息，请按原素材的隐私要求保存。单个文件最大 16 MB。

## 在 Mac 客户端审阅

1. 打开提案对应的原工程，在「剪辑助手」标题旁选择「审阅剪辑提案」，加载 JSON 文件。展开「核对原提案摘要」可与审批记录比对。
2. 按需勾选步骤。点击指令定位到当前画面，用铅笔修改字幕、时间、数值或效果。「还原编辑」可放弃本次修改。修改只保留在当前审阅窗口，原提案文件及其摘要不变。
3. 点击指令后选择「试听当前剪辑」或「试听勾选效果」。两边各自按成片时间映射，带上切点前后的上下文，默认最多合成 12 秒。未定位具体指令时从片头开始。点击播放器试听画面和混音，也可切到全片。点击「返回审阅」保留勾选与修改，试听不请求模型。
4. 点击「采纳所选步骤」，检查时间线和预览。可整批撤销或重做，确认后再保存工程。取消审阅会放弃未采纳的选择和修改。

客户端校验当前打开的工程版本与编辑状态。若其他程序在此期间改写了磁盘文件，保存时由工程冲突处理流程拦截。若需原样执行已批准的建议，请使用固定摘要和步骤编号的 CLI 命令。

## 回归测试

```sh
node --import tsx --test tests/cliProposals.test.ts
npm run build
node scripts/proposal-review.mjs
```

单元测试使用模拟模型和本地示例素材。桌面测试在临时目录中运行独立的 CLI 与 Electron，依次检查审阅、选择、定位、编辑、过期拒绝、撤销重做以及客户端保存后由 CLI 再次读取。
