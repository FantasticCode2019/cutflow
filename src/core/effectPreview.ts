import { checkAppliedEffects } from './effects'
import { frameClock } from './encoding'
import { proofPlan } from './proof'
import { compile, toOutput, validate } from './timeline'
import type { Operation, Project } from './types'

export const frameEffects = new Set(['color', 'grade', 'lut', 'blur', 'mosaic'])

// Check the same edit on preview and submit. Leave disabled/pending operations
// untouched in the editor and retain filter order when editing an existing row.
export function checkEffectDraft(project: Project, draft: Operation) {
  validate(draft, project)
  const edited = { ...draft, status: 'applied' as const }
  const operations = project.operations.some((o) => o.id === edited.id)
    ? project.operations.map((o) => (o.id === edited.id ? edited : o))
    : [...project.operations, edited]
  const target = { ...project, operations }
  const timeline = compile(target)
  checkAppliedEffects([edited], timeline)
  return { target, timeline }
}

export function effectFramePlan(project: Project, draft: Operation, sourceTime: number) {
  if (draft.kind !== 'effect' || !frameEffects.has(draft.effect ?? '') || !Number.isFinite(sourceTime))
    throw Error('当前效果无法预览单帧')
  const { target, timeline } = checkEffectDraft(project, draft)
  const effect = timeline.effects!.find((o) => o.id === draft.id)!
  const clock = frameClock(timeline.fps ?? 30)
  // Match composeEffects' inclusive start and exclusive end after cuts,
  // retiming and transitions. A valid subframe range can contain no frame.
  const first = clock.first(effect.start)
  const after = Math.min(clock.first(effect.end), clock.frame(timeline.duration))
  if (first >= after) throw Error('效果范围内不足一帧，请扩大时间范围')
  const current = Math.floor(toOutput(timeline, sourceTime) * clock.fps + 1e-7)
  const frame = Math.min(after - 1, Math.max(first, current))
  const range: [number, number] = [frame / clock.fps, Math.min(timeline.duration, (frame + 1) / clock.fps)]
  const { imageRange } = proofPlan(timeline, range)
  // Guards on retimed shots and filters with history can expand even a
  // one-frame request to the entire movie. Never start that work on typing.
  if (imageRange[1] - imageRange[0] > 12) throw Error('此帧需要较长的连续合成，请应用后在「合成预览」中查看')
  return { target, timeline, frame, range, imageRange, shifted: current !== frame }
}
