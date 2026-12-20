import { editFps } from './editClock'
import { layerDuration, isStickerAsset } from './stickers'
import { layerTrack } from './trackLocks'
import { layerTracks } from './layers'
import { outputSpan, toSource } from './timeline'
import type { Asset, Operation, Timeline, VideoLayer } from './types'

const epsilon = 1e-7

export type LayerOp = Operation & { kind: 'overlay'; layer: VideoLayer; assetId: string }
export const isLayer = (op?: Operation): op is LayerOp => !!op?.layer && op.kind === 'overlay' && !!op.assetId

export function layerSpan(t: Timeline, op: LayerOp, asset: Asset) {
  const { start, duration } = outputSpan(t, op.start, op.end)
  const offset = op.mediaOffset ?? 0
  const length = Math.min(duration, layerDuration(asset, op.layer) - offset)
  return { start, end: start + length, offset, length }
}

// Edits entered on the output clock must survive the round trip to source time.
// Reject ambiguous anchors inside a crossfade instead of silently shifting them.
export function layerAnchors(t: Timeline, start: number, length: number) {
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(length) ||
    start < 0 ||
    start + length > t.duration + epsilon
  )
    throw Error('叠加画面超出成片范围，请调整开始时间或时长')
  if (length < 1 / editFps(t.fps) - epsilon) throw Error('请至少保留一帧叠加画面')
  const a = toSource(t, start)
  const b = toSource(t, start + length, 'left')
  const span = outputSpan(t, a, b)
  if (Math.abs(span.start - start) > epsilon || Math.abs(span.duration - length) > epsilon)
    throw Error('叠加画面边缘与交叠转场冲突，请调整时间或先停用转场')
  return { start: a, end: b }
}

export function placeLayer(
  t: Timeline,
  op: LayerOp,
  asset: Asset,
  start: number,
  length: number,
  offset: number,
  track = op.layer.track,
): LayerOp {
  if (!Number.isFinite(offset) || offset < 0 || offset + length > layerDuration(asset, op.layer) + epsilon)
    throw Error('素材剩余时长不足，请调整入点或时长')
  return { ...op, ...layerAnchors(t, start, length), mediaOffset: offset, layer: { ...op.layer, track } }
}

export function newLayer(t: Timeline, asset: Asset, start: number, until?: number): LayerOp {
  if (asset.kind !== 'video' || !t.duration) throw Error('先在主轨添加画面，再叠加视频或图片')
  const length = Math.min(asset.duration, (until ?? t.duration) - start, t.duration - start)
  return initialLayer(t, asset, start, length, false)
}

export function newSticker(
  t: Timeline,
  asset: Asset,
  start: number,
  until?: number,
  locks?: ReadonlySet<string>,
): LayerOp {
  if (!isStickerAsset(asset)) throw Error('贴纸仅支持静态图片和 GIF')
  if (!t.duration) throw Error('先在主轨添加画面，再放置贴纸')
  const length = Math.min(until ?? start + 3, t.duration) - start
  return initialLayer(t, asset, start, length, true, locks)
}

function initialLayer(
  t: Timeline,
  asset: Asset,
  start: number,
  length: number,
  sticker: boolean,
  locks?: ReadonlySet<string>,
): LayerOp {
  const range = layerAnchors(t, start, length)
  const track = layerTracks.find(
    (n) =>
      !locks?.has(layerTrack(n)) &&
      !t.overlays?.some(
        (o) => o.layer?.track === n && o.start < start + length - epsilon && o.end > start + epsilon,
      ),
  )
  if (!track && sticker) throw Error('这段时间的 4 条叠加轨均已占用或锁定，请解锁、缩短选区或移动贴纸')
  if (!track) throw Error('这段时间的 4 条叠加轨都有画面，请缩短选区或移动已有画面')
  return {
    id: crypto.randomUUID(),
    status: 'applied',
    kind: 'overlay',
    assetId: asset.id,
    ...range,
    layer: sticker
      ? { track, sticker: true, x: 50, y: 50, scale: 28, rotation: 0, opacity: 100 }
      : { track, x: track % 2 ? 75 : 25, y: track <= 2 ? 25 : 75, scale: 42, rotation: 0, opacity: 100 },
  }
}

export function splitLayer(t: Timeline, op: LayerOp, asset: Asset, time: number): [LayerOp, LayerOp] {
  const { start, end, offset } = layerSpan(t, op, asset)
  const frame = 1 / editFps(t.fps)
  if (time - start < frame - epsilon || end - time < frame - epsilon)
    throw Error('请将播放头放在叠加画面内，两边至少各留一帧')
  const left = placeLayer(t, op, asset, start, time - start, offset)
  const right = placeLayer(t, op, asset, time, end - time, offset + time - start)
  return [left, { ...right, id: crypto.randomUUID() }]
}
