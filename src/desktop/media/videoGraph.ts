import type { Asset } from '../../core/types'
import { layerDuration } from '../../core/stickers'
import { validateLayer } from '../../core/layers'
import { layerPlacement, layerTransform } from '../layers'
import { overlaySource } from '../overlaySource'
import { even, opaqueStill, seconds } from './format'
import { checkRange, type RenderGraph } from './renderGraph'

export function fit(asset: Asset, width: number, height: number, zoom = 1, crop = false) {
  // Crop very wide or tall images before scaling. Otherwise a long screenshot
  // filling a vertical delivery template could allocate an enormous intermediate.
  if ((asset.still || asset.gif) && crop) {
    const w = Math.min(asset.width, Math.max(1, Math.round((asset.height * width) / height)))
    const h = Math.min(asset.height, Math.max(1, Math.round((asset.width * height) / width)))
    return `crop=${w}:${h}:exact=1,scale=${even(width * zoom)}:${even(height * zoom)},setsar=1,crop=${width}:${height},${opaqueStill}`
  }
  const scale = (crop ? Math.max : Math.min)(width / asset.width, height / asset.height) * zoom
  const w = even(asset.width * scale)
  const h = even(asset.height * scale)
  return (
    `scale=${w}:${h},setsar=1,crop=${Math.min(width, w)}:${Math.min(height, h)},` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,${asset.still || asset.gif ? opaqueStill : 'format=yuv420p'}`
  )
}

export function appendOverlays(
  { timeline, assets, graph, addInput, span, output }: RenderGraph,
  fades = timeline.fades,
  origin = 0,
) {
  const { width, height, clock } = output
  const { fps: FPS, first: frameAtOrAfter, timeBase } = clock
  // The main sequence remains the clock and the only source of original
  // audio. Later overlays take priority until their half-open interval ends.
  let picture = '[picture]'
  for (const overlay of timeline.overlays ?? []) {
    const asset = assets.get(overlay.assetId)
    if (asset?.kind !== 'video') throw new Error('未找到补充画面素材')
    span(overlay.start, overlay.end)
    const duration = overlay.end - overlay.start
    const available = layerDuration(asset, overlay.layer)
    checkRange(duration, 0, available - (overlay.mediaOffset ?? 0) + 1e-6)
    const first = frameAtOrAfter(overlay.start)
    const after = frameAtOrAfter(overlay.end)
    if (after <= first) continue
    const { layer, mediaOffset = 0 } = overlay
    checkRange(mediaOffset, 0, available)
    if (layer) {
      validateLayer(layer, available)
      if (layer.keys ? layer.keys.every((k) => !(k.opacity ?? layer.opacity)) : !layer.opacity) continue
    }
    const loop = asset.gif && layer?.sticker
    const slot = addInput(asset.path, loop ? 'loop' : undefined)
    const sourceStart = mediaOffset + first / FPS - overlay.start
    const { transform, animation } = layer
      ? layerTransform(asset, output, layer, sourceStart, slot, FPS)
      : { transform: fit(asset, width, height), animation: '' }
    // Only the GIF decoder wraps. Keyframes retain the continuous layer time
    // after a split, trim or a cached preview segment boundary.
    const phase = loop ? sourceStart % asset.duration : sourceStart
    const source = overlaySource(clock, asset, phase, after - first, transform)
    const enable = `enable='between(n,${first},${after - 1})'`
    const placement = layer ? layerPlacement(layer, overlay.start, mediaOffset) + ':' : 'overlay='
    // Match exact output ticks on both inputs, including clips starting between frames.
    graph.push(`${picture}settb=${timeBase},setpts=N[clock${slot}]`)
    graph.push(`[${slot}:V:0]${source}${animation},settb=${timeBase},setpts=N+${first}[b${slot}]`)
    graph.push(`[clock${slot}][b${slot}]${placement}${enable}[layer${slot}]`)
    picture = `[layer${slot}]`
  }

  // Preserve a fade crossing a removed prefix by shifting timestamps only.
  // No frames from the removed interval need to be decoded or synthesized.
  for (const [i, fade] of (fades ?? []).entries()) {
    if (origin && frameAtOrAfter(fade.end) <= origin) continue
    span(origin ? Math.max(0, fade.start - origin / FPS) : fade.start, fade.end - origin / FPS)
    const half = (fade.end - fade.start) / 2
    if (half < 1e-6) continue
    const mid = fade.start + half
    const first = frameAtOrAfter(fade.start) - origin
    const center = frameAtOrAfter(mid) - origin
    const after = frameAtOrAfter(fade.end) - origin
    const shift = origin ? `settb=${timeBase},setpts=N+${origin},` : ''
    const reset = origin ? ',setpts=N' : ''
    graph.push(
      `${picture}${shift}fade=t=out:st=${seconds(fade.start)}:d=${seconds(half)}:enable='between(n,${first},${center - 1})',` +
        `fade=t=in:st=${seconds(mid)}:d=${seconds(half)}:enable='between(n,${center},${after - 1})'${reset}[fade${i}]`,
    )
    picture = `[fade${i}]`
  }

  return picture
}

export function appendManifest(
  { graph, addInput, output }: RenderGraph,
  picture: string,
  path: string,
  track: 'caption' | 'graphic',
) {
  const slot = addInput(path, 'manifest')
  const label = track === 'caption' ? '[subtitled]' : '[drawn]'
  const clock = `[${track}Clock]`
  // Frame sync must compare equal ticks. The concatenated video uses
  // microseconds, where 2/30 s can be truncated a microsecond before the
  // matching caption, dropping one pose and repeating the previous one.
  graph.push(`${picture}settb=${output.clock.timeBase},setpts=N${clock}`)
  graph.push(`${clock}[${slot}:v:0]overlay${label}`)
  return label
}
