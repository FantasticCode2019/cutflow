import { frameClock } from './encoding'
import { readGrade, type Grade } from './grade'
import { outputSpan } from './timeline'
import type { Operation, Project, Timeline } from './types'

export type GradeRange = { start: number; end: number }
export type GradeTarget = GradeRange & { id: string; existing?: Operation }

// Clip numbers in this module are zero-based indices in the visible edit.
// Stored effects always use the original source clock, including after trims.
export function gradeRanges(t: Timeline, indices: number[]): GradeRange[] {
  if (!indices.length || new Set(indices).size !== indices.length) throw Error('请选择不重复的主轨片段')
  return [...indices]
    .sort((a, b) => a - b)
    .map((i) => {
      const clip = t.clips[i]
      if (!Number.isSafeInteger(i) || !clip) throw Error('找不到调色片段，请核对主轨序号')
      return { start: clip.sourceStart, end: clip.sourceEnd }
    })
}

export function gradeFrames(t: Timeline, range: GradeRange) {
  if (
    !Number.isFinite(range.start) ||
    !Number.isFinite(range.end) ||
    range.start < 0 ||
    range.end > t.sourceDuration + 1e-7 ||
    range.start >= range.end
  )
    throw Error('请选择有效的调色范围')
  const clock = frameClock(t.fps ?? 30)
  const span = outputSpan(t, range.start, range.end)
  const first = clock.first(span.start)
  const last = Math.min(clock.frame(t.duration), clock.first(span.end)) - 1
  if (first > last) throw Error('该范围没有可调色的帧，请重新选择片段')
  return { first, last, middle: Math.floor((first + last) / 2), fps: clock.fps }
}

// Reopen the latest applied correction on the same interval. An explicit
// edit retains its own position, identity and enabled/disabled state.
export function gradeTargets(
  p: Project,
  t: Timeline,
  ranges: GradeRange[],
  explicit?: Operation,
): GradeTarget[] {
  if (p.trackLocks?.includes('effect')) throw Error('效果轨已锁定，请先解锁')
  if (!ranges.length) throw Error('请先选择调色范围')
  if (
    explicit &&
    (ranges.length !== 1 ||
      explicit.kind !== 'effect' ||
      explicit.effect !== 'grade' ||
      !p.operations.includes(explicit) ||
      explicit.start !== ranges[0].start ||
      explicit.end !== ranges[0].end)
  )
    throw Error('调色效果已改变，请重新选择')
  const grades = p.operations.filter(
    (o) => o.kind === 'effect' && o.effect === 'grade' && o.status === 'applied',
  )
  return ranges.map(({ start, end }) => {
    gradeFrames(t, { start, end })
    const existing =
      explicit ?? grades.findLast((o) => Math.abs(o.start - start) < 1e-8 && Math.abs(o.end - end) < 1e-8)
    return { start, end, existing, id: existing?.id ?? crypto.randomUUID() }
  })
}

// Bypass removes only these corrections, leaving every unrelated effect
// intact. One call produces one project snapshot for the whole selection.
export function gradeOperations(p: Project, targets: GradeTarget[], values: Grade[] | null, preview = false) {
  if (values && targets.length !== values.length) throw Error('调色参数和目标数量不一致')
  const pending = new Map<string, Operation | undefined>()
  for (const [i, { id, existing, start, end }] of targets.entries()) {
    if (pending.has(id)) throw Error('调色范围重复')
    const status = preview ? 'applied' : (existing?.status ?? 'applied')
    const op: Operation | undefined = values
      ? {
          ...existing,
          id,
          start,
          end,
          kind: 'effect',
          effect: 'grade',
          status,
          params: readGrade(values[i]),
        }
      : undefined
    if (op) delete op.autoPlan
    pending.set(id, op)
  }
  const operations: Operation[] = []
  for (const current of p.operations) {
    if (!pending.has(current.id)) operations.push(current)
    else {
      const next = pending.get(current.id)
      if (next) operations.push(next)
      pending.delete(current.id)
    }
  }
  const at = operations.findIndex((o) => o.status === 'pending')
  const additions = [...pending.values()].filter((o) => o !== undefined)
  operations.splice(at < 0 ? operations.length : at, 0, ...additions)
  return operations
}
