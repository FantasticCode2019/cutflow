import { createHash } from 'node:crypto'
import { checkProject } from '../core/document'
import { readGrade, type Grade } from '../core/grade'
import { gradeFrames, gradeOperations, gradeRanges, gradeTargets } from '../core/gradeEdit'
import { matchGrade } from '../core/gradeMatch'
import { proposalSnapshot } from '../core/proposal'
import type { Project, Timeline } from '../core/types'
import { gradeFrame } from '../desktop/media/gradeFrame'
import { CliError, invalid } from './io'

export function gradeParams(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length)
    invalid('请至少提供一项调色参数')
  try {
    return readGrade(value)
  } catch (e) {
    invalid((e as Error).message)
  }
}

export function gradeIndices(t: Timeline, input: unknown): number[] {
  if (
    !Array.isArray(input) ||
    !input.length ||
    new Set(input).size !== input.length ||
    input.some((n) => !Number.isSafeInteger(n) || n < 1 || n > t.clips.length)
  )
    invalid('clips 需要有效且不重复的主轨片段编号，从 1 开始')
  return input.map((n) => n - 1).sort((a, b) => a - b)
}

export async function matchClips(
  p: Project,
  t: Timeline,
  data: Record<string, unknown>,
  signal: AbortSignal,
  progress: (s: string) => void,
  review: boolean,
) {
  const [ref] = gradeIndices(t, [data.reference])
  const indices = gradeIndices(t, data.clips)
  if (indices.includes(ref)) invalid('参考镜头不能同时作为调色目标')
  const clips = indices.map((i) => i + 1)
  const ranges = gradeRanges(t, indices)
  const targets = gradeTargets(p, t, ranges)
  const reference = ref + 1
  const refSpan = gradeFrames(t, gradeRanges(t, [ref])[0])
  const refFrame =
    data.referenceTime === undefined
      ? refSpan.middle
      : typeof data.referenceTime === 'number'
        ? Math.floor(data.referenceTime * refSpan.fps + 1e-7)
        : NaN
  if (!Number.isSafeInteger(refFrame) || refFrame < refSpan.first || refFrame > refSpan.last)
    invalid('referenceTime 应在参考片段的成片范围内')
  const referenceTime = refFrame / refSpan.fps
  const frames = ranges.map((range) => gradeFrames(t, range).middle)
  const source = createHash('sha256')
    .update(JSON.stringify([await proposalSnapshot(p), reference, refFrame, clips]))
    .digest('hex')
  const grades: Grade[] = []
  if (data.grades !== undefined || data.source !== undefined) {
    if (data.source !== source || JSON.stringify(data.clips) !== JSON.stringify(clips))
      throw new CliError('CONFLICT', '工程或调色目标发生变化，请重新匹配', 3)
    if (!Array.isArray(data.grades) || data.grades.length !== targets.length)
      invalid('请保留每个目标镜头的调色参数')
    for (const params of data.grades) grades.push(gradeParams(params))
  } else {
    if (!review) invalid('请先检查调色建议，再用 result.params 应用')
    progress('正在本地取样参考镜头')
    const sample = await gradeFrame(p, t, refFrame, signal)
    const base = { ...p, operations: gradeOperations(p, targets, null) }
    const dry = checkProject(base)
    for (const [i, frame] of frames.entries()) {
      progress('正在匹配片段 ' + clips[i] + ' · ' + (i + 1) + ' / ' + clips.length)
      const target = await gradeFrame(base, dry, frame, signal)
      grades.push(matchGrade(target, sample))
    }
  }
  const params = { reference, referenceTime, clips, grades, source }
  return {
    operations: gradeOperations(p, targets, grades),
    result: {
      params,
      targets: targets.map((target, i) => ({
        clip: clips[i],
        time: frames[i] / refSpan.fps,
        replaces: target.existing?.id,
      })),
      review: '按片段中间帧分别匹配参考镜头，请在不同画面检查颜色和曝光。可在 grades 中调整各片段参数。',
    },
  }
}
