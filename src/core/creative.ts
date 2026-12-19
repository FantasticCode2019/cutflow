import { checkProject } from './document'
import { graphicStyles } from './graphics'
import { sourceSpans } from './sequence'
import { compile, outputSpan, toSource } from './timeline'
import type { Asset, Operation, Project, Timeline } from './types'

export type Shot = { start: number; end: number; text: string }
export type KeyFrame = { start: number; end: number; time: number; pixels: Uint8Array }
export type IndexedWindow = { token: string; shots: Shot[] }
export type FrameWindow = { token: string; frames: KeyFrame[] }
export type Handoff = { id: number; at: number; nearby: number[] }
export type BeatMove = { id: number; beat: number }
export type StoryLayer = Shot & { style: string }
export const keyWidth = 320,
  keyHeight = 180
export const storyStyles = Object.keys(graphicStyles).filter(
  (style) => !['countdown', 'progress'].includes(style),
)
const eps = 1e-7
function invalid(): never {
  throw Error('模型结果与当前素材不匹配，未修改工程。请重新生成')
}
function rows(result: unknown, key: string, limit: number) {
  if (!result || typeof result !== 'object') invalid()
  const value = (result as Record<string, unknown>)[key]
  if (!Array.isArray(value) || value.length > limit) invalid()
  return value as unknown[]
}
const item = (entry: unknown) => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid()
  return entry as Record<string, unknown>
}
function safeText(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || value.includes('\0')) invalid()
  return value.trim()
}
export function descriptions(result: unknown, frames: KeyFrame[], first: number): Shot[] {
  const entries = rows(result, 'descriptions', frames.length).map(item)
  if (entries.length !== frames.length) invalid()
  return frames.map(({ start, end }, i) => ({
    start,
    end,
    text: safeText(entries.find((r) => r.id === first + i)?.text),
  }))
}
export function indexes(result: unknown, size: number) {
  const ids = rows(result, 'ids', size)
  if (
    !ids.every(
      (id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && id <= size,
    ) ||
    new Set(ids).size !== ids.length
  )
    invalid()
  return ids.map((id) => id - 1)
}
export function layers(result: unknown, duration: number): StoryLayer[] {
  const plan = rows(result, 'layers', 50)
  if (!plan.length) throw Error('没有可用的图文，请调整脚本')
  return plan.map((row) => {
    const { start, end, text, style } = item(row)
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !(start >= 0 && end - start >= 0.1 && end <= duration + eps) ||
      typeof style !== 'string' ||
      !storyStyles.includes(style)
    )
      invalid()
    return { start, end, text: safeText(text), style }
  })
}
export function animate(p: Project, selected: StoryLayer[]) {
  const t = compile(p)
  const effects = layers({ layers: selected }, t.duration).map(({ start, end, style, text }): Operation => {
    const begin = toSource(t, start)
    const until = toSource(t, end, 'left')
    const span = outputSpan(t, begin, until)
    if (until <= begin || Math.abs(span.start - start) > eps || Math.abs(span.end - end) > eps)
      throw Error('图文边界与交叠转场冲突，请调整图文时间')
    return {
      id: crypto.randomUUID(),
      kind: 'effect',
      effect: 'graphic',
      text,
      params: { style },
      start: begin,
      end: until,
      status: 'applied',
    }
  })
  const operations = [...p.operations, ...effects]
  checkProject({ ...p, operations })
  return { operations }
}

// Coalesce overlapping choices, including user-pinned portions. Times here
// are source-file times, never projected transcript or output times.
export function montage(choices: Shot[], limit: number): Shot[] {
  const sorted = [...choices].sort((a, b) => a.start - b.start)
  const merged: Shot[] = []
  for (const s of sorted) {
    if (!(s.start >= 0 && s.end - s.start > eps && s.end <= limit + eps)) throw Error('请检查片段的起止时间')
    const prev = merged.at(-1)
    if (prev && s.start <= prev.end + eps) prev.end = Math.max(prev.end, s.end)
    else merged.push({ ...s })
  }
  return merged
}
export const totalSeconds = (ranges: Shot[]) => ranges.reduce((sum, r) => sum + r.end - r.start, 0)
export function buildMontage(
  p: Project,
  asset: Asset,
  picks: Shot[],
  how: 'append' | 'trim',
  window: { start: number; end: number },
) {
  const spans = sourceSpans(p)
  const ranges = montage(picks, asset.duration)
  if (!ranges.length || ranges.some((s) => s.start < window.start || s.end > window.end + eps))
    throw Error('请从当前时间范围选择片段')
  if (how === 'append') {
    const change = {
      sequence: [...p.sequence, ...ranges.map(() => asset.id)],
      ranges: [
        ...spans.map(({ in: begin, out }) => ({ in: begin, out })),
        ...ranges.map((s) => ({ in: s.start, out: s.end })),
      ],
    }
    checkProject({ ...p, ...change })
    return change
  }
  const use = spans.filter((s) => s.asset.id === asset.id)
  if (use.length !== 1) throw Error('素材在主轨上必须只有一处引用。可改为追加所选片段')
  const [span] = use
  if (ranges.some((r) => r.start < span.in || r.end > span.out + eps))
    throw Error('所选片段未完整包含在主轨实例中，可改为追加')
  const operations = [...p.operations]
  let cursor = Math.max(window.start, span.in)
  const cut = (until: number) => {
    if (until > cursor + eps)
      operations.push({
        id: crypto.randomUUID(),
        kind: 'cut',
        status: 'applied',
        start: cursor - span.in + span.start,
        end: until - span.in + span.start,
      })
  }
  for (const range of ranges) {
    cut(range.start)
    cursor = range.end
  }
  cut(Math.min(span.out, window.end))
  if (operations.length === p.operations.length) throw Error('选区已经覆盖整个范围，没有需要删除的片段')
  const result = checkProject({ ...p, operations })
  if (result.duration <= eps) throw Error('所选片段已被剪掉，请改为追加')
  // Do not silently leave part of a protected event hidden by an older edit.
  for (const r of ranges) {
    const a = r.start - span.in + span.start,
      b = r.end - span.in + span.start
    const covered = result.clips.reduce(
      (n, c) => n + Math.max(0, Math.min(c.sourceEnd, b) - Math.max(c.sourceStart, a)),
      0,
    )
    if (Math.abs(covered - (b - a)) > eps) throw Error('已有剪辑遮住了部分选区，请先恢复或改为追加')
  }
  return { operations }
}

export function cutCandidates(t: Timeline, beats: number[], radius: number): Handoff[] {
  return t.clips.flatMap((c, i) => {
    const last = t.clips[i - 1]
    if (!last || Math.abs(last.end - c.start) > eps) return []
    const nearby = beats.filter(
      (b) =>
        Math.abs(b - c.start) <= radius + eps &&
        Math.abs(b - c.start) > 0.005 &&
        b - last.start > 0.12 &&
        c.end - b > 0.12,
    )
    return nearby.length ? [{ id: i, at: c.start, nearby }] : []
  })
}
export function beatMoves(result: unknown, cuts: Handoff[]): BeatMove[] {
  const ids = new Set<number>()
  return rows(result, 'matches', cuts.length).map((row) => {
    const { id, beat } = item(row)
    const cut = cuts.find((c) => c.id === id)
    if (!cut || typeof beat !== 'number' || ids.has(cut.id) || !cut.nearby.includes(beat)) invalid()
    ids.add(cut.id)
    return { id: cut.id, beat }
  })
}

// Redistribute the two adjacent shot durations while preserving their
// complete source intervals. Multiple joins are solved together so one
// change never overwrites its neighbour. The music bed stays on its clock.
export function quantize(p: Project, musicId: string, moves: BeatMove[]) {
  const t = compile(p)
  const music = t.music.find((m) => m.id === musicId && !m.detached)
  if (!moves.length || !music) throw Error('请选择配乐和需要调整的切点')
  const joins = new Map(moves.map((m) => [m.id, m.beat]))
  const invalidJoin = () => Error('节拍与时间线不匹配，请重新分析')
  if (joins.size !== moves.length) throw invalidJoin()
  for (const { id, beat } of moves) {
    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      id >= t.clips.length ||
      !(beat >= music.start && beat < music.end) ||
      Math.abs(t.clips[id - 1].end - t.clips[id].start) > eps
    )
      throw invalidJoin()
  }
  const operations = [...p.operations]
  for (const [i, c] of t.clips.entries()) {
    if (!joins.has(i) && !joins.has(i + 1)) continue
    const a = joins.get(i) ?? c.start,
      b = joins.get(i + 1) ?? c.end
    const speed = (c.sourceEnd - c.sourceStart) / (b - a)
    if (!(b - a >= 0.1 && speed >= 0.25 && speed <= 4))
      throw Error('节拍间距过小或超出变速范围，请取消相邻切点')
    if (Math.abs(c.speed - speed) > eps)
      operations.push({
        id: crypto.randomUUID(),
        kind: 'speed',
        status: 'applied',
        start: c.sourceStart,
        end: c.sourceEnd,
        value: speed,
      })
  }
  const check = checkProject({ ...p, operations })
  const bed = check.music.find((m) => m.id === musicId)
  if (
    !bed ||
    Math.abs(bed.start - music.start) > eps ||
    Math.abs(bed.end - music.end) > eps ||
    Math.abs(check.duration - t.duration) > eps ||
    moves.some((m) => !check.clips.some((c) => Math.abs(c.start - m.beat) < eps))
  )
    throw Error('调整会改变配乐位置或已有转场，请减少切点后重试')
  return { operations }
}
