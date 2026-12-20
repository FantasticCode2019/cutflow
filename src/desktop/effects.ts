import type { Asset, Operation, Timeline } from '../core/types'
import type { FrameClock } from '../core/encoding'
import { definition, parseCube, validateEffect } from '../core/effects'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { overlaySource } from './overlaySource'
import { positionCurve } from './media/positionCurve'
import { gradeRenderer } from './media/gradeLut'
import { even, seconds, stereo } from './media/format'

// Decoder packets have different sizes for the same samples (e.g. MOV vs
// FLAC). Give timed effects and both sides of the ducking compressor five
// identical blocks per 30 fps frame. Never pad the last partial block.
const audioBlocks = 'asetnsamples=n=320:p=0,asettb=1/48000,asetpts=N'
const db = (v: unknown) => Math.pow(10, Number(v) / 20).toFixed(7)
export async function composeEffects(
  t: Timeline,
  assets: Map<string, Asset>,
  graph: string[],
  addInput: (path: string) => number,
  picture: string,
  music: string[],
  width: number,
  height: number,
  dir: string,
  signal: AbortSignal,
  clock: FrameClock,
  options: { lufs?: number; wave?: boolean; preview?: { scale: number } } = {},
) {
  let sound = '[sound]'
  const grades: Operation[] = []
  const grade = gradeRenderer(graph, dir, signal, clock, t.duration)
  const effects = t.effects ?? []
  for (const [i, o] of effects.entries()) {
    validateEffect(o, assets)
    if (
      !Number.isFinite(o.start) ||
      !Number.isFinite(o.end) ||
      o.start < 0 ||
      o.end > t.duration + 1e-6 ||
      o.start >= o.end
    )
      throw Error('无效的效果时间')
    if (o.effect === 'grade') {
      grades.push(o)
      continue
    }
    // Audio and title passes are independent of the picture being graded.
    // Ignore them here, as the frame sampler omits them as well.
    if (grades.length && !['音频', '图文'].includes(definition(o.effect).group)) {
      picture = await grade(grades, picture, 'grade' + i)
      grades.length = 0
    }
    const p = o.params!
    const first = clock.first(o.start),
      after = clock.first(o.end)
    const enable = `enable='between(n,${first},${after - 1})'`
    const v = `[fx${i}]`
    const video = (chain: string) => {
      graph.push(`${picture}${chain}${v}`)
      picture = v
    }
    const audio = (chain: string) => {
      const range = `gte(t,${seconds(o.start)})*lt(t,${seconds(o.end)})`
      // Some audio filters don't accept timeline expressions. Gate the processed
      // and dry buses in opposite directions, keeping the full track clock.
      graph.push(
        `${sound}${audioBlocks},asplit=2[dry${i}][wet${i}]`,
        `[dry${i}]volume=0:enable='${range}'[bypass${i}]`,
        `[wet${i}]${chain},${audioBlocks},volume=0:enable='not(${range})'[processed${i}]`,
        `[bypass${i}][processed${i}]amix=inputs=2:duration=first:normalize=0[sfx${i}]`,
      )
      sound = `[sfx${i}]`
    }
    switch (o.effect) {
      case 'color':
        video(`eq=brightness=${p.brightness}:contrast=${p.contrast}:saturation=${p.saturation}:${enable}`)
        break
      case 'lut': {
        // Only a generated basename reaches FFmpeg's filter parser.
        const file = `table-${i}.cube`
        await writeFile(join(dir, file), parseCube(String(p.cube)), { signal })
        video(`lut3d=file=${file}:${enable},format=yuv420p`)
        break
      }
      case 'denoise':
        video(`hqdn3d=luma_spatial=${p.strength}:${enable}`)
        break
      case 'stabilize':
      case 'blur':
      case 'mosaic': {
        const full = o.effect === 'stabilize'
        const w = full ? width : even((width * Number(p.width)) / 100)
        const h = full ? height : even((height * Number(p.height)) / 100)
        if (o.tracking && after <= first) break
        // Existing masks position their top left in the free space around the
        // box. Tracked keys position its center on the whole output canvas.
        function position(axis: 'x' | 'y', size: number, extent: number) {
          if (size === extent) return 0
          if (!o.tracking) return 2 * Math.round(((size - extent) * Number(p[axis])) / 200)
          const lead = (o.tracking.offset ?? 0) + first / clock.fps - o.start
          const frame = `(round(t*${clock.fps})-${first})`
          const center = positionCurve(o.tracking.keys, axis, lead, 1 / clock.fps, after - first, frame)
          // Align both paths to 4:2:0 chroma boundaries before cropping.
          return `'2*round(clip(${size}*(${center})/100-${extent / 2},0,${size - extent})/2)'`
        }
        const x = position('x', width, w)
        const y = position('y', height, h)
        // crop and overlay use different frame counters. Give both a shared
        // timestamp with one tick per frame, including at fractional rates.
        const sync = o.tracking ? `settb=${clock.timeBase},setpts=N,` : ''
        const scale = options.preview?.scale ?? 1
        const block = Math.min(w, h, Math.max(2, Math.round(Number(p.block) * scale)))
        const filter = full
          ? `deshake=rx=${p.radius}:ry=${p.radius}:edge=mirror`
          : o.effect === 'blur'
            ? `gblur=sigma=${Number(p.sigma) * scale}`
            : `pixelize=w=${block}:h=${block}`
        // A retimed mask may span several disjoint ranges. Avoid running
        // every region's spatial filter over the full movie.
        const active = o.tracking ? ':' + enable : ''
        graph.push(
          `${picture}${sync}split[base${i}][region${i}]`,
          `[region${i}]crop=${w}:${h}:${x}:${y},${filter}${active}[mask${i}]`,
          `[base${i}][mask${i}]overlay=${x}:${y}:${enable}${v}`,
        )
        picture = v
        break
      }
      case 'camera':
      case 'pip':
      case 'key': {
        if (after <= first) break
        const a = assets.get(o.assetId!)!,
          slot = addInput(a.path)
        const offset = Number(p.offset)
        const camera = o.effect === 'camera'
        const w = camera ? width : even((width * Number(p.width)) / 100)
        const h = camera ? height : even(Math.min(height, (w * a.height) / a.width))
        const key =
          o.effect === 'key'
            ? `,format=yuva420p,chromakey=${p.color === 'green' ? '0x00FF00' : '0x0000FF'}:${p.similarity}:${p.blend}`
            : ''
        const alpha =
          camera || p.opacity === 100 ? '' : `,format=rgba,colorchannelmixer=aa=${Number(p.opacity) / 100}`
        const x = camera ? '0' : `(W-w)*${p.x}/100`,
          y = camera ? '0' : `(H-h)*${p.y}/100`
        const pad = camera ? `,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2` : ''
        const transform = `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1${pad}${key}${alpha}`
        const source = overlaySource(clock, a, offset + first / clock.fps - o.start, after - first, transform)
        graph.push(`[${slot}:V:0]${source},settb=${clock.timeBase},setpts=N+${first}[extra${i}]`)
        graph.push(`${picture}settb=${clock.timeBase},setpts=N[effectClock${i}]`)
        graph.push(`[effectClock${i}][extra${i}]overlay=x=${x}:y=${y}:${enable}${v}`)
        picture = v
        break
      }
      case 'voice':
        audio(
          `highpass=f=85,equalizer=f=3000:t=q:w=1:g=2,acompressor=threshold=0.14:ratio=3:attack=8:release=180,volume=${p.gain}dB`,
        )
        break
      case 'compressor':
        audio(`acompressor=threshold=${db(p.threshold)}:ratio=${p.ratio}:attack=10:release=200`)
        break
      case 'eq':
        audio(
          [
            ['100', p.bass],
            ['1000', p.mid],
            ['8000', p.treble],
          ]
            .map(([f, g]) => `equalizer=f=${f}:t=q:w=1:g=${g}`)
            .join(','),
        )
        break
      case 'noise':
        audio(`afftdn=nr=${p.reduction}:tn=1`)
        break
    }
  }
  if (grades.length) picture = await grade(grades, picture, 'grade' + effects.length)
  const duck = t.effects?.findLast((o) => o.effect === 'duck')?.params
  if (music.length) {
    graph.push(`${music.join('')}amix=inputs=${music.length}:duration=longest:normalize=0[bed]`)
    if (duck) {
      graph.push(
        `${sound}${audioBlocks},asplit[detector][speech]`,
        `[bed]${audioBlocks}[musicBlocks]`,
        `[musicBlocks][detector]sidechaincompress=threshold=${db(duck.threshold)}:ratio=${duck.ratio}:attack=20:release=350[ducked]`,
        '[speech][ducked]amix=inputs=2:duration=first:normalize=0[mixout]',
      )
    } else graph.push(`${sound}[bed]amix=inputs=2:duration=first:normalize=0[mixout]`)
    sound = '[mixout]'
  }
  const norm = t.effects?.findLast((o) => o.effect === 'loudness')?.params
  if (norm || options.lufs) {
    // loudnorm's short-input path can return NaNs on digital silence below
    // its three-second analysis window. Preserve every finite stereo sample.
    const guard = t.duration <= 3 ? ",aeval='if(isnan(val(ch))+isinf(val(ch)),0,val(ch))':c=same" : ''
    graph.push(
      `${sound}loudnorm=I=${norm?.lufs ?? options.lufs}:TP=${norm?.tp ?? -1}:LRA=11,aresample=48000${guard},${stereo}[normalized]`,
    )
    sound = '[normalized]'
  }
  if (options.wave) {
    const h = even(height * 0.16)
    graph.push(
      `${sound}asplit[wavein][waveout]`,
      `[wavein]showwaves=s=${width}x${h}:mode=cline:rate=${clock.rate}:colors=0xb1f775,format=rgba[wave]`,
      `${picture}[wave]overlay=x=0:y=H-h[withwave]`,
    )
    picture = '[withwave]'
    sound = '[waveout]'
  }
  return { picture, sound }
}
