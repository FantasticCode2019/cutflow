import { projectTracking } from './tracking'
import { validateReframe } from './reframe'
import { shiftedRecording, validateMixer } from './mixer'
import { wordCaptions, validateWordCut } from './wordCaptions'
import { validateCaptionStyle } from './captionStyle'
import { sourceSpans } from './sequence'
import type { Asset, Operation, Project, Timeline } from './types'
import { definition, validateEffect } from './effects'
import { applyTransitions } from './transitions'
import { stackLayers, validateLayer } from './layers'
import { layerDuration } from './stickers'
import { checkRecordings } from './detach'
import { ParameterError } from './parameters'

const EPS = 1e-8
export const stepLimits = {
  speed: [0.25, 4],
  volume: [0, 1],
  motion: [1, 1.5],
  zoom: [1, 3],
} satisfies Record<string, [number, number]>
export const defaultMusicVolume = 0.25

// The sequence may contain the same asset multiple times. Its position on the
// unedited sequence, not its asset id, identifies an occurrence.
function sources(project: Project) {
  const assets = new Map(project.assets.map((a) => [a.id, a]))
  const spans = sourceSpans(project, assets)
  const duration = spans.at(-1)?.end ?? 0
  return { spans, assets, duration }
}

function check(op: Operation, duration: number, assets: Map<string, Asset>) {
  if (
    !op ||
    (op.emphasis !== undefined && (op.kind !== 'caption' || typeof op.emphasis !== 'boolean')) ||
    typeof op.id !== 'string' ||
    !op.id.trim() ||
    (op.prompt !== undefined && typeof op.prompt !== 'string') ||
    (op.cueId !== undefined && (typeof op.cueId !== 'string' || !op.cueId.trim())) ||
    !['pending', 'disabled', 'applied'].includes(op.status)
  ) {
    throw new Error('指令编号或状态无效')
  }
  validateWordCut(op)
  if (op.tracking !== undefined && op.kind !== 'effect') throw Error('只有打码或模糊效果可以设置跟踪区域')
  if (op.reframe !== undefined && op.kind !== 'reframe') throw Error('只有竖版构图指令可设置画面中心')
  if (op.captionStyle !== undefined) {
    if (op.kind !== 'caption') throw Error('只有字幕可以使用字幕样式')
    validateCaptionStyle(op.captionStyle)
  }
  if (
    op.audioShift !== undefined &&
    (!op.detached || !Number.isFinite(op.audioShift) || Math.abs(op.audioShift) > 30)
  )
    throw Error('分离音频偏移无效')
  if (op.detached !== undefined && (op.kind !== 'music' || typeof op.detached !== 'boolean'))
    throw Error('分离音频标记无效')
  if (op.layer !== undefined && op.kind !== 'overlay')
    throw new ParameterError('layer', '只有叠加画面可以使用视频轨道')
  if (op.mediaOffset !== undefined) {
    const media = assets.get(op.assetId ?? '')
    if (
      (op.kind !== 'music' && op.kind !== 'overlay') ||
      !media ||
      !Number.isFinite(op.mediaOffset) ||
      op.mediaOffset < 0 ||
      op.mediaOffset >= layerDuration(media, op.layer)
    )
      throw new ParameterError('mediaOffset', '请检查图层的素材入点')
  }
  const { start, end, value } = op
  if (!Number.isFinite(start) || start < 0) throw new ParameterError('start', '指令时间超出素材范围')
  if (!Number.isFinite(end) || end > duration + EPS) throw new ParameterError('end', '指令时间超出素材范围')
  if (op.kind === 'split') {
    if (start !== end || start <= 0 || start >= duration)
      throw new ParameterError(start !== end ? 'end' : 'start', '请在视频内部选择一个分割点')
    return
  }
  if (end - start <= EPS) throw new ParameterError('end', '指令结束时间必须晚于开始时间')
  function range(min: number, max: number, name: string) {
    if (value === undefined || !Number.isFinite(value) || value < min || value > max) {
      throw new ParameterError('value', `${name}应在 ${min} 到 ${max} 之间`)
    }
  }
  switch (op.kind) {
    case 'cut':
    case 'fade':
      break
    case 'effect':
      validateEffect(op, assets)
      break
    case 'reframe':
      if (!op.reframe) throw Error('缺少竖版构图参数')
      validateReframe(op.reframe)
      break
    case 'motion':
      range(...stepLimits.motion, '动态推近倍数')
      break
    case 'overlay': {
      const asset = op.assetId ? assets.get(op.assetId) : undefined
      if (!asset || asset.kind !== 'video' || !Number.isFinite(asset.duration) || asset.duration <= 0) {
        throw new ParameterError('assetId', '请选择有效的补充视频素材')
      }
      if (op.layer !== undefined) validateLayer(op.layer, layerDuration(asset, op.layer))
      break
    }
    case 'speed':
      range(...stepLimits.speed, '倍速')
      break
    case 'volume':
      range(...stepLimits.volume, '音量')
      break
    case 'zoom':
      range(...stepLimits.zoom, '画面放大倍数')
      break
    case 'caption':
      if (/@[0-8]$/.test(op.id) || op.id.startsWith('@cutflow:graphics/'))
        throw new ParameterError('id', '字幕编号与动画帧冲突')
      if (typeof op.text !== 'string' || !op.text.trim()) throw new ParameterError('text', '请填写字幕内容')
      break
    case 'music':
      if (!op.assetId || assets.get(op.assetId)?.kind !== 'audio')
        throw new ParameterError('assetId', '请先导入背景音乐')
      if (value !== undefined) range(...stepLimits.volume, '音乐音量')
      break
    default:
      throw new Error('无法识别这条剪辑指令')
  }
}

export function validateAll(operations: readonly Operation[], project: Project): void {
  const { duration, assets } = sources(project)
  for (const op of operations) check(op, duration, assets)
}

export function validate(op: Operation, project: Project): void {
  validateAll([op], project)
}

// Binary searches keep scrubbing independent of the number of earlier edits.
function firstIndex<T>(items: T[], accept: (item: T) => boolean, lo = 0, hi = items.length) {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (accept(items[mid])) hi = mid
    else lo = mid + 1
  }
  return lo
}

type Side = 'left' | 'right'
const covers = (end: number, time: number, side: Side) =>
  side === 'left' ? end >= time - EPS : end > time + EPS

// Within an overlap both shots are running. Use the dominant one for seeking
// and switch at the midpoint. Clip ends are sorted within each shot only.
export function clipAt(t: Timeline, time: number, side: Side = 'right'): number {
  const tr = t.transitions ?? []
  const next = firstIndex(tr, (x) => covers((x.start + x.end) / 2, time, side))
  const from = tr[next - 1]?.index ?? 0
  const until = tr[next]?.index ?? t.clips.length
  return Math.min(
    until - 1,
    firstIndex(t.clips, (c) => covers(c.end, time, side), from, until),
  )
}

export function toSource(t: Timeline, time: number, side: 'left' | 'right' = 'right'): number {
  const clip = t.clips[clipAt(t, time, side)]
  if (!clip) return 0
  if (time <= clip.start + EPS) return clip.sourceStart
  if (time >= clip.end - EPS) return clip.sourceEnd
  return clip.sourceStart + (time - clip.start) * clip.speed
}

// Source times retain the actual playback clock of their shot. A range
// ending on a cut uses the outgoing edge, which can overlap the next shot.
export function toOutput(t: Timeline, source: number, side: Side = 'right'): number {
  const i = firstIndex(t.clips, (c) => covers(c.sourceEnd, source, side))
  const clip = t.clips[i]
  if (!clip) return t.duration
  if (source <= clip.sourceStart + EPS && side === 'left' && i > 0) return t.clips[i - 1].end
  if (source <= clip.sourceStart) return clip.start
  if (source >= clip.sourceEnd) return clip.end
  return clip.start + (source - clip.sourceStart) / clip.speed
}

// Map an entire source interval, including the outgoing picture at a cut.
// Subtracting two point lookups can give a negative length in a crossfade.
export function outputSpan(t: Timeline, sourceStart: number, sourceEnd: number) {
  let start = toOutput(t, sourceStart)
  if (sourceEnd <= sourceStart + EPS) return { start, end: start, duration: 0 }
  let end = toOutput(t, sourceEnd, 'left')
  const tr = t.transitions
  if (tr?.length) {
    // A deleted source interval must stay invisible even if the retained
    // pictures on either side now play simultaneously. If the layer spans
    // both shots, cover the union of their visible parts.
    const first = firstIndex(t.clips, (c) => c.sourceEnd > sourceStart + EPS)
    const after = firstIndex(t.clips, (c) => c.sourceStart >= sourceEnd - EPS)
    if (first >= after) return { start, end: start, duration: 0 }
    const a = firstIndex(tr, (x) => x.index > first)
    const b = firstIndex(tr, (x) => x.index >= after)
    if (a < b) {
      start = Math.min(start, tr[a].start)
      end = Math.max(end, tr[b - 1].end)
    }
  }
  end = Math.max(start, end)
  return { start, end, duration: end - start }
}

/** A requested range on the output clock and its proposed source edit. */
export type OutputCut = { start: number; end: number; op: Operation }

// A time selection promises to remove precisely that part of the output.
// Whole-clip edits and transcript edits instead refer to the source directly.
export function validateOutputCuts(project: Project, t: Timeline, cuts: readonly OutputCut[]): void {
  if (!cuts.length) return
  // A transition covering a single uncut shot is dormant until a new cut
  // creates a join. Looking only at t.transitions would miss that case.
  const operations = project.operations.filter(
    (o) =>
      o.status === 'applied' &&
      (o.kind === 'cut' ||
        o.kind === 'speed' ||
        o.kind === 'split' ||
        (o.kind === 'effect' && o.effect === 'transition')),
  )
  if (!operations.some((o) => o.kind === 'effect')) return
  const unsafe = new Error('此选区会截断或改变交叠转场，无法精确删除。请调整选区或先停用交叠转场')
  const ranges: { start: number; end: number }[] = []
  // The assistant may pause after any step. Each prefix must be safe on
  // its own, with overlapping requests counted only once.
  for (const { start, end, op } of cuts) {
    if (
      op.kind !== 'cut' ||
      !(start >= 0 && start < end && end <= t.duration + EPS) ||
      Math.abs(op.start - toSource(t, start)) > EPS ||
      Math.abs(op.end - toSource(t, end, 'left')) > EPS
    )
      throw unsafe
    const at = firstIndex(ranges, (r) => r.end >= start - EPS)
    const after = firstIndex(ranges, (r) => r.start > end + EPS, at)
    ranges.splice(at, after - at, {
      start: at < after ? Math.min(start, ranges[at].start) : start,
      end: at < after ? Math.max(end, ranges[after - 1].end) : end,
    })
    operations.push({ ...op, status: 'applied' })
    const result = compile({ ...project, operations })
    const removed = ranges.reduce((sum, r) => sum + (r.end - r.start), 0)
    if (Math.abs(t.duration - removed - result.duration) > EPS) throw unsafe

    // Equal lengths alone can hide a shortened transition and an extra
    // one elsewhere. Surviving overlaps must keep both their sources'
    // playback interval, shifted only by cuts before them.
    let i = 0,
      shifted = 0,
      kept = 0
    for (const tr of t.transitions ?? []) {
      while (i < ranges.length && ranges[i].end <= tr.start + EPS) {
        shifted += ranges[i].end - ranges[i].start
        i++
      }
      const cut = ranges[i]
      if (cut && cut.start < tr.end - EPS) {
        if (cut.start > tr.start + EPS || cut.end < tr.end - EPS) throw unsafe
        continue
      }
      const next = result.transitions?.[kept++]
      if (
        !next ||
        next.id !== tr.id ||
        Math.abs(next.start - (tr.start - shifted)) > EPS ||
        Math.abs(next.duration - tr.duration) > EPS
      )
        throw unsafe
    }
    if (kept !== (result.transitions?.length ?? 0)) throw unsafe
  }
}

// Unlike a music bed, a detached recording follows source time through
// deletions. Every retained fragment starts at its matching file sample.
function projectRecording(t: Timeline, op: Operation, audio: Asset) {
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) throw Error('分离音频时长无效')
  const first = firstIndex(t.clips, (clip) => clip.sourceEnd > op.start + EPS)
  for (let i = first; i < t.clips.length; i++) {
    const clip = t.clips[i]
    if (clip.sourceStart >= op.end - EPS) break
    const from = Math.max(op.start, clip.sourceStart)
    const offset = (op.mediaOffset ?? 0) + (from - op.start)
    const duration = Math.min(op.end - from, clip.sourceEnd - from, audio.duration - offset)
    if (duration <= EPS) continue
    const start = clip.start + (from - clip.sourceStart) / clip.speed
    const end = Math.min(clip.end, start + duration / clip.speed)

    // A visual edit can split a clip without breaking audio continuity.
    const previous = t.music.at(-1)
    if (
      previous?.id === op.id &&
      previous.speed === clip.speed &&
      Math.abs(previous.end - start) <= EPS &&
      Math.abs((previous.mediaOffset ?? 0) + (previous.end - previous.start) * clip.speed - offset) <= EPS
    ) {
      previous.end = end
    } else {
      t.music.push({
        id: op.id,
        detached: true,
        assetId: audio.id,
        start,
        end,
        sourceStart: from,
        speed: clip.speed,
        volume: op.value ?? 1,
        mediaOffset: offset,
      })
    }
  }
}

export function compile(project: Project): Timeline {
  const { spans, assets, duration } = sources(project)
  const t: Timeline = { clips: [], captions: [], music: [], duration: 0, sourceDuration: duration }
  if (project.mixer !== undefined) {
    validateMixer(project.mixer)
    t.mixer = project.mixer
  }
  if (project.fps !== undefined) t.fps = project.fps
  if (!spans.length) return t

  // Map independent layers after the sweep so each cue, overlay or transition
  // doesn't split the main clip and restart the decoder or animation clock.
  const boundaries = new Set([0, ...spans.map((s) => s.end)])
  const events = new Map<number, number[]>()
  const splits = new Map<number, string[]>()
  for (const span of spans) if (span.start > 0) splits.set(span.start, [])
  const layers: Operation[] = []
  const transitions: Operation[] = []
  project.operations.forEach((op, index) => {
    if (op.status !== 'applied') return
    check(op, duration, assets)
    if (op.kind === 'effect' && op.effect === 'transition') {
      transitions.push(op)
    } else if (
      op.kind === 'effect' ||
      op.kind === 'caption' ||
      op.kind === 'music' ||
      op.kind === 'overlay' ||
      op.kind === 'fade'
    ) {
      layers.push(op)
    } else if (op.kind === 'split') {
      boundaries.add(op.start)
      const ids = splits.get(op.start) ?? []
      ids.push(op.id)
      splits.set(op.start, ids)
    } else {
      for (const point of [op.start, Math.min(op.end, duration)]) {
        boundaries.add(point)
        const list = events.get(point) ?? []
        list.push(index)
        events.set(point, list)
      }
    }
  })

  const points = [...boundaries].sort((a, b) => a - b)
  const active = new Set<number>()
  let sourceIndex = 0
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]
    const b = points[i + 1]
    for (const index of events.get(a) ?? []) {
      if (project.operations[index].start === a) active.add(index)
      else active.delete(index)
    }
    if (b - a <= EPS) continue
    while (spans[sourceIndex].end <= a) sourceIndex++
    const { asset, start, in: offset } = spans[sourceIndex]

    // Later instructions override earlier settings only where they overlap.
    // Cuts form a union, so undoing one cannot revive another cut's material.
    let cut = false
    const winners = { speed: -1, zoom: -1, volume: -1, motion: -1, reframe: -1 }
    for (const index of active) {
      const kind = project.operations[index].kind
      if (kind === 'cut') {
        cut = true
        break
      }
      if (
        kind === 'speed' ||
        kind === 'zoom' ||
        kind === 'volume' ||
        kind === 'motion' ||
        kind === 'reframe'
      ) {
        winners[kind] = Math.max(index, winners[kind])
      }
    }
    if (cut) continue
    const speed = project.operations[winners.speed]?.value ?? 1
    const opIds = [
      ...(splits.get(a) ?? []),
      ...Object.values(winners)
        .filter((n) => n >= 0)
        .map((n) => project.operations[n].id),
      ...(splits.get(b) ?? []),
    ]
    const end = t.duration + (b - a) / speed
    t.clips.push({
      assetId: asset.id,
      in: offset + (a - start),
      out: offset + (b - start),
      sourceStart: a,
      sourceEnd: b,
      start: t.duration,
      end,
      speed,
      volume: project.operations[winners.volume]?.value ?? 1,
      zoom: project.operations[winners.zoom]?.value ?? 1,
      ...(winners.reframe >= 0 ? { reframe: project.operations[winners.reframe].reframe } : {}),
      ...(winners.motion >= 0 ? { motion: project.operations[winners.motion].value } : {}),
      opIds,
    })
    t.duration = end
  }

  applyTransitions(t, transitions, splits)
  // Volume, speed and zoom changes split the decoder graph, but must not
  // restart a single push-in. Share the presentation clock across those pieces.
  const motions = new Set(project.operations.filter((o) => o.kind === 'motion').map((o) => o.id))
  for (let i = 0; i < t.clips.length;) {
    const first = t.clips[i]
    const id = first.motion && first.opIds.find((k) => motions.has(k))
    if (!id) {
      i++
      continue
    }
    let j = i + 1
    while (
      j < t.clips.length &&
      t.clips[j].opIds.includes(id) &&
      Math.abs(t.clips[j].start - t.clips[j - 1].end) < EPS &&
      t.clips[j].assetId === first.assetId
    )
      j++
    if (j - i > 1) {
      const range = { start: first.start, end: t.clips[j - 1].end }
      for (let k = i; k < j; k++) t.clips[k].motionRange = range
    }
    i = j
  }
  const captionText = wordCaptions(project.operations)
  for (const op of layers) {
    if (op.kind === 'music' && op.detached) {
      projectRecording(t, op, assets.get(op.assetId!)!)
      continue
    }
    const { start, end } =
      op.kind === 'effect' && definition(op.effect).whole
        ? { start: 0, end: t.duration }
        : outputSpan(t, op.start, op.end)
    if (end - start <= EPS) continue
    if (op.kind === 'caption') {
      const text = captionText(op)
      if (text)
        t.captions.push({
          id: op.id,
          start,
          end,
          text,
          ...(op.emphasis ? { emphasis: true } : {}),
          ...(op.captionStyle && { captionStyle: op.captionStyle }),
        })
    } else if (op.kind === 'music')
      t.music.push({
        id: op.id,
        start,
        end,
        assetId: op.assetId!,
        volume: op.value ?? defaultMusicVolume,
        ...(op.mediaOffset ? { mediaOffset: op.mediaOffset } : {}),
      })
    else if (op.kind === 'fade') {
      t.fades ??= []
      t.fades.push({ id: op.id, start, end })
    } else if (op.kind === 'overlay') {
      // B-roll plays at its own rate. A later slow-down or restored cut may
      // lengthen its anchor range beyond the available supplemental video.
      const asset = assets.get(op.assetId!)!
      t.overlays ??= []
      t.overlays.push({
        id: op.id,
        assetId: asset.id,
        start,
        end: Math.min(end, start + layerDuration(asset, op.layer) - (op.mediaOffset ?? 0)),
        ...(op.layer ? { layer: op.layer } : {}),
        ...(op.mediaOffset ? { mediaOffset: op.mediaOffset } : {}),
      })
    } else if (op.kind === 'effect') {
      if (op.tracking) {
        t.effects ??= []
        const first = firstIndex(t.clips, (c) => c.sourceEnd > op.start + EPS)
        for (const part of projectTracking(op, t.clips, first)) t.effects.push(part)
        continue
      }
      const asset = op.assetId ? assets.get(op.assetId) : undefined
      const until = asset ? Math.min(end, start + (asset.duration - Number(op.params?.offset ?? 0))) : end
      if (until - start <= EPS) continue
      t.effects ??= []
      t.effects.push({ ...op, start, end: until })
    }
  }
  if (t.overlays?.some((o) => o.layer)) stackLayers(t.overlays)
  // A user can re-enable a previous detachment after extracting a new one.
  checkRecordings(t)
  if (t.music.length) {
    const offsets = new Map(
      layers.filter((op) => op.detached && op.audioShift).map((op) => [op.id, op.audioShift!]),
    )
    if (offsets.size)
      t.music = t.music.flatMap((take) => shiftedRecording(take, offsets.get(take.id) ?? 0, t.duration))
  }
  return t
}
