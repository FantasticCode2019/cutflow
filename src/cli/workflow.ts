import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { readFile, readdir, unlink } from 'node:fs/promises'
import { atomicWrite, projectText } from '../desktop/projectStore'
import { CliError, Outputs, stamp } from './io'
import { load } from './projects'
import { runItem, type Execution, type Resume } from './run'
import { outputPaths, preflight, taskSteps, type Pipeline } from './pipeline'

type Receipt = { files: string[]; versions: string[]; duration: number; revision: number }
type Cursor = { steps: number; source?: string; subtitles?: string }
export type Update = (completed: number, stage: string, progress?: number) => void

export async function executePipeline(p: Pipeline, ctx: Execution, dir?: string, update?: Update) {
  const complete = new Map<number, Receipt>()
  const cursors = new Map<number, Cursor>()
  const voiceReceipts = new Map<number, Map<string, string>>()
  if (dir)
    for (const name of await readdir(dir)) {
      const match = /^(done|cursor|voices)-(\d+)\.json$/.exec(name)
      if (!match) continue
      const i = Number(match[2])
      if (!p.items[i]) throw Error('任务进度与快照不匹配')
      const record = JSON.parse(await readFile(join(dir, name), 'utf8'))
      if (match[1] === 'done') {
        const { files, versions } = record as Receipt
        for (const [n, file] of files.entries())
          if (!versions[n] || (await stamp(file)) !== versions[n])
            throw new CliError('CONFLICT', '已完成的文件缺失或已变化 · ' + file, 3)
        complete.set(i, record)
      } else if (match[1] === 'voices') voiceReceipts.set(i, new Map(record))
      else cursors.set(i, record)
    }
  const paths = await preflight(p, new Set(complete.keys()), (i) => cursors.get(i)?.steps ?? 0, voiceReceipts)
  if (ctx.dry) return { dryRun: true, items: p.items.length, targets: paths }
  const failures: { index: number; error: string }[] = []
  for (const [i, job] of p.items.entries()) {
    ctx.signal.throwIfAborted()
    if (complete.has(i)) continue
    const item = '任务 ' + (i + 1) + ' / ' + p.items.length
    let stage = item
    const progress = (v: string | number) => {
      if (typeof v === 'string') stage = item + ' · ' + v
      update?.(complete.size, stage, typeof v === 'number' ? v : undefined)
      ctx.progress(typeof v === 'string' ? stage : (i + v) / p.items.length)
    }
    progress('准备素材')
    const { project, renders, source, subtitles } = outputPaths(job, p.base)
    const out = new Outputs(ctx.signal)
    try {
      let resume: Resume | undefined
      let voices: Execution['voices']
      if (dir) {
        const versions = voiceReceipts.get(i) ?? new Map<string, string>()
        voices = {
          versions,
          record: async (file, version) => {
            versions.set(file, version)
            await atomicWrite(join(dir, 'voices-' + i + '.json'), JSON.stringify([...versions]))
          },
        }
        const current = cursors.get(i)
        const origin = {
          source: source ? await stamp(source) : undefined,
          subtitles: subtitles ? await stamp(subtitles) : undefined,
        }
        if (
          current &&
          (current.source !== origin.source ||
            current.subtitles !== origin.subtitles ||
            !Number.isInteger(current.steps) ||
            current.steps < 1 ||
            current.steps > taskSteps(job, p.workflow).length)
        )
          throw new CliError('CONFLICT', '源工程或字幕已变化，请重新提交任务', 3)
        const file = (n: number) => join(dir, 'item-' + i + '-' + n + '.cutflow')
        resume = {
          completed: current?.steps ?? 0,
          scope: p.scope,
          restore: async () => (await load(file(current!.steps), ctx.signal)).project,
          checkpoint: async (snapshot, steps) => {
            // Publish the cursor only after the corresponding full snapshot.
            await atomicWrite(file(steps), projectText(snapshot))
            await atomicWrite(join(dir, 'cursor-' + i + '.json'), JSON.stringify({ ...origin, steps }))
            if (steps > 1) await unlink(file(steps - 1)).catch(() => {})
          },
        }
      }
      const result = await runItem(job, p.base, { ...ctx, out, progress, voices }, p.workflow, resume)
      await out.commit()
      const files = [...(project ? [project] : []), ...renders.map((r) => r.file)]
      for (const step of taskSteps(job, p.workflow))
        if (step.task === 'tts') {
          const voice = result.assets.find((a) => a.path === resolve(p.base, step.file as string))
          if (voice) files.push(voice.path)
        }
      const receipt: Receipt = {
        files,
        versions: await Promise.all(files.map(async (f) => (await stamp(f))!)),
        duration: result.duration,
        revision: result.revision,
      }
      if (dir) await atomicWrite(join(dir, 'done-' + i + '.json'), JSON.stringify(receipt))
      complete.set(i, receipt)
      update?.(complete.size, item + ' · 已完成', 1)
    } catch (e) {
      ctx.signal.throwIfAborted()
      if (!p.workflow || (e instanceof CliError && e.exit === 4)) throw e
      failures.push({ index: i + 1, error: e instanceof Error ? e.message : '处理失败' })
      ctx.progress(item + ' · 失败')
    } finally {
      await out.clean()
    }
  }
  if (failures.length) {
    throw Error(
      failures.length +
        ' 项失败，已完成 ' +
        complete.size +
        ' 项。' +
        failures
          .slice(0, 8)
          .map((x) => '第 ' + x.index + ' 项 · ' + x.error)
          .join('。'),
    )
  }
  return {
    completed: complete.size,
    items: [...complete.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, v]) => ({ files: v.files, duration: v.duration, revision: v.revision })),
  }
}

export function manifestHash(pipeline: Pipeline) {
  const { base, items, workflow, scope } = pipeline
  return createHash('sha256').update(JSON.stringify({ base, items, workflow, scope })).digest('hex')
}
