import { transitionStyles } from '../core/transitions'
import { frameClock } from '../core/encoding'
import type { Timeline } from '../core/types'
import { HZ } from './media/format'

/** Inputs are the nonempty video/audio labels produced by the per-clip filters. */
export function joinClips(
  graph: string[],
  video: string[],
  audio: string[],
  timeline: Timeline,
  clock = frameClock(30),
  matchTransitionFormat = false,
) {
  const { frame, timeBase, fps } = clock
  const { clips, transitions } = timeline
  if (!transitions?.length) {
    // Shots outside a transition still pass through the same chroma
    // conversion in a continuous xfade graph. Preserve it for isolated pieces.
    const format = matchTransitionFormat ? ',format=yuv444p,format=yuv420p' : ''
    if (video.length)
      graph.push(
        `${video.join('')}concat=n=${video.length}:v=1:a=0,settb=${timeBase},setpts=N${format}[picture]`,
      )
    if (audio.length) graph.push(`${audio.join('')}concat=n=${audio.length}:v=0:a=1[sound]`)
    return
  }

  // Join contiguous fragments and hard cuts before each xfade. Video and
  // audio label counts can differ when a tiny edit rounds to zero frames.
  let clip = 0,
    v = 0,
    a = 0
  let picture = '[shotV0]',
    sound = '[shotA0]'
  for (let i = 0; i <= transitions.length; i++) {
    const until = transitions[i]?.index ?? clips.length
    if (!Number.isInteger(until) || until > clips.length || until <= clip) throw Error('转场剪切点无效')
    const v0 = v,
      a0 = a
    for (; clip < until; clip++) {
      const c = clips[clip]
      if (frame(c.end) > frame(c.start)) v++
      if (Math.round(c.end * HZ) > Math.round(c.start * HZ)) a++
    }
    if ((video.length && (v <= v0 || v > video.length)) || (audio.length && (a <= a0 || a > audio.length)))
      throw Error('转场缺少有效的音视频片段')
    // Work on integer frame and sample clocks. concat otherwise supplies
    // microsecond timestamps, which can drift over many chained overlaps.
    if (video.length)
      graph.push(
        `${video.slice(v0, v).join('')}concat=n=${v - v0}:v=1:a=0,settb=${timeBase},setpts=N,format=yuv444p[shotV${i}]`,
      )
    if (audio.length)
      graph.push(
        `${audio.slice(a0, a).join('')}concat=n=${a - a0}:v=0:a=1,asettb=1/${HZ},asetpts=N/SR/TB[shotA${i}]`,
      )
    if (!i) continue
    const { style, start, end } = transitions[i - 1]
    // Use the same absolute boundaries as both source shots. Rounding the
    // overlap length separately accumulates error when the rate changes.
    const offset = frame(start)
    const frames = frame(end) - offset
    const samples = Math.round(end * HZ) - Math.round(start * HZ)
    if (
      !Object.hasOwn(transitionStyles, style) ||
      !Number.isSafeInteger(frames) ||
      frames < 1 ||
      !Number.isSafeInteger(samples) ||
      samples < 1 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw Error('转场样式或时间无效')
    const blend = `xfade=transition=${style}:duration=${(frames / fps).toFixed(6)}:offset=${(offset / fps).toFixed(6)}`
    if (video.length) graph.push(`${picture}[shotV${i}]${blend}[mixV${i}]`)
    if (audio.length) graph.push(`${sound}[shotA${i}]acrossfade=ns=${samples}:c1=tri:c2=tri[mixA${i}]`)
    picture = `[mixV${i}]`
    sound = `[mixA${i}]`
  }
  if (video.length) graph.push(`${picture}format=yuv420p,settb=${timeBase},setpts=N[picture]`)
  if (audio.length) graph.push(`${sound}asetpts=N/SR/TB[sound]`)
}
