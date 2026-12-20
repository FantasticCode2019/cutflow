import { Workspace } from './workspace'
import { dirname, resolve, relative, sep } from 'node:path'
import type { Project } from '../core/types'
import { checkProject } from '../core/document'
import { remapAssetIds } from '../core/history'
import { resolveOutput } from '../desktop/media/output'
import { movie, renderSettings } from './delivery'
import { editProject } from './edit'
import { CliError, invalid, text, object, readJson, fresh, type Outputs } from './io'
import { addInputs, create, describe, importSrt, load, projectName, save, updated } from './projects'
import { jobKeys, outputPaths, taskStep, taskSteps, type JobSpec } from './pipeline'

export interface Execution {
  signal: AbortSignal
  out: Outputs
  remote: boolean
  dry: boolean
  voices?: { versions: Map<string, string>; record: (file: string, version: string) => Promise<void> }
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
  const base = file === '-' ? process.cwd() : dirname(resolve(file))
  return runItem(object(await readJson(file, ctx.signal, true), '任务', jobKeys), base, ctx, false)
}
export interface Resume {
  completed: number
  scope?: { root: string; version: string }
  restore: () => Promise<Project>
  checkpoint: (p: Project, n: number) => Promise<void>
}
export async function runItem(
  job: JobSpec,
  base: string,
  ctx: Execution,
  workflow: boolean,
  resume?: Resume,
) {
  const { signal, dry, progress, out } = ctx
  const { source, project, subtitles, renders } = outputPaths(job, base)
  if (!project && !renders.length && !dry) invalid('任务需指定 project 或 output')
  const files = [...(project ? [project] : []), ...renders.map((r) => r.file)]
  if (new Set(files).size !== files.length) invalid('任务输出重名')
  for (const file of files) await fresh(file)
  const workspace = resume?.scope ? await Workspace.open(resume.scope.root) : undefined
  if (workspace) {
    if (!source || workspace.root !== resume?.scope?.root) invalid('MCP 工作目录已变化')
    await workspace.media([source])
    for (const file of files) {
      const rel = relative(workspace.root, file).split(sep).join('/')
      if ((await workspace.output(rel)) !== file) invalid('输出路径已变化')
    }
  }
  const initial = source
    ? await load(source, signal, undefined, workspace)
    : create(projectName(project ?? renders[0]?.file ?? 'untitled.cutflow'))
  if (resume?.scope && resume.scope.version !== initial.version) invalid('工程已变更，请重新检查后再导出')
  const steps = taskSteps(job, workflow)
  let p: Project
  if (resume && resume.completed > 0) {
    p = await resume.restore()
    if (source?.toLowerCase().endsWith('.json')) {
      // Reimporting a recipe creates fresh IDs. Undo must refer to the
      // original assets in the checkpoint, before any appended inputs.
      const ids = new Map<string, string>()
      initial.project.assets = initial.project.assets.map((asset, index) => {
        const saved = p.assets[index]
        if (!saved || saved.path !== asset.path || saved.fingerprint !== asset.fingerprint)
          invalid('恢复快照与源工程素材不一致，请重新提交任务')
        ids.set(asset.id, saved.id)
        return saved
      })
      remapAssetIds(initial.project, ids)
    }
    progress('已恢复 ' + resume.completed + ' 个步骤')
  } else {
    p = settings(initial.project, job.name, job.ratio, job.fps)
    if (job.inputs !== undefined) p = await addInputs(p, job.inputs, base, signal)
    if (subtitles) p = await importSrt(p, subtitles, signal)
  }
  checkProject(p)
  for (let i = resume?.completed ?? 0; i < steps.length; i++) {
    signal.throwIfAborted()
    progress('步骤 ' + (i + 1) + ' / ' + steps.length + ' · ' + steps[i].task)
    try {
      p = await taskStep(p, steps[i], base, ctx)
    } catch (error) {
      if (error instanceof CliError && error.path && !error.path.startsWith('tasks[')) {
        const path = 'tasks[' + i + '].' + error.path
        error.message = error.message.includes(error.path)
          ? error.message.replace(error.path, path)
          : path + ' · ' + error.message
        error.path = path
      }
      throw error
    }
    checkProject(p)
    await resume?.checkpoint(p, i + 1)
  }
  if (job.steps !== undefined) p = editProject(p, job.steps)
  const next = updated(initial, p, 'CLI · 执行任务')
  for (const r of renders) {
    const { timeline, size, template, encoding, selection } = renderSettings(p, r.options)
    // Workflow inspection also checks the actual encoder frame clock without
    // allocating a renderer, staging a file or invoking the encoder.
    if (workflow && dry) resolveOutput(timeline, size, { ...template, encoding, selection })
  }
  if (!dry && project) await save(next, project, out, signal)
  const results = []
  if (!dry)
    for (const [index, r] of renders.entries()) {
      progress('导出 ' + (index + 1) + ' / ' + renders.length)
      results.push(
        await movie(p, r.file, r.options, out, signal, (v) => progress((index + v) / renders.length)),
      )
    }
  return {
    ...describe(next.project, dry),
    dryRun: dry,
    project,
    output: renders[0]?.file,
    rendered: results[0],
    ...(job.renders === undefined ? {} : { renders: results }),
  }
}
