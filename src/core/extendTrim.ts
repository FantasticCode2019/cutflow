import { checkProject } from './document'
import { editFps } from './editClock'
import type { TrimEdge } from './edgeTrim'
import { remap, type Arrangement } from './rearrange'
import { sourceSpans, type SourceSpan } from './sequence'
import { compile, toOutput, toSource, validateOutputCuts } from './timeline'
import type { Operation, Project, Timeline } from './types'

const eps = 1e-8
const near = (a: number, b: number) => Math.abs(a - b) < eps
const noHandle = () => Error('这侧没有足够的可恢复原片，请缩短调整量或改用另一侧')
const conflict = () => Error('调整会改变交叠转场，请先停用转场')

// Reveal only the requested interval. Several active cuts can cover the
// same frame. Disabled and pending instructions keep their original ranges.
function reveal(p: Project, start: number, end: number): Project {
  const operations: Operation[] = []
  for (const op of p.operations) {
    if (op.kind !== 'cut' || op.status !== 'applied' || op.end <= start + eps || op.start >= end - eps) {
      operations.push(op)
      continue
    }
    const left = op.start < start - eps
    if (left) operations.push({ ...op, end: start })
    if (op.end > end + eps) operations.push({ ...op, start: end, id: left ? crypto.randomUUID() : op.id })
  }
  return { ...p, operations }
}

// A ranged occurrence (scene insert, rearrangement, imported recipe) can
// have unused file handles beyond either end of the unedited sequence span.
function extendFile(
  p: Project,
  t: Timeline,
  spans: SourceSpan[],
  span: SourceSpan,
  left: boolean,
  seconds: number,
  speed: number,
) {
  const at = left ? span.start : span.end
  const available = left ? span.in : span.asset.duration - span.out
  const length = seconds * speed
  if (length > available + eps) throw noHandle()
  const ranges = spans.map((s) => ({ in: s.in, out: s.out }))
  const range = ranges[spans.indexOf(span)]
  if (left) range.in = Math.max(0, range.in - length)
  else range.out = Math.min(span.asset.duration, range.out + length)
  const { operations, transcript, splitText } = remap(
    p,
    t,
    [
      { from: 0, until: at, at: 0 },
      { from: at, until: t.sourceDuration, at: at + length },
    ],
    t.sourceDuration + length,
  )
  // Continue source-local gain, speed and paired audio over new material.
  // Media offsets and keyframes in overlays stay tied to their own files.
  for (const op of operations) {
    if (!(left ? near(op.start, at + length) : near(op.end, at))) continue
    if (op.detached) {
      const offset = (op.mediaOffset ?? 0) - (left ? length : 0)
      const audio = p.assets.find((a) => a.id === op.assetId)!
      if (offset < -eps || offset + op.end - op.start + length > audio.duration + 0.001)
        throw Error('分离音频没有足够素材，无法同步恢复')
      op.mediaOffset = Math.max(0, offset)
    } else if (!['volume', 'speed', 'zoom', 'reframe'].includes(op.kind)) continue
    if (left) op.start = at
    else op.end = at + length
  }
  return { project: { ...p, ranges, operations, transcript }, splitText }
}

function extend(p: Project, t: Timeline, index: number, edge: TrimEdge, seconds: number) {
  const clip = t.clips[index]
  if (!clip) throw Error('请重新选择片段')
  const left = edge === 'start'
  const spans = sourceSpans(p)
  const span = spans.find((s) => s.start <= clip.sourceStart + eps && s.end > clip.sourceStart + eps)!
  const pos = left ? clip.sourceStart : clip.sourceEnd
  const limit = left
    ? Math.max(t.clips[index - 1]?.sourceEnd ?? 0, span.start)
    : Math.min(t.clips[index + 1]?.sourceStart ?? t.sourceDuration, span.end)
  if (t.transitions?.some((tr) => tr.index === (left ? index : index + 1))) throw conflict()
  // Measure deleted material at its original edited speed. The hidden
  // interval may itself contain speed boundaries or overlapping cuts.
  let project = p,
    remaining = seconds
  if (Math.abs(pos - limit) > eps) {
    const all = compile({ ...p, operations: p.operations.filter((op) => op.kind === 'speed') })
    const origin = toOutput(all, pos)
    const available = Math.abs(origin - toOutput(all, limit))
    const amount = Math.min(available, seconds)
    const until = near(amount, available) ? limit : toSource(all, origin + (left ? -amount : amount))
    project = reveal(p, Math.min(pos, until), Math.max(pos, until))
    remaining -= amount
  }
  if (remaining <= eps) return { project, splitText: false }
  if (!near(limit, left ? span.start : span.end)) throw noHandle()
  const restored = compile(project)
  const boundaryClip = restored.clips.find((c) => near(left ? c.sourceStart : c.sourceEnd, limit))
  if (!boundaryClip) throw noHandle()
  return extendFile(project, restored, spans, span, left, remaining, boundaryClip.speed)
}

function roll(p: Project, t: Timeline, join: number, amount: number) {
  const a = t.clips[join - 1],
    b = t.clips[join]
  if (!a || !b) throw Error('请选择两个相邻片段之间的切点')
  if (!near(a.end, b.start)) throw conflict()
  const frame = 1 / editFps(t.fps)
  if (a.end - a.start + amount < frame - eps || b.end - b.start - amount < frame - eps)
    throw Error('切点两侧至少各留一帧')
  const spans = sourceSpans(p)
  const seam = spans.findIndex((span) => near(span.end, a.sourceEnd))
  if (near(a.sourceEnd, b.sourceStart) && a.assetId === b.assetId && near(a.out, b.in)) {
    // True split in one continuous recording. Move its boundary, not
    // its samples. A separate speed or gain boundary must stay intact.
    const at = a.sourceEnd
    const point = at + amount * a.speed
    if (
      p.operations.some(
        (o) =>
          o.status === 'applied' &&
          ['speed', 'volume', 'zoom', 'motion', 'reframe'].includes(o.kind) &&
          (near(o.start, at) || near(o.end, at)),
      )
    )
      throw Error('这里也是参数切点，请先合并或调整变速、音量或画面指令')
    const operations = p.operations.map((o) =>
      o.kind === 'split' && o.status === 'applied' && near(o.start, at)
        ? { ...o, start: point, end: point }
        : o,
    )
    let ranges = p.ranges
    if (seam !== -1) {
      ranges = spans.map((s) => ({ in: s.in, out: s.out }))
      ranges[seam].out = a.out + amount * a.speed
      ranges[seam + 1].in = ranges[seam].out
    }
    return { project: { ...p, operations, ranges }, splitText: false }
  }
  // Extend the receiving clip first, then remove the same number of
  // presentation seconds from its neighbour. Never publish either half.
  const forward = amount > 0
  const { project, splitText } = extend(
    p,
    t,
    forward ? join - 1 : join,
    forward ? 'end' : 'start',
    Math.abs(amount),
  )
  const expanded = compile(project)
  const start = a.end + amount
  const end = start + Math.abs(amount)
  const op: Operation = {
    id: crypto.randomUUID(),
    status: 'applied',
    kind: 'cut',
    start: toSource(expanded, start),
    end: toSource(expanded, end, 'left'),
  }
  validateOutputCuts(project, expanded, [{ start, end, op }])
  return { project: { ...project, operations: [...project.operations, op] }, splitText }
}

export type EdgeChange = { index: number; edge: TrimEdge; delta: number; roll: boolean }
export function changeEdge(p: Project, edit: EdgeChange): Arrangement {
  const { index, edge, delta } = edit
  const t = compile(p)
  if (!Number.isFinite(delta) || Math.abs(delta) < 1 / editFps(t.fps) - eps) throw Error('请至少调整一帧')
  if (!Number.isInteger(index) || !t.clips[index]) throw Error('请重新选择片段')
  const before = t.clips[index][edge]
  const left = edge === 'start'
  if (!edit.roll && (left ? delta > 0 : delta < 0)) throw Error('请从片段边缘向外恢复')
  const change = edit.roll
    ? roll(p, t, left ? index : index + 1, delta)
    : extend(p, t, index, edge, left ? -delta : delta)
  const result = checkProject(change.project)
  const growth = edit.roll ? 0 : Math.abs(delta)
  if (!near(result.duration, t.duration + growth)) throw conflict()
  const transitions = result.transitions ?? []
  if (
    (t.transitions?.length ?? 0) !== transitions.length ||
    t.transitions?.some((tr, i) => {
      const next = transitions[i]
      return (
        next.id !== tr.id ||
        !near(next.duration, tr.duration) ||
        !near(next.start, tr.start + (tr.start >= before - eps ? growth : 0))
      )
    })
  )
    throw conflict()
  return { ...change, time: Math.max(0, before + (edit.roll || !left ? delta : 0)) }
}
