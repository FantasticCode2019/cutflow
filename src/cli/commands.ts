import { resolve } from 'node:path'
import { isHandoffTarget, handoffIds, isMaster } from '../core/handoff'
import { frameSize, type Quality } from '../core/frameSize'
import { exportHandoff, reviewHandoff } from '../desktop/handoff'
import { cliFrames } from './frames'
import { effects } from '../core/effects'
import { templates } from '../core/delivery'
import { checkProject } from '../core/document'
import { skills, skillDefinition } from '../core/skills/catalog'
import { validateSkill } from '../core/skills/schema'
import { executeSkill } from '../desktop/skills/execute'
import { packageProject } from '../desktop/portable'
import { selectPackage } from '../core/packageScope'
import { validateTrackLocks, type TrackId } from '../core/trackLocks'
import { assist } from './assistant'
import { looksLikeStickerCommand } from '../core/stickerCommands'
import { propose, reviewProposal, selection } from './proposals'
import { creative } from './creative'
import { doctor, remote, speak } from './runtime'
import {
  addInputs,
  create,
  describe,
  describeAsset,
  importSrt,
  ingest,
  load,
  projectName,
  save,
  srt,
  updated,
} from './projects'
import { fileName, fresh, invalid, object, readJson, readText, text } from './io'
import { movie, preflight, recipe } from './delivery'
import { inspectMovies, inspectionTargets } from './inspection'
import { editProject, resolveAsset } from './edit'
import { runJob, settings, type Execution } from './run'
import { parameterCatalog } from './parameterCatalog'
import { schema, type Args } from './args'
import { reviewPlan } from '../core/planReview'
import { reconcileTurns } from '../core/assistantSession'

export async function execute(a: Args, ctx: Execution) {
  const { command: cmd, args, flag, number, optional, required, count } = a
  const { signal, out, dry, remote: allowed, progress } = ctx
  const [file, second] = args
  const params = async () => readJson(optional('params') ?? '{}', signal)
  switch (cmd) {
    case 'schema':
      count(0, 2)
      return args.length ? parameterCatalog(file, second) : { ...schema(), ...parameterCatalog() }
    case 'doctor':
      count(0)
      return doctor(signal)
    case 'probe':
      count(1, 1000)
      return (await ingest(args, signal)).map(describeAsset)
    case 'inspect': {
      count(1, 500)
      const marks = optional('intentional')
      return inspectMovies(inspectionTargets(args), signal, progress, {
        intentional: marks === undefined ? undefined : await readJson(marks, signal),
      })
    }
    case 'templates':
      count(0)
      return templates
    case 'effects':
    case 'tools': {
      count(0, 1)
      const db = cmd === 'tools' ? skills : effects
      if (file && !Object.hasOwn(db, file)) invalid('未找到 ' + file)
      return file ? db[file] : db
    }
    case 'tool': {
      count(1, 1001)
      const def = skillDefinition(file)
      if (def.output === 'analysis' && optional('out')) invalid('分析工具不写文件')
      const dir = def.output !== 'analysis' ? resolve(required('out')) : undefined
      return executeSkill(
        {
          tool: file,
          params: validateSkill(def, await params()),
          inputs: await ingest(args.slice(1), signal),
          signal,
        },
        dir,
      )
    }
    case 'run':
      count(1)
      return runJob(file, ctx)
    case 'tts': {
      count(0)
      const raw = required('text')
      return speak(
        raw === '-' ? await readText('-', signal, 65536) : raw,
        required('out'),
        allowed,
        signal,
        out,
        optional('voice'),
      )
    }
    case 'mcp':
    case 'post': {
      if (cmd === 'mcp') {
        if (file === 'list') {
          count(1)
          if (optional('params')) invalid('list 不接受 --params')
        } else if (file === 'call') {
          count(2)
          text(second, '工具名')
        } else invalid('请使用 mcp list 或 mcp call 工具名')
      } else {
        count(0)
        required('params')
      }
      return remote(cmd === 'post' ? 'json' : 'mcp', allowed, JSON.stringify(await params()), signal, second)
    }
  }
  if (['create', 'import'].includes(cmd)) count(cmd === 'create' ? 1 : 2, 1001)
  else count(['creative', 'import-srt'].includes(cmd) ? 2 : 1)
  const revision = number('if-revision')
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0))
    invalid('--if-revision 应为非负整数')
  if (cmd === 'create') await fresh(fileName(file, '.cutflow'))
  const doc =
    cmd === 'create'
      ? create(optional('name') ?? projectName(file))
      : await load(
          file,
          signal,
          revision,
          undefined,
          ['preflight', 'export', 'batch', 'handoff'].includes(cmd),
        )
  const p = doc.project
  const path = optional('out')
  switch (cmd) {
    case 'info':
      return { file: doc.source, ...describe(p, flag('full')), undo: doc.history.length }
    case 'preflight':
    case 'export':
    case 'batch': {
      const options = {
        height: number('height'),
        fps: number('fps'),
        codec: optional('codec'),
        quality: optional('quality'),
        hardware: flag('hardware'),
        bitrate: number('bitrate'),
        template: optional('template'),
        start: number('start'),
        end: number('end'),
      }
      if (cmd === 'preflight') return preflight(p, options)
      return movie(p, required('out'), options, out, signal, progress, {
        batch: cmd === 'batch',
        inspect: flag('inspect'),
        segmentSeconds: number('segment-seconds'),
        inputs: optional('only')
          ?.split(',')
          .map((v) => resolveAsset(p, v.trim()).id),
      })
    }
    case 'handoff': {
      const target = required('target')
      if (!isHandoffTarget(target)) invalid('--target 可用值为 ' + handoffIds.join('、'), 'target')
      const height = number('height') ?? 1080
      if (![720, 1080, 2160].includes(height)) invalid('--height 仅支持 720、1080 或 2160', 'height')
      const quality = height as Quality
      if (dry) return reviewHandoff(p, target, quality)
      const parent = required('out')
      const t = checkProject(p)
      const frames =
        target === 'stems'
          ? {}
          : await cliFrames(isMaster(target) ? t : { ...t, captions: [] }, frameSize(p, quality), signal)
      return exportHandoff(p, target, quality, parent, frames, progress, signal)
    }
    case 'recipe':
      return recipe(p, required('out'), out)
    case 'package': {
      const copy = selectPackage(p, optional('scope') ?? 'all')
      return { file: await packageProject(copy, resolve(required('out')), progress, signal) }
    }
    case 'srt': {
      const content = srt(p, optional('target'))
      const destination = fileName(required('out'), '.srt')
      await out.write(destination, content)
      return { file: destination, bytes: Buffer.byteLength(content) }
    }
  }
  const destination = resolve(path ?? file)
  if (cmd === 'review' && optional('proposal'))
    return reviewProposal(
      doc,
      required('proposal'),
      { select: optional('select'), digest: optional('digest'), apply: flag('apply'), output: path },
      ctx,
    )
  const select = optional('select')
  if (select && cmd === 'creative' && second !== 'shorts') invalid('创作任务中仅 shorts 支持 --select')
  if ((select && cmd !== 'creative') || optional('digest')) invalid('请指定 --proposal')
  if (optional('proposal') && (path || dry)) invalid('--proposal 不可与 -o、--dry-run 同时使用')
  const review = (cmd === 'creative' || cmd === 'review') && !flag('apply')
  if (!review || path) {
    fileName(destination, '.cutflow')
    if (path) await fresh(destination)
  }
  let next = p,
    result: unknown
  switch (cmd) {
    case 'create':
    case 'import':
      if (cmd === 'create') next = settings(next, optional('name'), optional('ratio'), number('fps'))
      if (args.length > 1)
        next = await addInputs(
          next,
          args.slice(1).map((path) => ({ path, library: flag('library'), role: optional('role') })),
          process.cwd(),
          signal,
        )
      break
    case 'settings': {
      if (!['name', 'ratio', 'fps', 'locks'].some((k) => optional(k) !== undefined)) invalid('请指定工程设置')
      next = settings(p, optional('name'), optional('ratio'), number('fps'))
      const locks = optional('locks')
      if (locks) {
        const tracks = locks === 'none' ? [] : locks.split(',')
        validateTrackLocks(tracks)
        next.trackLocks = tracks as TrackId[]
      }
      break
    }
    case 'edit': {
      const steps = optional('steps'),
        command = optional('command')
      if (!!steps === !!command || (steps && optional('at')))
        invalid('使用 --steps 或 --command，--at 仅适用于中文指令')
      if (command && looksLikeStickerCommand(command)) {
        next = await assist(
          p,
          'plan',
          { prompt: command, at: number('at') ?? 0, local: true },
          signal,
          false,
          progress,
        )
        break
      }
      next = editProject(
        p,
        steps ? await readJson(steps, signal) : [{ kind: 'command', text: command, at: number('at') ?? 0 }],
      )
      break
    }
    case 'import-srt':
      next = await importSrt(p, second, signal)
      break
    case 'review': {
      if (review && path) invalid('写入工程需要 --apply')
      const { operations, ...report } = reviewPlan(p)
      if (review) return { ...report, revision: p.revision, applied: false }
      if (report.conflict) throw Error(report.messages.join('。'))
      if (!report.rows.length) invalid('没有暂停的后续剪辑')
      next = {
        ...p,
        operations: operations.map((o) =>
          o.status === 'pending' ? { ...o, status: 'applied' as const } : o,
        ),
      }
      if (p.assistant)
        next.assistant = { ...p.assistant, turns: reconcileTurns(p.assistant.turns, next.operations) }
      result = report
      break
    }
    case 'creative': {
      if (review && path) invalid('写入工程需要 --apply')
      const data = object(await params(), '--params')
      if (select) {
        if (!Array.isArray(data.shorts) || data.shorts.length > 10)
          invalid('--select 需要包含最多 10 条推荐的已审阅短片 params')
        const chosen = selection(select, data.shorts.length)
        data.shorts = data.shorts.filter((_, i) => chosen.has(i + 1))
      }
      const r = await creative(p, second, data, signal, allowed, progress, review)
      if (review) return { applied: false, revision: p.revision, ...object(r.result, '创作方案') }
      if (!r.project) invalid('此任务没有可应用的修改')
      next = r.project
      result = r.result
      break
    }
    case 'undo':
      break
    default: {
      const input =
        cmd === 'plan'
          ? {
              prompt: required('prompt'),
              at: number('at') ?? 0,
              includeText: flag('include-text'),
              local: flag('local'),
              sticker: optional('sticker'),
            }
          : cmd === 'rough'
            ? { prompt: required('prompt'), local: flag('local') }
            : cmd === 'translate'
              ? { target: required('target'), layout: optional('layout') ?? 'source-first' }
              : cmd === 'transcribe'
                ? {
                    language: optional('language') ?? 'auto',
                    scope: optional('scope'),
                    start: number('start'),
                    end: number('end'),
                  }
                : {}
      if ((cmd === 'plan' || cmd === 'rough') && optional('proposal'))
        return propose(doc, cmd, input, required('proposal'), ctx)
      next = await assist(p, cmd, input, signal, allowed, progress)
    }
  }
  const change =
    cmd === 'create'
      ? { ...doc, project: { ...next, revision: 1 } }
      : updated(doc, next, 'CLI · ' + cmd, cmd === 'undo')
  if (
    cmd === 'settings' &&
    optional('locks') &&
    !['name', 'ratio', 'fps'].some((k) => optional(k) !== undefined)
  )
    change.history = doc.history
  checkProject(change.project)
  if (!dry) await save(change, destination, out, signal)
  return {
    file: destination,
    dryRun: dry,
    ...describe(change.project, dry),
    ...(result !== undefined ? { applied: true, report: result } : {}),
  }
}
