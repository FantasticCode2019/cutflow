import { checkProject } from './document'
import { definition } from './effects'
import { moveClips, type Arrangement } from './rearrange'
import { compile, outputSpan, toSource } from './timeline'
import type { Operation, Project, Timeline } from './types'

const eps = 1e-8
export type TrackSelection = { clips: number[]; ids: string[] }
export type GroupMove = { before: number } | { seconds: number }
export const emptySelection: TrackSelection = { clips: [], ids: [] }

export function toggleSelection(items: TrackSelection, value: string | number): TrackSelection {
  const toggle = <T>(list: T[], item: T) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item]
  return typeof value === 'number'
    ? { ...items, clips: toggle(items.clips, value).sort((a, b) => a - b) }
    : { ...items, ids: toggle(items.ids, value) }
}

type Interval = { start: number; end: number }
export function shift(t: Timeline, span: Interval, delta: number) {
  const start = span.start + delta,
    end = span.end + delta
  if (start < -eps || end > t.duration + eps) throw Error('有选中内容超出成片范围，请调整目标时间')
  const a = toSource(t, start),
    b = toSource(t, end, 'left')
  const actual = outputSpan(t, a, b)
  if (b - a <= eps || Math.abs(actual.start - start) > eps || Math.abs(actual.end - end) > eps)
    throw Error('时间定位与转场冲突，请调整目标时间')
  return { start: a, end: b }
}

export function visible(t: Timeline, op: Operation) {
  const span = outputSpan(t, op.start, op.end)
  if (span.duration <= eps) throw Error('有项目已被剪掉，请重新选择')
  if (op.kind === 'overlay') return t.overlays?.find((c) => c.id === op.id) ?? span
  if (op.kind === 'effect') return t.effects?.find((c) => c.id === op.id) ?? span
  return span
}

// Reordering the video already remaps the material within it. An explicitly
// selected cue outside those shots travels by the first shot's displacement.
// Cue-only moves instead use an exact offset on the presentation clock.
export function moveSelection(p: Project, selection: TrackSelection, move: GroupMove): Arrangement | null {
  const t = compile(p)
  const ids = new Set(selection.ids)
  const clips = new Set(selection.clips)
  const selected = p.operations.filter((op) => ids.has(op.id))
  if (selected.length !== ids.size || selected.some((op) => op.status !== 'applied'))
    throw Error('请重新选择有效的内容')
  if (!clips.size && !ids.size) throw Error('请先选择要移动的内容')
  const byGap = 'before' in move
  if (Boolean(clips.size) !== byGap) throw Error('主轨片段只能移动到切点')
  const anchored = (op: Operation) => {
    let touched = false
    for (const [i, c] of t.clips.entries()) {
      if (c.sourceStart >= op.end - eps) break
      if (c.sourceEnd <= op.start + eps) continue
      if (!clips.has(i)) return false
      touched = true
    }
    return touched
  }
  const independent = selected.filter((op) => {
    if (anchored(op)) return false
    if (op.detached) throw Error('分离音频跟随原片移动，请同时选择对应的视频片段')
    if (
      !['music', 'caption', 'overlay', 'fade', 'effect'].includes(op.kind) ||
      op.effect === 'transition' ||
      (op.kind === 'effect' && definition(op.effect).whole)
    )
      throw Error('全片效果、转场与片段参数跟随主轨移动，请改选视频片段')
    return true
  })
  const editing = new Set(independent.map((op) => op.id))
  const links = new Set(
    independent
      .filter((op) => op.kind === 'caption')
      .map((op) => op.cueId)
      .filter(Boolean),
  )
  const standaloneCues = p.transcript?.filter((c) => links.has(c.id))
  // Temporarily detach explicitly moving overlays so intermediate
  // positions never cause a false collision on a locked or occupied lane.
  const base: Project = independent.length
    ? {
        ...p,
        operations: p.operations.filter((o) => !editing.has(o.id)),
        transcript: p.transcript?.filter((c) => !links.has(c.id)),
      }
    : p
  const moved = byGap ? moveClips(base, selection.clips, move.before) : undefined
  if (moved === null) return null
  const delta = 'seconds' in move ? move.seconds : moved!.time - t.clips[Math.min(...selection.clips)].start
  if (!Number.isFinite(delta)) throw Error('请输入有效的移动时间')
  if (!moved && Math.abs(delta) < eps) return null
  if (!independent.length) return moved!
  const target = moved?.project ?? base
  const after = moved ? compile(target) : t
  const replacements = new Map<string, Operation>()
  let time = after.duration
  for (const op of independent) {
    const span = visible(t, op)
    time = Math.min(time, span.start + delta)
    replacements.set(op.id, { ...op, ...shift(after, span, delta) })
  }
  // Without a video rearrangement retain the exact operation order, which
  // defines precedence for overlapping effects and the assistant's history.
  const operations = moved
    ? [...target.operations, ...replacements.values()]
    : p.operations.map((o) => replacements.get(o.id) ?? o)
  const transcript = standaloneCues?.length
    ? [
        ...(target.transcript ?? []),
        ...standaloneCues.map((c) => ({
          ...c,
          words: undefined,
          ...shift(after, outputSpan(t, c.start, c.end), delta),
        })),
      ].sort((a, b) => a.start - b.start)
    : target.transcript
  const project = { ...target, operations, transcript }
  const final = checkProject(project)
  // The caption lane is single-height. Don't bury another visible line.
  for (const cue of final.captions) {
    if (!editing.has(cue.id)) continue
    if (final.captions.some((b) => !editing.has(b.id) && cue.start < b.end - eps && cue.end > b.start + eps))
      throw Error('移动后字幕会重叠，请调整目标时间')
  }
  return { project, time: moved?.time ?? time, splitText: !!moved?.splitText }
}
