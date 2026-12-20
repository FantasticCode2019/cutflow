import { mixGain, type AudioBus, type Mixer } from '../../core/mixer'
import { HZ, stereo } from './format'

type Point = { sample: number; gain: number }

export { audibleBus } from '../../core/mixer'

// aeval's n counts individual samples, independent of decoder packet sizes.
// A balanced expression evaluates only one ramp and has logarithmic depth.
function ramp(points: Point[], left: number, right: number): string {
  if (right - left > 1) {
    const mid = (left + right) >> 1
    return `if(lt(n,${points[mid].sample}),${ramp(points, left, mid)},${ramp(points, mid, right)})`
  }
  const a = points[left],
    b = points[right]
  if (a.gain === b.gain || a.sample === b.sample) return String(b.gain)
  return `${a.gain}+(${b.gain - a.gain})*((n-${a.sample})/${b.sample - a.sample})`
}

// Each decoder starts at sample zero. Anchor the envelope at the rounded
// absolute boundaries shared by the clip joins, delays and export window.
export function mixEnvelope(mixer: Mixer | undefined, bus: AudioBus, start: number, end: number) {
  if (!mixer) return ''
  const first = Math.round(start * HZ),
    after = Math.round(end * HZ)
  const gain = mixGain(mixer, bus, first / HZ)
  const points: Point[] = [{ sample: 0, gain }]
  for (const key of mixer[bus]?.keys ?? []) {
    const at = key.time * HZ
    if (at > first && at < after) points.push({ sample: at - first, gain: mixGain(mixer, bus, key.time) })
  }
  points.push({ sample: after - first, gain: mixGain(mixer, bus, after / HZ) })
  if (points.every((point) => point.gain === gain)) return gain === 1 ? '' : `,volume=${gain}`
  return `,aeval='val(ch)*(${ramp(points, 0, points.length - 1)})':c=same,${stereo}`
}
