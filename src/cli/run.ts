import { dirname, resolve } from 'node:path'
import type { Project } from '../core/types'
import { checkProject } from '../core/document'
import { exportKeys, movie, renderSettings } from './delivery'
import { editProject } from './edit'
import { assist, assistantFields } from './assistant'
import { invalid, text, object, readJson, fresh, fileName, type Outputs } from './io'
import { addInputs, create, describe, importSrt, load, projectName, save, updated } from './projects'

export interface Execution {
  signal: AbortSignal
  out: Outputs
  remote: boolean
  dry: boolean
  progress: (v: number | string) => void
}
export function settings(p: Project, name?: unknown, ratio?: unknown, fps?: unknown) {
  return {
    ...p,
    ...(name === undefined ? {} : { name: text(name, 'name') }),
    ...(ratio === undefined ? {} : { ratio: text(ratio, 'ratio') as Project['ratio'] }),
    ...(fps === undefined ? {} : { fps: fps as number }),
  }
}
export async function runJob(file: string, ctx: Execution) {
  const { signal, dry, progress, remote, out } = ctx
  const base = file === '-' ? process.cwd() : dirname(resolve(file))
  const job = object(await readJson(file, signal, true), '任务', [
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
  ])
  const path = (name: string) => (job[name] === undefined ? undefined : resolve(base, text(job[name], name)))
  const project = path('project'),
    output = path('output'),
    source = path('source'),
    subtitles = path('subtitles')
  if (!project && !output && !dry) invalid('任务需指定 project 或 output')
  if (project) await fresh(fileName(project, '.cutflow'))
  if (output) await fresh(fileName(output, '.mp4'))
  if (job.export !== undefined) {
    if (!output) invalid('指定 export 时还需提供 output')
    object(job.export, 'export', exportKeys)
  }
  const initial = source
    ? await load(source, signal)
    : create(projectName(project ?? output ?? 'untitled.cutflow'))
  let p = settings(initial.project, job.name, job.ratio, job.fps)
  if (job.inputs !== undefined) p = await addInputs(p, job.inputs, base, signal)
  if (subtitles) p = await importSrt(p, subtitles, signal)
  checkProject(p)
  if (job.tasks !== undefined) {
    if (!Array.isArray(job.tasks) || job.tasks.length > 50) invalid('tasks 应为最多 50 项的数组')
    for (const item of job.tasks) {
      const { task, ...data } = object(item, '助手任务')
      const action = text(task, 'task')
      if (!Object.hasOwn(assistantFields, action)) invalid('未知的助手任务 ' + action)
      p = await assist(p, action, data, signal, remote, progress)
    }
  }
  if (job.steps !== undefined) p = editProject(p, job.steps)
  const next = updated(initial, p, 'CLI · 执行任务')
  if (output) renderSettings(p, job.export ?? {})
  if (!dry && project) await save(next, project, out, signal)
  const rendered =
    output && !dry ? await movie(p, output, job.export ?? {}, out, signal, progress) : undefined
  return { ...describe(next.project, dry), dryRun: dry, project, output, rendered }
}
