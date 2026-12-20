import { checkProject } from './document'
import { shift, visible, type TrackSelection } from './groupEditing'
import { layerValues } from './layers'
import { insertSequence, projectWide, remap, type Insert } from './rearrange'
import { compile } from './timeline'
import { checkTrackLocks, trackFor, trackLabel, type TrackId } from './trackLocks'
import type { Clip, LayerKey, Operation, Project, Timeline, VideoLayer } from './types'

const eps = 1e-8
type Interval = { start: number; end: number }
type Cue = Interval & { op: Operation }
type Video = Insert & { start: number; duration: number }
export type ClipAttribute = 'sound' | 'motion' | 'color'
type Attributes =
  | { kind: 'clip'; clip: Pick<Clip, 'volume' | 'zoom' | 'motion'>; length: number; effects: Operation[] }
  | { kind: 'overlay'; layer: VideoLayer; offset: number; duration: number }
  | { kind: 'caption'; caption: Operation }
  | { kind: 'music'; volume: number }

// Only the copied edits and file references live in memory. Never keep a
// snapshot of the entire project (including previews and undo history).
export type TimelineClipboard = {
  start: number
  end: number
  video?: Video
  cues: Cue[]
  attributes?: Attributes
}

function copyable(op: Operation) {
  return (
    op.status === 'applied' &&
    ['music', 'caption', 'overlay', 'fade', 'effect'].includes(op.kind) &&
    !op.detached &&
    op.effect !== 'transition'
  )
}

function items(p: Project, selection: TrackSelection, t: Timeline) {
  const clips = [...new Set(selection.clips)].sort((a, b) => a - b).map((i) => t.clips[i])
  const ids = new Set(selection.ids)
  const ops = p.operations.filter((op) => ids.has(op.id))
  if (clips.some((c) => !c) || ids.size !== ops.length || ops.some((op) => op.status !== 'applied'))
    throw Error('时间线已变化，请重新选择')
  if (!clips.length && !ops.length) throw Error('请先选择片段、字幕或叠加画面')
  return { clips, ops }
}

// Main-track footage keeps source time. Pack disjoint shots in order and
// coalesce neighbouring source blocks so a spanning caption stays intact.
function copyVideo(p: Project, t: Timeline, clips: Clip[], independent: Set<string>): Video {
  const blocks: { from: number; until: number; at: number }[] = []
  let raw = 0,
    duration = 0
  for (const c of clips) {
    const prev = blocks.at(-1)
    if (prev && Math.abs(prev.until - c.sourceStart) <= eps) prev.until = c.sourceEnd
    else blocks.push({ from: c.sourceStart, until: c.sourceEnd, at: raw })
    raw += c.out - c.in
    duration += c.end - c.start
  }
  const detached = new Set(p.operations.filter((op) => independent.has(op.id)).map((op) => op.cueId))
  const text = new Map(t.captions.map((cue) => [cue.id, cue.text]))
  const local = {
    ...p,
    operations: p.operations
      .filter(
        (op) =>
          op.status === 'applied' &&
          !independent.has(op.id) &&
          op.kind !== 'cut' &&
          op.effect !== 'transition' &&
          !projectWide(op, t) &&
          (op.kind !== 'caption' || text.has(op.id)),
      )
      .map((op) => (op.kind === 'caption' ? { ...op, text: text.get(op.id) } : op)),
    transcript: p.transcript?.filter((cue) => !detached.has(cue.id)),
  }
  const { operations, transcript } = remap(local, t, blocks, raw)
  return {
    sequence: clips.map((c) => c.assetId),
    ranges: clips.map((c) => ({ in: c.in, out: c.out })),
    operations,
    transcript,
    start: clips[0].start,
    duration,
  }
}

function attributeGroup(op: Operation) {
  if (op.kind !== 'effect') return
  if (op.effect === 'color' || op.effect === 'grade' || op.effect === 'lut') return 'color'
  if (['eq', 'voice', 'noise', 'compressor'].includes(op.effect!)) return 'sound'
}

function attributes(clips: Clip[], cues: Cue[], video?: Video): Attributes | undefined {
  if (clips.length + cues.length !== 1) return
  if (video) {
    const { zoom, volume, motion, sourceStart, sourceEnd } = clips[0]
    return {
      kind: 'clip',
      clip: { zoom, volume, motion },
      length: sourceEnd - sourceStart,
      effects: video.operations.filter(attributeGroup),
    }
  }
  const { op, start, end } = cues[0]
  if (op.layer)
    return { kind: 'overlay', layer: op.layer, offset: op.mediaOffset ?? 0, duration: end - start }
  if (op.kind === 'caption') return { kind: 'caption', caption: op }
  if (op.kind === 'music') return { kind: 'music', volume: op.value ?? 0.25 }
}

export function copySelection(
  p: Project,
  selection: TrackSelection | [number, number],
  t = compile(p),
): TimelineClipboard {
  if (Array.isArray(selection)) {
    const [from, until] = selection
    if (!(from >= 0 && until <= t.duration + eps && from < until)) throw Error('请重新选择时间范围')
    if (t.transitions?.some((tr) => overlap(tr, { start: from, end: until })))
      throw Error('选区含交叠转场，请先停用转场')
    const clips = t.clips
      .filter((c) => overlap(c, { start: from, end: until }))
      .map((c) => {
        const start = Math.max(from, c.start),
          end = Math.min(until, c.end)
        const head = (start - c.start) * c.speed,
          tail = (c.end - end) * c.speed
        return {
          ...c,
          start,
          end,
          in: c.in + head,
          out: c.out - tail,
          sourceStart: c.sourceStart + head,
          sourceEnd: c.sourceEnd - tail,
        }
      })
    if (!clips.length) throw Error('请重新选择时间范围')
    return structuredClone({ start: from, end: until, video: copyVideo(p, t, clips, new Set()), cues: [] })
  }
  const { clips, ops } = items(p, selection, t)
  const selected = new Set(clips)
  const cues: Cue[] = []
  for (const op of ops) {
    if (op.effect === 'transition' || (op.kind === 'effect' && projectWide(op, t)))
      throw Error('全片效果与转场不能单独复制')
    const { start, end } = visible(t, op)
    const anchored =
      clips.length &&
      !t.clips.some((c) => c.sourceStart < op.end - eps && c.sourceEnd > op.start + eps && !selected.has(c))
    if (anchored && !projectWide(op, t)) continue
    if (!copyable(op)) throw Error('分离音频与片段参数需同时选择对应的主轨片段')
    cues.push({ op, start, end })
  }
  const independent = new Set(cues.map(({ op }) => op.id))
  const video = clips.length ? copyVideo(p, t, clips, independent) : undefined
  // A word deletion may have shortened the visible caption. A copy never
  // revives removed speech, and editing a pasted line cannot change its source.
  for (const cue of cues) {
    if (cue.op.kind !== 'caption') continue
    const shown = t.captions.find((other) => other.id === cue.op.id)
    if (!shown) throw Error('有字幕已被剪掉，请重新选择')
    cue.op = { ...cue.op, text: shown.text }
  }
  return structuredClone({
    start: Math.min(clips[0]?.start ?? Infinity, ...cues.map((cue) => cue.start)),
    end: Math.max(clips.at(-1)?.end ?? 0, ...cues.map((cue) => cue.end)),
    video,
    cues,
    attributes: ops.length && clips.length ? undefined : attributes(clips, cues, video),
  })
}

function fresh(op: Operation, cueIds?: Map<string, string>): Operation {
  const { autoPlan, batchId, cueId, ...rest } = op
  const link = cueId && cueIds?.get(cueId)
  return { ...rest, id: crypto.randomUUID(), ...(link ? { cueId: link } : {}) }
}

function overlap(a: Interval, b: Interval) {
  return a.start < b.end - eps && a.end > b.start + eps
}

// Lightweight preflight for the toolbar. Only a complete compile can detect
// ripple edits that would move other, indirectly affected locked tracks.
export function pasteConflict(
  t: Timeline,
  data: TimelineClipboard,
  time: number,
  locks: ReadonlySet<TrackId>,
) {
  const { video, cues, start } = data
  const delta = time - start
  if (!Number.isFinite(time) || time < 0 || time > t.duration + eps) return '请选择有效的粘贴位置'
  if (video) {
    if (locks.has('video') || locks.has('sound')) return '视频或原声轨已锁定，请先解锁'
    const at = video.start + delta
    if (at > t.duration + eps) return '主轨插入位置超出成片范围'
    if (t.transitions?.some((tr) => at > tr.start + eps && at < tr.end - eps)) return '播放头位于交叠转场内'
    for (const op of video.operations)
      if (locks.has(trackFor(op))) return trackLabel(trackFor(op)) + '轨已锁定，请先解锁'
  }
  for (const cue of cues) {
    const { op } = cue
    if (locks.has(trackFor(op))) return trackLabel(trackFor(op)) + '轨已锁定，请先解锁'
    const span = { start: cue.start + delta, end: cue.end + delta }
    if (span.end > t.duration + (video?.duration ?? 0) + eps) return '粘贴内容超出成片范围，请提前播放头'
    if (video) continue
    if (op.kind === 'caption' && t.captions.some((other) => overlap(other, span))) return '粘贴后字幕会重叠'
    if (op.kind === 'music' && t.music.some((other) => !other.detached && overlap(other, span)))
      return '粘贴后音乐会重叠'
    if (
      op.kind === 'overlay' &&
      t.overlays?.some((other) => other.layer?.track === op.layer?.track && overlap(other, span))
    )
      return '这段时间已有画面，请调整播放头位置'
  }
}

export function pasteSelection(p: Project, data: TimelineClipboard, time = data.end) {
  const t = compile(p)
  const locks = new Set(p.trackLocks)
  const reason = pasteConflict(t, data, time, locks)
  if (reason) throw Error(reason)
  const { video, cues, start } = structuredClone(data)
  const delta = time - start
  const selection: TrackSelection = { clips: [], ids: [] }
  let project = p,
    after = t,
    splitText = false
  if (video) {
    const cueIds = new Map<string, string>()
    for (const cue of video.transcript ?? []) {
      const id = crypto.randomUUID()
      cueIds.set(cue.id, id)
      cue.id = id
    }
    video.operations = video.operations.map((op) => fresh(op, cueIds))
    const at = video.start + delta
    const inserted = insertSequence(p, t, at, video)
    project = inserted.project
    splitText = inserted.splitText
    after = compile(project)
    if (Math.abs(inserted.time - at) > eps || Math.abs(after.duration - t.duration - video.duration) > eps)
      throw Error('插入片段会改变交叠转场，请先停用转场')
    after.clips.forEach((c, i) => {
      if (c.start >= at - eps && c.end <= at + video.duration + eps) selection.clips.push(i)
    })
  }
  if (cues.length) {
    const conflict = pasteConflict(after, { ...data, video: undefined }, time, locks)
    if (conflict) throw Error(conflict)
    const added = cues.map((cue) => ({ ...fresh(cue.op), ...shift(after, cue, delta) }))
    selection.ids = added.map((op) => op.id)
    project = { ...project, operations: [...project.operations, ...added] }
    after = checkProject(project)
  }
  checkTrackLocks(locks, p, t, project, after)
  return { project, time, selection, splitText }
}

// Keys use file time. Copy the visible portion of the animation, sampling
// the two edges of a split, then scale that window to the target's duration.
function transferLayer(source: Extract<Attributes, { kind: 'overlay' }>, cue: Cue): VideoLayer {
  const { track, sticker } = cue.op.layer!
  const { layer, offset, duration } = source
  const target: VideoLayer = { ...layer, track, sticker }
  if (!layer.keys) return target
  const from = cue.op.mediaOffset ?? 0
  const keys: LayerKey[] = layer.keys.filter(
    (k) => k.time >= offset - eps && k.time <= offset + duration + eps,
  )
  if (layer.keys[0].time < offset - eps && (!keys.length || keys[0].time > offset + eps)) {
    const easing = layer.keys.findLast((k) => k.time < offset)?.easing
    keys.unshift({ time: offset, ...layerValues(layer, offset), easing })
  }
  if (
    layer.keys.at(-1)!.time > offset + duration + eps &&
    (!keys.length || keys.at(-1)!.time < offset + duration - eps)
  )
    keys.push({ time: offset + duration, ...layerValues(layer, offset + duration) })
  target.keys = keys.map((key) => ({
    ...key,
    time: from + (cue.end - cue.start) * Math.min(1, Math.max(0, (key.time - offset) / duration)),
  }))
  return target
}

export function attributeConflict(
  p: Project,
  t: Timeline,
  data: TimelineClipboard,
  selection: TrackSelection,
  groups?: readonly ClipAttribute[],
) {
  const source = data.attributes
  if (!source) return '请先复制单个主轨片段、叠加画面、字幕或音乐'
  const { clips, ops } = items(p, selection, t)
  const locks = new Set(p.trackLocks)
  if (source.kind === 'clip') {
    if (ops.length) return '请选择主轨片段粘贴声音、运镜或调色'
    if (groups && !groups.length) return '请至少选择一组属性'
    if (groups?.includes('color') && !source.effects.some((op) => attributeGroup(op) === 'color'))
      return '复制的片段没有调色效果'
    if (locks.has('effect') && source.effects.some((op) => !groups || groups.includes(attributeGroup(op)!)))
      return '效果轨已锁定'
    for (const c of clips) {
      if ((!groups || groups.includes('sound')) && source.clip.volume !== c.volume && locks.has('sound'))
        return '原声轨已锁定'
      if (groups && !groups.includes('motion')) continue
      if (source.clip.zoom !== c.zoom && locks.has('video')) return '视频轨已锁定'
      if (source.clip.motion !== c.motion && locks.has('effect')) return '效果轨已锁定'
    }
  } else {
    if (clips.length || ops.some((op) => op.kind !== source.kind || (source.kind === 'overlay' && !op.layer)))
      return '请选择与复制来源同类型的内容粘贴属性'
    if (ops.some((op) => locks.has(trackFor(op)))) return '目标轨道已锁定'
  }
}

// Color and audio filters stack in the renderer. Replace matching filters
// inside the chosen shots, leaving any tails beyond those shots untouched.
function transferEffects(operations: Operation[], clips: Clip[], effects: Operation[], length: number) {
  if (!effects.length) return operations
  const kinds = new Set(effects.map((op) => op.effect))
  const result: Operation[] = []
  for (const op of operations) {
    if (op.status !== 'applied' || op.kind !== 'effect' || !kinds.has(op.effect)) {
      result.push(op)
      continue
    }
    let start = op.start
    const retain = (end: number) => {
      if (end > start + eps)
        result.push({ ...op, start, end, id: start === op.start ? op.id : crypto.randomUUID() })
    }
    for (const c of clips) {
      if (c.sourceEnd <= start + eps) continue
      if (c.sourceStart >= op.end - eps) break
      retain(c.sourceStart)
      start = c.sourceEnd
    }
    retain(op.end)
  }
  // One compiled clip has a constant rate, so fractions on its source and
  // presentation clocks agree even when the target has a different speed.
  for (const c of clips) {
    const scale = (c.sourceEnd - c.sourceStart) / length
    for (const op of effects)
      result.push({
        ...fresh(op),
        params: { ...op.params },
        start: c.sourceStart + op.start * scale,
        end: c.sourceStart + op.end * scale,
      })
  }
  return result
}

export function pasteAttributes(
  p: Project,
  data: TimelineClipboard,
  selection: TrackSelection,
  groups?: readonly ClipAttribute[],
) {
  const t = compile(p)
  const reason = attributeConflict(p, t, data, selection, groups)
  if (reason) throw Error(reason)
  const source = data.attributes!
  const ids = new Set(selection.ids)
  let operations = p.operations.map((op) => {
    if (!ids.has(op.id)) return op
    if (source.kind === 'overlay') {
      const { start, end } = visible(t, op)
      return { ...op, layer: transferLayer(source, { op, start, end }) }
    }
    if (source.kind === 'caption')
      return {
        ...op,
        emphasis: source.caption.emphasis,
        captionStyle: structuredClone(source.caption.captionStyle),
      }
    if (source.kind === 'music') return { ...op, value: source.volume }
    return op
  })
  if (source.kind === 'clip') {
    const { clips } = items(p, selection, t)
    const effects = source.effects.filter((op) => !groups || groups.includes(attributeGroup(op)!))
    operations = transferEffects(operations, clips, effects, source.length)
    for (const c of clips) {
      for (const kind of ['volume', 'zoom', 'motion'] as const) {
        if (groups && !groups.includes(kind === 'volume' ? 'sound' : 'motion')) continue
        const value = source.clip[kind] ?? 1
        if ((c[kind] ?? 1) === value) continue
        operations.push({
          id: crypto.randomUUID(),
          kind,
          start: c.sourceStart,
          end: c.sourceEnd,
          status: 'applied',
          value,
        })
      }
    }
  }
  if (
    operations.length === p.operations.length &&
    operations.every(
      (op, i) => op === p.operations[i] || JSON.stringify(op) === JSON.stringify(p.operations[i]),
    )
  )
    throw Error('所选内容已具有相同属性')
  const project = { ...p, operations }
  const after = checkProject(project)
  checkTrackLocks(new Set(p.trackLocks), p, t, project, after)
  return project
}
