import { handoffTargets, handoffIds } from '../core/handoff'
import { parseArgs } from 'node:util'
import { invalid, text } from './io'

const change = 'out dry-run if-revision'
const encode = 'height fps codec quality hardware bitrate template if-revision'
const commands: Record<string, [string, string, string?]> = {
  schema: ['[step|task|creative|effect] [名称]', '查询命令、字段约束、单位、工程格式版本和示例'],
  review: [
    '<工程>',
    '审阅助手暂停的后续剪辑，--apply 才执行',
    'out if-revision apply proposal select digest',
  ],
  doctor: ['', '检查 FFmpeg、FFprobe、本地识别和已配置服务'],
  probe: ['<素材...>', '探测本地音视频和图片'],
  create: [
    '<新工程.cutflow> [素材...]',
    '创建工程，视频按顺序加入主轨',
    'name ratio fps library role dry-run',
  ],
  import: ['<工程> <素材...>', '追加素材，--library 只放入素材库', change + ' library role'],
  info: ['<工程>', '查看工程，--full 返回时间线、步骤和逐字稿', 'full'],
  edit: ['<工程>', '--command 中文指令 或 --steps JSON数组 / @文件 / -', change + ' steps command at'],
  undo: ['<工程>', '撤销上一次工程变更', change],
  settings: ['<工程>', '修改工程名称、比例、帧率或指定锁轨列表', change + ' name ratio fps locks'],
  'import-srt': ['<工程> <字幕.srt|vtt|->', '导入对应拼接原片的字幕', change],
  srt: ['<工程>', '导出成片字幕，--target 只导出对应译文', 'out target'],
  transcribe: ['<工程>', '识别原声并生成字幕', change + ' language scope start end allow-remote'],
  silence: ['<工程>', '本地检测和删除静音段', change],
  plan: [
    '<工程>',
    '--prompt 使用配置的 LLM 规划剪辑，--local 离线规划贴纸，--sticker 指定已有贴纸操作 ID',
    change + ' prompt at include-text allow-remote proposal local sticker',
  ],
  rough: ['<工程>', '--prompt 目标时长粗剪，--local 限本机', change + ' prompt local allow-remote proposal'],
  translate: ['<工程>', '--target 目标语言，翻译缺失字幕并保存', change + ' target layout allow-remote'],
  creative: [
    '<工程> <任务>',
    'find、index、shorts、reframe、tracking、grade、scenes、search、montage、beats、animation、speakers。默认只审阅，index 写本机索引缓存。',
    'out if-revision params apply allow-remote select',
  ],
  preflight: ['<工程>', '只读检查导出选区、素材、遮挡和字幕', encode + ' start end'],
  inspect: ['<成片...>', '只读检查黑场、长静音、冻结与音频峰值，按文件列出待复核项', 'intentional'],
  export: [
    '<工程>',
    '-o 新文件.mp4，可设 --start / --end 成片秒数，--inspect 检查成片，--segment-seconds 60 分段续算',
    'out ' + encode + ' start end inspect segment-seconds',
  ],
  batch: [
    '<工程>',
    '-o 已有目录，默认跳过贴纸，可用 --only @1,@2 选择画面，--inspect 检查成片',
    'out ' + encode + ' only inspect',
  ],
  handoff: [
    '<工程>',
    '--target 软件或专业格式，-o 已有目录，--dry-run 预览转换清单',
    'target out height dry-run if-revision',
  ],
  package: ['<工程>', '-o 已有目录，复制原片与可迁移工程', 'out scope'],
  recipe: ['<工程>', '-o 新文件.json，转换为 ffmpeg-skill 工程', 'out'],
  jobs: [
    '<submit|list|status|wait|cancel|retry|remove> [任务.json|-|编号]',
    '提交并管理可恢复的后台任务',
    'allow-remote workflow',
  ],
  workflow: [
    'run <流程.json|->',
    '顺序执行批量任务，--dry-run 检查清单和路径，加 --verify-edits 离线验证实际剪辑',
    'dry-run verify-edits allow-remote background',
  ],
  run: ['<任务.json|->', '按文件或标准输入执行一套剪辑任务', 'dry-run allow-remote'],
  tools: ['[工具ID]', '查看独立 FFmpeg 工具和参数定义'],
  effects: ['[效果ID]', '查看时间线效果参数'],
  templates: ['', '列出导出模板'],
  tool: ['<工具ID> [素材...]', '--params JSON，产生文件时 -o 指定已有目录', 'params out'],
  tts: ['', '--text 文案 -o 新文件.mp3，使用配置的语音合成服务', 'text voice out allow-remote'],
  post: ['', '--params JSON，向已配置的 JSON 服务发送请求', 'params allow-remote'],
  mcp: [
    '<list|call|serve> [工具名]',
    '调用外部工具，或用 serve --root 目录 启动本地 stdio 服务',
    'params allow-remote root allow-write allow-export',
  ],
}
export const example = {
  inputs: [{ path: 'a.mp4', in: 0, out: 5 }],
  steps: [
    { kind: 'cut', start: 1, end: 2 },
    { kind: 'caption', start: 2, end: 4, text: '你好', captionStyle: { size: 58, color: '#fff1bf' } },
  ],
  project: 'demo.cutflow',
  output: 'demo.mp4',
  export: { height: 720 },
}
const mixerExample = {
  kind: 'mixer',
  bus: 'music',
  gain: 0.8,
  keys: [
    { time: 0, gain: 1 },
    { time: 2, gain: 0.25 },
    { time: 4, gain: 1 },
  ],
}
const gradeExample = {
  kind: 'grade',
  clips: [1, 2],
  params: { temperature: 20, master50: 55, redSat: 10, mix: 85 },
}
const findExample = { query: '讲到登录时展示设置界面', kind: 'all', offset: 0, limit: 50 }
const indexExample = { assetId: '@1', part: 0, kind: 'speech' }
const trackingExample = {
  kind: 'tracking',
  clip: 1,
  target: 'mosaic',
  width: 25,
  height: 30,
  strength: 28,
  keys: [
    { time: 0, x: 25, y: 50 },
    { time: 2, x: 75, y: 50 },
  ],
}
const reframeExample = { kind: 'reframe', clip: 1, frame: { x: 35, y: 50 }, portrait: true }
const captionStyleExample = {
  kind: 'caption-style',
  id: '<字幕操作 ID>',
  scope: 'speaker',
  captionStyle: { font: 'serif', size: 58, backgroundOpacity: 55 },
}
export function usage(cmd?: string) {
  if (cmd && !Object.hasOwn(commands, cmd)) invalid('未知命令 ' + cmd)
  const rows = Object.entries(commands)
    .filter(([id]) => !cmd || cmd === id)
    .map(
      ([id, [args, label, options]]) =>
        '  cutflow ' +
        id +
        (args ? ' ' + args : ' ') +
        '\n    ' +
        label +
        (cmd && options
          ? '\n    ' +
            options
              .split(' ')
              .map((s) => '--' + s)
              .join(' ')
          : ''),
    )
  return [
    'Cutflow  ·  命令行剪辑',
    '',
    ...rows,
    ...(cmd === 'preflight' || cmd === 'inspect' || cmd === 'export' || cmd === 'batch'
      ? [
          '  cutflow preflight demo.cutflow --template shorts --start 0 --end 3 --json',
          '  cutflow export demo.cutflow -o clip.mp4 --template shorts --start 0 --end 3 --inspect --json',
          '  cutflow export demo.cutflow -o movie.mp4 --segment-seconds 60 --progress --json',
          '  cutflow inspect clip.mp4 other.mp4 --progress --json',
          `  cutflow inspect clip.mp4 --intentional '[{"kind":"black","start":0,"end":1.2}]' --json`,
          'preflight 检查 canExport 和 issues。inspect 查看 reports 和 reviewFiles，随导出执行时查看 inspection。',
          '--intentional 接受 JSON 数组、@文件或 -。从报告原样复制 black 或 silence 的起止秒，多文件时每项还需 file。',
        ]
      : []),
    ...(cmd === 'handoff'
      ? [
          '  cutflow handoff demo.cutflow --target jianying --dry-run --json',
          '  cutflow handoff demo.cutflow --target premiere -o . --height 1080 --progress --json',
          ...handoffIds.map(
            (id) => '  ' + id + ' · ' + handoffTargets[id].name + ' · ' + handoffTargets[id].hint,
          ),
          '只导出全片，帧率取自工程。交接时间线包含完整主轨原片，含已剪掉的内容。仅交付合成镜头可选 clips。',
        ]
      : []),
    ...(cmd === 'schema'
      ? [
          '  cutflow schema step --json',
          '  cutflow schema step overlay --json',
          '  cutflow schema effect transition --json',
          '  cutflow schema task transcribe --json',
          '  cutflow schema creative tracking --json',
          '先按类别查看 entries，再按名称获取 schema 和 example。参数查询无需工程或服务配置。',
        ]
      : []),
    ...(cmd === 'workflow'
      ? [
          '  cutflow workflow run 流程.json --dry-run --verify-edits --json --progress',
          '  cutflow workflow run - --dry-run --verify-edits --json',
          '支持 jobs 和 folder 模板。--verify-edits 仅允许本地 steps 或 task 为 edit 的步骤，不能与 --allow-remote、--background 同用。',
          '逐项读取原片、预演剪辑并检查导出范围，不写工程或渲染。checked 列出原片路径、剪辑后秒数和目标路径。',
        ]
      : []),
    ...(cmd === 'plan'
      ? [
          '  cutflow plan demo.cutflow --local --prompt "第 2 到 5 秒右上角放一个跳动的爱心" --proposal stickers.json',
          '  cutflow review demo.cutflow --proposal stickers.json --json',
          '  cutflow review demo.cutflow --proposal stickers.json --apply -o approved.cutflow',
        ]
      : []),
    ...(cmd === 'creative'
      ? [
          '',
          'find 离线检索工程台词和已缓存的镜头与台词，省略 query 浏览。可按 assetIds 及 kind（all、shot、speech）筛选。时间码为原片时间。',
          "  cutflow creative demo.cutflow find --params '" + JSON.stringify(findExample) + "' --json",
          '保存 result.params，按本页命中顺序删减或重排 picks。默认追加原片，可在参数顶层加 at 指定插入的成片秒数。',
          '  cutflow creative demo.cutflow find --params @chosen.json --apply -o picks.cutflow --json',
          'index 只写本机缓存，part 按原片每 300 秒分段，从 0 开始。远程语音识别会发送原片音频，shot 会发送原画缩略图与时间，均需 --allow-remote。',
          "  cutflow creative demo.cutflow index --params '" + JSON.stringify(indexExample) + "' --json",
          '本地匹配参考镜头，按主轨片段编号分别生成可编辑参数。审阅后传回 result.params 并加 --apply。',
          `  cutflow creative demo.cutflow grade --params '{"reference":1,"clips":[2,3]}' --json`,
          '智能跟踪会发送最多 8 张未经打码的原画缩略图和主体说明，需先审阅再离线应用。跟随贴纸传 target=sticker 和贴纸操作 id。',
          `  cutflow creative demo.cutflow tracking --params '{"clip":1,"target":"mosaic","subject":"人脸"}' --allow-remote --json`,
          '竖版智能构图会发送跟随主体和选中片段的低清原画，最多 8 张，未应用打码或其他效果。审阅后传回 result.params 即可离线应用。',
          '  cutflow creative demo.cutflow reframe --params \'{"clip":1,"subject":"演讲者"}\' --allow-remote --json',
          '长片拆短片会向已配置的模型发送可见的完整台词、时间和要求。先审阅 result.shorts。',
          '  cutflow creative demo.cutflow shorts --params \'{"count":3,"seconds":30,"prompt":"突出实操"}\' --allow-remote --json',
          '把 result.params 保存到 approved.json。按从 1 开始的编号离线追加方案。',
          '  cutflow creative demo.cutflow shorts --params @approved.json --select 1,3 --apply -o shorts.cutflow --json',
        ]
      : []),
    '',
    '通用选项  --json  --progress  --config <env 文件>  -h / --help  -v / --version',
    '剪辑修改默认写回 .cutflow。用 -o 另存，--dry-run 只预演。所有新文件均拒绝覆盖。',
    '结构化剪辑默认使用拼接原片秒数，clock="output" 使用当前成片秒数。',
    '访问网络服务需 --allow-remote，可能发送文本、图像或音频。预演期间的远程调用也可能计费。',
    '示例  cutflow edit demo.cutflow --command "剪掉开头 2 秒" --dry-run --json',
    '素材  --role main 加入主画面，broll 和 sticker 只加入素材库。batch --only @1,@3 可显式选中贴纸。',
    '改字幕样式  通过 info --full 取得字幕 ID，可选 single、speaker 或 all，captionStyle 设为 null 可重置。',
    '样式步骤  ' + JSON.stringify(captionStyleExample),
    '跟踪打码  ' +
      JSON.stringify(trackingExample) +
      '，time 是相对跟踪起点的成片秒，x/y 为画布中心百分比。可设 start/end 限定同片段成片范围。',
    '竖版构图  ' +
      JSON.stringify(reframeExample) +
      '，clip 从 1 开始，frame.keys 中 time 是原文件秒。frame 设为 null 可移除。',
    '专业调色  ' + JSON.stringify(gradeExample) + '，按片段替换同范围调色。用 effects grade 查看参数。',
    '混音步骤  ' + JSON.stringify(mixerExample),
    '逐轨混音支持 sound、recording 和 music。audio-shift 通过 id 和 seconds 调整分离音频的切入时间。',
    '任务  cutflow run job.json  ·  ' + JSON.stringify(example),
    '详细说明  https://github.com/FantasticCode2019/cutflow/blob/main/docs/cli.md',
  ].join('\n')
}
const booleans = new Set(
  'help version json progress dry-run verify-edits workflow background allow-write allow-export full library hardware inspect apply local include-text allow-remote'.split(
    ' ',
  ),
)
const common = 'json progress config help version'.split(' ')
const fields = [...new Set([...common, ...Object.values(commands).flatMap((v) => v[2]?.split(' ') ?? [])])]
const short: Record<string, string> = { out: 'o', help: 'h', version: 'v' }
export function schema() {
  return {
    protocol: 1,
    handoffTargets,
    common,
    commands: Object.entries(commands).map(([id, [args, description, spec]]) => ({
      id,
      args,
      description,
      options: (spec?.split(' ') ?? []).map((name) => ({
        name,
        type: booleans.has(name) ? 'boolean' : 'value',
      })),
    })),
    exitCodes: {
      0: 'OK',
      1: 'FAILED',
      2: 'USAGE',
      3: 'CONFLICT',
      4: 'REMOTE_DENIED',
      130: 'SIGINT',
      143: 'SIGTERM',
    },
    example,
    captionStyleExample,
    trackingExample,
    gradeExample,
    findExample,
    indexExample,
    reframeExample,
    mixerExample,
  }
}
export function parse(argv: string[]) {
  const options = Object.fromEntries(
    fields.map((name) => [
      name,
      {
        type: booleans.has(name) ? ('boolean' as const) : ('string' as const),
        ...(short[name] ? { short: short[name] } : {}),
      },
    ]),
  )
  const parsed = (() => {
    try {
      return parseArgs({ args: argv, options, allowPositionals: true, tokens: true })
    } catch (e) {
      invalid((e as Error).message)
    }
  })()
  const used = new Set<string>()
  for (const t of parsed.tokens)
    if (t.kind === 'option') {
      if (used.has(t.name)) invalid('请勿重复 --' + t.name)
      used.add(t.name)
    }
  const flags = parsed.values as Record<string, string | boolean | undefined>
  const args = parsed.positionals
  let cmd = args.shift()
  if (flags.version) cmd = 'version'
  if (cmd === 'help' || flags.help || (!cmd && !argv.length))
    return { command: 'help', help: usage(cmd === 'help' ? args[0] : cmd) }
  if (!cmd || (!Object.hasOwn(commands, cmd) && cmd !== 'version'))
    invalid('未知命令，运行 cutflow --help 查看用法')
  const supported = new Set([...common, ...(commands[cmd]?.[2]?.split(' ') ?? [])])
  for (const key of used) if (!supported.has(key)) invalid(cmd + ' 不支持 --' + key)
  const flag = (k: string) => flags[k] === true
  const optional = (k: string) => (flags[k] === undefined ? undefined : text(flags[k], '--' + k))
  const required = (k: string) => text(flags[k], '--' + k)
  const number = (k: string) => {
    const raw = optional(k)
    if (raw === undefined) return
    if (!Number.isFinite(Number(raw))) invalid('--' + k + ' 需要数字')
    return Number(raw)
  }
  const count = (min: number, max = min) => {
    if (args.length < min || args.length > max) invalid('请检查位置参数，运行 cutflow ' + cmd + ' --help')
  }
  return { command: cmd, args, flag, optional, required, number, count }
}
export type Args = Extract<ReturnType<typeof parse>, { args: string[] }>
