import { randomUUID } from 'node:crypto'
import { mkdtemp, open, rename, rm, stat, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { skillDefinition, skillInputs } from '../../core/skills/catalog'
import { inspectionSkills } from '../../core/skills/inspection'
import { motionSkills } from '../../core/skills/motion'
import { validateSkill, type SkillTask, type SkillResult } from '../../core/skills/schema'
import { probe } from '../media/assets'
import { mediaFingerprint } from '../projectMedia'
import { runMotion } from './motion'
import { runPicture, previewPicture } from './picture'
import { runInspection } from './inspection'

type Job = Omit<SkillTask, 'output'>
export async function executeSkill(job: Job, dir?: string, previewAt?: number): Promise<SkillResult> {
  const { tool, inputs, signal } = job
  const def = skillDefinition(tool)
  const params = validateSkill(def, job.params)
  skillInputs(tool, inputs)
  const work = Object.hasOwn(motionSkills, tool)
    ? runMotion
    : Object.hasOwn(inspectionSkills, tool)
      ? runInspection
      : runPicture
  const verifySources = async () => {
    signal.throwIfAborted()
    for (const a of inputs) {
      if (!a.fingerprint || a.fingerprint !== (await mediaFingerprint(a.path)))
        throw Error('原片已变更，请重新导入 ' + a.name)
      signal.throwIfAborted()
    }
  }
  await verifySources()
  if (def.output === 'analysis' || previewAt !== undefined) {
    const task = { ...job, params, output: '' }
    const result = previewAt === undefined ? await work(task) : await previewPicture(task, previewAt)
    await verifySources()
    return result
  }
  if (!dir) throw Error('请先选择保存位置')
  const ext = def.output === 'video' ? 'mp4' : def.output
  const folder = resolve(dir)
  const dest = join(folder, def.title + '-' + randomUUID().slice(0, 8) + '.' + ext)
  const stage = await mkdtemp(join(folder, '.cutflow-skill-'))
  const output = join(stage, 'result.' + ext)
  try {
    const result = await work({ ...job, params, output })
    signal.throwIfAborted()
    if (!(await stat(output)).size) throw Error('处理结果为空')
    if (def.output !== 'html') {
      const media = await probe(output, signal)
      if (media.kind !== 'video' || !!media.still !== (def.output === 'png'))
        throw Error('无法读取生成的画面')
    }
    await verifySources()
    // Never overwrite a source, completed export, or another tool's output.
    const handle = await open(dest, 'wx')
    try {
      await handle.close()
      signal.throwIfAborted()
      await rename(output, dest)
    } catch (error) {
      await unlink(dest).catch(() => {})
      throw error
    }
    return { ...result, file: dest }
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}
