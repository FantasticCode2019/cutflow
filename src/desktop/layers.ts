import { layerSize, layerValues } from '../core/layers'
import { transitionFps as fps } from '../core/transitions'
import type { Asset, LayerEasing, VideoLayer } from '../core/types'

type Property = keyof ReturnType<typeof layerValues>

function ease(t: string, curve: LayerEasing = 'linear') {
  switch (curve) {
    case 'hold':
      return '0'
    case 'ease-in':
      return `pow(${t},2)`
    case 'ease-out':
      return `(1-pow(1-${t},2))`
    case 'ease-in-out':
      return `if(lt(${t},0.5),2*pow(${t},2),1-2*pow(1-${t},2))`
    case 'linear':
      return t
  }
}

// Match layerValues on the source clock. One branch per key, evaluated once
// per frame. A held value changes on the right key's first output frame.
function value(layer: VideoLayer, name: Property, clock: string) {
  const keys = layer.keys
  if (!keys?.length) return String(layer[name])
  let result = String(keys.at(-1)![name] ?? layer[name])
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i],
      b = keys[i + 1]
    const from = a[name] ?? layer[name]
    const delta = (b[name] ?? layer[name]) - from
    const t = `max(0,(${clock}-${a.time})/${b.time - a.time})`
    const pose = !delta ? String(from) : `(${from}+(${delta})*${ease(t, a.easing)})`
    if (pose !== result) result = `if(lt(${clock}+1e-8,${b.time}),${pose},${result})`
  }
  return result
}

export function layerTransform(
  asset: Asset,
  frame: { width: number; height: number },
  layer: VideoLayer,
  sourceStart: number,
  slot: number,
) {
  const pose = layerValues(layer, 0)
  const changes = (name: Property) => layer.keys?.some((k) => (k[name] ?? layer[name]) !== pose[name])
  const zoom = changes('scale')
  const turn = changes('rotation')
  const fade = changes('opacity')
  const peak = zoom ? Math.max(...layer.keys!.map((k) => k.scale ?? layer.scale)) : pose.scale
  const { width, height } = layerSize(asset, frame, peak)
  // Apply fixed filters before cloning a still. Keep animated filters on
  // the resulting 30 fps stream, before shifting its timestamps to output.
  const fixed: string[] = []
  const animated: string[] = []
  const clock = `(t+(${sourceStart}))`
  if (zoom || turn) {
    // Interpolate premultiplied colors so hidden RGB in transparent images
    // cannot bleed into the edge, then return to straight alpha for overlay.
    fixed.push('format=gbrap', 'premultiply=inplace=1')
    if (!zoom || (asset.still && asset.width > width)) fixed.push(`scale=${width}:${height}`)
    if (zoom) {
      const scale = value(layer, 'scale', clock)
      const fit = Math.min(frame.width / asset.width, frame.height / asset.height)
      const side = (size: number) => `'2*max(1,round(${size}*(${fit}*(${scale})/100)/2))'`
      animated.push(`scale=w=${side(asset.width)}:h=${side(asset.height)}:eval=frame`)
    }
    // A fixed transparent extent prevents downstream format renegotiation
    // as the dimensions change. Leave a border for bilinear interpolation.
    animated.push(
      'format=gbrap',
      `pad=${width + 4}:${height + 4}:(ow-iw)/2:(oh-ih)/2:black@0:eval=frame`,
      'setsar=1',
    )
  } else {
    fixed.push(`scale=${width}:${height}`, 'setsar=1', 'format=rgba')
  }

  const filters = zoom || turn ? animated : fixed
  const angle = pose.rotation
  if (turn) {
    const side = 2 * Math.ceil(Math.hypot(width, height) / 2)
    // A layer center is inside the frame. Anything beyond a frame's
    // distance from the center is invisible even on a portrait canvas.
    const w = Math.min(side, frame.width * 2)
    const h = Math.min(side, frame.height * 2)
    filters.push(`rotate='(${value(layer, 'rotation', clock)})*PI/180':ow=${w}:oh=${h}:c=black@0`)
  } else if (angle === 90) filters.push('transpose=clock')
  else if (angle === -90) filters.push('transpose=cclock')
  else if (Math.abs(angle) === 180) filters.push('hflip', 'vflip')
  else if (angle) {
    const radians = (angle * Math.PI) / 180
    const c = Math.abs(Math.cos(radians))
    const s = Math.abs(Math.sin(radians))
    const w = 2 * Math.ceil((width * c + height * s) / 2)
    const h = 2 * Math.ceil((height * c + width * s) / 2)
    filters.push(`rotate=${radians}:ow=${w}:oh=${h}:c=black@0`)
  }
  if (zoom || turn) animated.push('unpremultiply=inplace=1')
  if (fade) {
    // sendcmd exposes T rounded to microseconds. Snap it to the same frame
    // clock for holds. Its nested command parser needs commas escaped twice.
    const time = `(round(T*${fps})/${fps}+(${sourceStart}))`
    const alpha = value(layer, 'opacity', time).replaceAll(',', '\\\\,')
    const name = `colorchannelmixer@layer${slot}`
    animated.push(`sendcmd=c='0 [expr] ${name} aa (${alpha})/100'`, name)
  } else if (pose.opacity !== 100) filters.push(`colorchannelmixer=aa=${pose.opacity / 100}`)
  return { transform: fixed.join(','), animation: animated.length ? ',' + animated.join(',') : '' }
}

export function layerPlacement(layer: VideoLayer, start: number, mediaOffset: number) {
  const clock = `(t-${start}+${mediaOffset})`
  const x = value(layer, 'x', clock),
    y = value(layer, 'y', clock)
  // 4:4:4 allows odd pixel coordinates. In 4:2:0 FFmpeg snaps positions
  // down to multiples of two, which can visibly shift a small layer.
  return `overlay=x='round(W*(${x})/100-w/2)':y='round(H*(${y})/100-h/2)':format=yuv444:alpha=straight`
}
