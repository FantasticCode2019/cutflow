import type { Cue, Operation, Project, SourceRange, Timeline } from './types'
import { sourceSpans } from './sequence'
import { changesOrder } from './trackDrop'
import { compile, outputSpan, toOutput, toSource } from './timeline'
import { definition } from './effects'
import { layerDuration } from './stickers'
import { checkProject } from './document'

const epsilon = 1e-8
// Every retained block is a translation on the unedited clock. Consecutive
// selected clips move together, without splitting cues at their internal joins.
type Block = { from: number; until: number; at: number }
type Timed = { id: string; start: number; end: number }
export type Arrangement = { project: Project; time: number; splitText: boolean }
export type Insert = {
  sequence: string[]
  ranges: SourceRange[]
  operations: Operation[]
  transcript?: Cue[]
}

function fragments<T extends Timed>(blocks: Block[], item: T) {
  const pieces: { item: T; block: Block; from: number; until: number }[] = []
  for (const block of blocks) {
    const from = Math.max(block.from, item.start)
    const until = Math.min(block.until, item.end)
    if (until - from <= epsilon) continue
    const id = from <= item.start + epsilon ? item.id : crypto.randomUUID()
    const start = block.at + (from - block.from)
    const end = block.at + (until - block.from)
    pieces.push({ block, from, until, item: { ...item, id, start, end } })
  }
  return pieces
}

export function projectWide(op: Operation, t: Timeline) {
  const full = op.start <= epsilon && op.end >= t.sourceDuration - epsilon
  return (
    (op.kind === 'effect' && definition(op.effect).whole) ||
    (full && ((op.kind === 'music' && !op.detached) || op.effect === 'transition'))
  )
}

export function remap(p: Project, t: Timeline, blocks: Block[], duration: number) {
  const links = new Map<string, Map<Block, string>>()
  let splitText = false
  const transcript = p.transcript
    ?.flatMap((cue) => {
      const parts = fragments<Cue>(blocks, cue)
      if (parts.length > 1) splitText = true
      for (const part of parts)
        if (part.from > cue.start + epsilon || part.until < cue.end - epsilon) delete part.item.words
      links.set(cue.id, new Map(parts.map((piece) => [piece.block, piece.item.id])))
      return parts.map((piece) => piece.item)
    })
    .sort((a, b) => a.start - b.start)
  const operations: Operation[] = []
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  for (const op of p.operations) {
    if (op.kind === 'split') {
      // A boundary used for the rearrangement is now a structural join.
      // Interior split markers are still editable in the new position.
      const block = blocks.find((b) => op.start > b.from + epsilon && op.start < b.until - epsilon)
      if (block) {
        const start = block.at + (op.start - block.from)
        operations.push({ ...op, start, end: start })
      }
      continue
    }
    if (projectWide(op, t)) {
      operations.push({ ...op, start: 0, end: duration })
      continue
    }
    const parts = fragments(blocks, op)
    if (op.kind === 'caption' && parts.length > 1) splitText = true
    for (const { block, item, from, until } of parts) {
      if (op.tracking && from > op.start + epsilon)
        item.tracking = {
          ...op.tracking,
          offset: (op.tracking.offset ?? 0) + (from - op.start) / (op.tracking.speed ?? 1),
        }
      if (op.cueId) {
        const cueId = links.get(op.cueId)?.get(block)
        if (cueId) item.cueId = cueId
        else if (links.has(op.cueId)) delete item.cueId
      }
      if (op.kind === 'music' && op.detached) {
        // Removed footage still consumes file time. Never wrap a recording
        // back to its beginning as we would a repeating background track.
        const offset = (op.mediaOffset ?? 0) + (from - op.start)
        const remaining = assets.get(op.assetId!)!.duration - offset
        if (remaining <= epsilon) continue
        item.mediaOffset = offset
        item.end = Math.min(item.end, item.start + remaining)
      } else if (op.assetId && from > op.start + epsilon) {
        const media = assets.get(op.assetId)!
        const offset = Math.max(0, outputSpan(t, from, until).start - outputSpan(t, op.start, op.end).start)
        if (op.kind === 'music') item.mediaOffset = ((op.mediaOffset ?? 0) + offset) % media.duration
        else if (op.kind === 'overlay') {
          item.mediaOffset = (op.mediaOffset ?? 0) + offset
          if (item.mediaOffset >= layerDuration(media, op.layer) - epsilon) continue
        } else if (op.kind === 'effect') {
          const start = Number(op.params?.offset ?? 0) + offset
          if (start >= media.duration - epsilon) continue
          item.params = { ...op.params, offset: start }
        }
      }
      operations.push(item)
    }
  }
  return { transcript, operations, splitText }
}

function arrange(
  p: Project,
  t: Timeline,
  destination: number,
  edit: Insert | { start: number; end: number }[],
): Arrangement {
  const spans = sourceSpans(p)
  const ranges: SourceRange[] = []
  const sequence: string[] = []
  const blocks: Block[] = []
  const total = t.sourceDuration
  let duration = 0
  function source(from: number, until: number) {
    if (until - from <= epsilon) return
    blocks.push({ from, until, at: duration })
    for (const span of spans) {
      const first = Math.max(from, span.start)
      const last = Math.min(until, span.end)
      if (last - first <= epsilon) continue
      const range = { in: span.in + (first - span.start), out: span.in + (last - span.start) }
      sequence.push(span.asset.id)
      ranges.push(range)
      duration += range.out - range.in
    }
  }
  let target: number
  if (!Array.isArray(edit)) {
    source(0, destination)
    target = duration
    for (const [index, range] of edit.ranges.entries()) {
      sequence.push(edit.sequence[index])
      ranges.push(range)
      duration += range.out - range.in
    }
    source(destination, total)
  } else {
    const unselected = (from: number, until: number) => {
      for (const span of edit) {
        if (span.end <= from) continue
        if (span.start >= until) break
        source(from, Math.min(span.start, until))
        from = Math.max(from, span.end)
      }
      source(from, until)
    }
    unselected(0, destination)
    target = duration
    for (const span of edit) source(span.start, span.end)
    unselected(destination, total)
  }
  const { operations, transcript, splitText } = remap(p, t, blocks, duration)
  const project = { ...p, sequence, ranges, operations, transcript }
  if (!Array.isArray(edit)) {
    const shift = <T extends Timed>(item: T) => ({
      ...item,
      start: target + item.start,
      end: target + item.end,
    })
    for (const op of edit.operations) operations.push(shift(op))
    if (edit.transcript?.length)
      project.transcript = [...(transcript ?? []), ...edit.transcript.map(shift)].sort(
        (a, b) => a.start - b.start,
      )
  }
  const result = checkProject(project)
  return { project, time: toOutput(result, target), splitText }
}

function boundary(t: Timeline, index: number) {
  if (!Number.isInteger(index) || index < 0 || index > t.clips.length) throw Error('请选择有效的插入位置')
  return index === 0 ? 0 : (t.clips[index]?.sourceStart ?? t.sourceDuration)
}

// before is the destination gap in the ORIGINAL visible clip list.
export function moveClip(p: Project, from: number, before: number): Arrangement | null {
  return moveClips(p, [from], before)
}

export function moveClips(p: Project, indices: readonly number[], before: number): Arrangement | null {
  const t = compile(p)
  const sorted = [...new Set(indices)].sort((a, b) => a - b)
  if (!sorted.length || sorted.some((i) => !Number.isInteger(i) || !t.clips[i]))
    throw Error('请选择有效的视频片段')
  const destination = boundary(t, before)
  if (!changesOrder(sorted, before)) return null
  const spans: { start: number; end: number }[] = []
  for (const index of sorted) {
    const clip = t.clips[index]
    const previous = spans.at(-1)
    if (previous && Math.abs(previous.end - clip.sourceStart) <= epsilon) previous.end = clip.sourceEnd
    else spans.push({ start: clip.sourceStart, end: clip.sourceEnd })
  }
  return arrange(p, t, destination, spans)
}

export function insertClip(
  p: Project,
  id: string,
  where: { before: number } | { time: number },
): Arrangement {
  const asset = p.assets.find((a) => a.id === id)
  if (!asset || asset.kind !== 'video') throw Error('请从素材库选择视频或图片')
  const t = compile(p)
  const edit = { sequence: [id], ranges: [{ in: 0, out: asset.duration }], operations: [] }
  if ('before' in where) return arrange(p, t, boundary(t, where.before), edit)
  return insertSequence(p, t, where.time, edit)
}

export function insertSequence(p: Project, t: Timeline, time: number, edit: Insert): Arrangement {
  if (!Number.isFinite(time) || time < 0 || time > t.duration + epsilon) throw Error('请在成片时间范围内插入')
  if (t.transitions?.some((x) => time > x.start + epsilon && time < x.end - epsilon))
    throw Error('播放头位于交叠转场内，请拖动素材到切点或先停用转场')
  const at = time <= epsilon ? 0 : time >= t.duration - epsilon ? t.sourceDuration : toSource(t, time)
  return arrange(p, t, at, edit)
}
