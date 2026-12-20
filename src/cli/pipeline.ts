import { basename, dirname, resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import { blank, checkProject } from '../core/document'
import { expandJobs, folderVideos } from '../desktop/folderExpansion'
import { maxFileBytes } from '../desktop/projectStore'
import { checkTrackLocks } from '../core/trackLocks'
import type { Project } from '../core/types'
import { assistantFields, assist } from './assistant'
import { creative } from './creative'
import { editProject } from './edit'
import { exportOptions, exportKeys } from './delivery'
import { CliError, fileName, fresh, invalid, object, readJson, text, Outputs, stamp } from './io'
import { addInputs } from './projects'
import { speak } from './runtime'
import type { Execution } from './run'

export type JobSpec = Record<string, unknown>
export type Pipeline = {
  base: string
  items: JobSpec[]
  workflow: boolean
  scope?: { root: string; version: string }
}
export const jobKeys = [
  'source',
  'name',
  'fps',
  'ratio',
  'inputs',
  'subtitles',
  'tasks',
  'steps',
  'project',
  'output',
  'export',
  'renders',
]
export function outputPaths(job: JobSpec, base: string) {
  const path = (key: string) => (job[key] === undefined ? undefined : resolve(base, text(job[key], key)))
  const project = path('project'),
    output = path('output')
  if (project) fileName(project, '.cutflow')
  const renders: { file: string; options: JobSpec }[] = []
  if (job.export !== undefined && !output) invalid('指定 export 时还需提供 output')
  if (output)
    renders.push({ file: fileName(output, '.mp4'), options: object(job.export ?? {}, 'export', exportKeys) })
  if (job.renders !== undefined) {
    if (!Array.isArray(job.renders) || !job.renders.length || job.renders.length > 20)
      invalid('renders 需要 1 至 20 个输出')
    for (const row of job.renders) {
      const { file, ...options } = object(row, 'renders', ['file', ...exportKeys])
      renders.push({ file: fileName(resolve(base, text(file, 'file')), '.mp4'), options })
    }
  }
  return { project, renders, source: path('source'), subtitles: path('subtitles') }
}

export async function readPipeline(
  file: string,
  workflow: boolean,
  signal: AbortSignal,
  verifyEdits = false,
) {
  const base = file === '-' ? process.cwd() : dirname(resolve(file))
  const data = await readJson(file, signal, true)
  if (!workflow) return validatePipeline([data], base, false)
  const spec = object(data, '工作流', ['jobs', 'folder', 'template'])
  if (spec.jobs !== undefined) {
    if (spec.folder !== undefined || spec.template !== undefined) invalid('jobs 与 folder 模板请选择一种')
    return validatePipeline(spec.jobs, base, true, verifyEdits)
  }
  const dir = resolve(base, text(spec.folder, 'folder'))
  const template = object(spec.template, 'template', jobKeys)
  const files = await folderVideos(dir)
  if (!files.length || files.length > 500) invalid('工作流目录应含 1 至 500 个视频')
  let jobs: JobSpec[]
  try {
    jobs = expandJobs(template, dir, files)
  } catch (error) {
    invalid(error instanceof Error ? error.message : '无法展开工作流模板')
  }
  return validatePipeline(jobs, base, true, verifyEdits)
}

// A template can expand to hundreds of very similar items. Keep the original
// error and its exit code, including filesystem errors, when naming a row.
export function itemError(data: unknown, index: number, error: unknown): never {
  const job = data as JobSpec | null
  const first = Array.isArray(job?.inputs) ? job.inputs[0] : undefined
  const render = Array.isArray(job?.renders) ? job.renders[0]?.file : undefined
  const input = typeof first === 'string' ? first : first?.path
  const file = [input, job?.source, job?.project, job?.output, render].find(
    (v): v is string => typeof v === 'string' && !!v,
  )
  const e = error instanceof Error ? error : Error(String(error))
  e.message = '第 ' + (index + 1) + ' 项 · ' + (file ? basename(file) + ' · ' : '') + e.message
  throw e
}

export const outputKey = (file: string) =>
  process.platform === 'linux' ? file : file.normalize('NFC').toLowerCase()

export function validatePipeline(
  items: unknown,
  base: string,
  workflow: boolean,
  verifyEdits = false,
): Pipeline {
  if (!Array.isArray(items) || items.length < 1 || items.length > 500) invalid('请提供 1 至 500 个任务')
  if (Buffer.byteLength(JSON.stringify(items)) > maxFileBytes) invalid('展开后的工作流太大')
  const files = new Set<string>()
  const add = (file: string) => {
    const key = outputKey(file)
    if (files.has(key)) invalid('输出路径重复 · ' + file)
    files.add(key)
  }
  const validateJob = (data: unknown, index: number) => {
    const job = object(data, '任务 ' + (index + 1), jobKeys)
    const { project, renders } = outputPaths(job, base)
    if (!project && !renders.length) invalid('请指定 project、output 或 renders')
    if (project) add(project)
    const stub = blank()
    if (job.name !== undefined) stub.name = text(job.name, 'name')
    if (job.fps !== undefined) stub.fps = job.fps as number
    if (job.ratio !== undefined) stub.ratio = job.ratio as Project['ratio']
    try {
      checkProject(stub)
      for (const r of renders) exportOptions(stub, r.options)
    } catch (e) {
      const message = e instanceof Error ? e.message : '参数错误'
      invalid(verifyEdits ? message : '任务 ' + (index + 1) + ' · ' + message)
    }
    if (job.steps !== undefined && (!Array.isArray(job.steps) || !job.steps.length))
      invalid('steps 应为非空剪辑数组')
    for (const r of renders) add(r.file)
    for (const step of taskSteps(job, workflow, verifyEdits)) {
      if (step.task === 'tts') add(fileName(resolve(base, text(step.file, 'file')), '.mp3'))
    }
    return job
  }
  const jobs = items.map((data, index) => {
    try {
      return validateJob(data, index)
    } catch (error) {
      if (verifyEdits) itemError(data, index, error)
      throw error
    }
  })
  return { base, items: jobs, workflow }
}

export function taskSteps(job: JobSpec, workflow: boolean, verifyEdits = false): JobSpec[] {
  if (job.tasks === undefined) return []
  if (!Array.isArray(job.tasks) || job.tasks.length > 50) invalid('tasks 应为最多 50 项的数组')
  return job.tasks.map((item) => {
    const row = object(item, '步骤')
    const task = text(row.task, 'task')
    if (verifyEdits && task !== 'edit') invalid('--verify-edits 仅支持本地 edit 步骤，无法执行 ' + task)
    if (task === 'edit') {
      object(row, task, ['task', 'steps'])
      if (!Array.isArray(row.steps) || !row.steps.length) invalid('edit 需要剪辑步骤')
    } else if (task === 'creative') {
      object(row, task, ['task', 'kind', 'params'])
      const p = object(row.params, 'params')
      const kind = text(row.kind, 'kind')
      if (kind === 'grade') {
        if (
          typeof p.source !== 'string' ||
          !/^[0-9a-f]{64}$/.test(p.source) ||
          !Array.isArray(p.grades) ||
          !p.grades.length
        )
          invalid('请提供已审阅的镜头匹配参数')
        return row
      }
      if (kind === 'tracking') {
        if (
          typeof p.source !== 'string' ||
          !/^[0-9a-f]{64}$/.test(p.source) ||
          !Array.isArray(p.keys) ||
          !p.keys.length
        )
          invalid('请提供已审阅的跟踪参数')
        return row
      }
      if (kind === 'reframe') {
        if (typeof p.source !== 'string' || !/^[0-9a-f]{64}$/.test(p.source) || !p.frame)
          invalid('请提供已审阅的竖版构图参数')
        return row
      }
      const required = new Map([
        ['animation', 'layers'],
        ['shorts', 'shorts'],
        ['montage', 'ranges'],
        ['speakers', 'assignments'],
        ['beats', 'matches'],
      ]).get(kind)
      if (!required || !Array.isArray(p[required]))
        invalid('仅支持已审阅的动画、短片、蒙太奇、说话人或卡点参数')
      if (kind === 'shorts' && (typeof p.source !== 'string' || !/^[0-9a-f]{64}$/.test(p.source)))
        invalid('请提供已审阅短片参数中的 source')
    } else if (task === 'tts' && workflow) {
      object(row, task, ['task', 'file', 'text', 'voice'])
      if (text(row.text, 'text').length > 4096) invalid('配音文本最多 4096 字')
      text(row.file, 'file')
      if (row.voice !== undefined) text(row.voice, 'voice')
    } else {
      if (!Object.hasOwn(assistantFields, task)) invalid('未知的助手任务 ' + task)
      object(row, task, ['task', ...assistantFields[task as keyof typeof assistantFields]])
    }
    return row
  })
}

// TTS is an independent paid deliverable. Publish it once, then reference
// the real MP3 when probing and saving the project, never a staging path.
export async function taskStep(p: Project, row: JobSpec, base: string, ctx: Execution) {
  const { task, ...data } = row
  const { signal, remote, progress } = ctx
  let next: Project
  if (task === 'edit') next = editProject(p, data.steps)
  else if (task === 'creative') {
    const r = await creative(p, String(data.kind), object(data.params, 'params'), signal, false, progress)
    if (!r.project) throw Error('该创作步骤没有可应用的结果')
    next = r.project
  } else if (task === 'tts') {
    if (ctx.dry) invalid('请使用 workflow run --dry-run 检查配音流程')
    const file = resolve(base, text(data.file, 'file'))
    const version = ctx.voices?.versions.get(file)
    if (version) {
      await checkVoice(file, version)
      progress('复用已生成的配音')
    } else {
      const out = new Outputs(signal)
      try {
        await speak(text(data.text, 'text'), file, remote, signal, out, data.voice as string | undefined)
        const [voice] = await out.commit()
        // Finish recording the paid output even if cancellation arrived during publication.
        if (!voice?.version) throw Error('无法确认已生成配音')
        await ctx.voices?.record(file, voice.version)
      } finally {
        await out.clean()
      }
    }
    next = await addInputs(p, [file], base, signal)
  } else next = await assist(p, String(task), data, signal, remote, progress)
  if (p.trackLocks?.length)
    checkTrackLocks(new Set(p.trackLocks), p, checkProject(p), next, checkProject(next))
  return next
}

async function checkVoice(file: string, version: string) {
  if (!version || (await stamp(file)) !== version)
    throw new CliError('CONFLICT', '已生成的配音缺失或已变化 · ' + file, 3)
}

export async function preflight(
  pipeline: Pipeline,
  done: Set<number>,
  completedSteps: (index: number) => number,
  voices = new Map<number, Map<string, string>>(),
) {
  const paths: string[] = []
  for (const [i, job] of pipeline.items.entries()) {
    if (done.has(i)) continue
    const { project, renders } = outputPaths(job, pipeline.base)
    if (project) paths.push(project)
    paths.push(...renders.map((r) => r.file))
    for (const [index, step] of taskSteps(job, pipeline.workflow).entries()) {
      if (step.task !== 'tts') continue
      const file = resolve(pipeline.base, text(step.file, 'file'))
      const saved = voices.get(i)?.get(file)
      if (saved !== undefined) await checkVoice(file, saved)
      else if (index >= completedSteps(i)) paths.push(file)
    }
  }
  for (const path of paths) await fresh(path)
  for (const [i, job] of pipeline.items.entries()) {
    if (done.has(i)) continue
    const { source, subtitles } = outputPaths(job, pipeline.base)
    if (source && !/\.(cutflow|json)$/i.test(source)) invalid('工作流源工程扩展名无效')
    if (subtitles && !/\.(srt|vtt)$/i.test(subtitles)) invalid('字幕文件扩展名无效')
    for (const path of [source, subtitles])
      if (path && !(await stat(path)).isFile()) invalid('无效输入文件 ' + path)
    if (job.inputs !== undefined) {
      if (!Array.isArray(job.inputs) || !job.inputs.length) invalid('请提供素材路径数组')
      for (const raw of job.inputs) {
        const v = typeof raw === 'string' ? raw : object(raw, '素材', ['path', 'library', 'in', 'out']).path
        const file = resolve(pipeline.base, text(v, '素材路径'))
        if (!(await stat(file)).isFile()) invalid('无效输入文件 ' + file)
      }
    }
  }
  return paths
}
