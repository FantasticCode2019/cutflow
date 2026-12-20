import { ParameterError } from './parameters'
import type { Music } from './types'

export const HZ = 48_000
export const busNames = { sound: '原声', recording: '分离音频', music: '音乐' }
export type AudioBus = keyof typeof busNames
export type VolumeKey = { time: number; gain: number }
export type MixChannel = { gain: number; muted: boolean; solo: boolean; keys: VolumeKey[] }
export type Mixer = Partial<Record<AudioBus, MixChannel>>
export const defaultChannel = (): MixChannel => ({ gain: 1, muted: false, solo: false, keys: [] })
const buses = Object.keys(busNames) as AudioBus[]
const level = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1
export function validateMixer(m: unknown): asserts m is Mixer {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw Error('混音设置无效')
  for (const [bus, c] of Object.entries(m as Mixer)) {
    if (
      !Object.hasOwn(busNames, bus) ||
      !c ||
      typeof c !== 'object' ||
      Array.isArray(c) ||
      !level(c.gain) ||
      typeof c.muted !== 'boolean' ||
      typeof c.solo !== 'boolean' ||
      Object.keys(c).some((k) => !Object.hasOwn(defaultChannel(), k)) ||
      !Array.isArray(c.keys) ||
      c.keys.length > 64
    )
      throw Error('混音轨或音量无效，每轨最多 64 个关键帧')
    let previous = -1
    for (const [index, key] of c.keys.entries()) {
      if (
        !key ||
        Object.keys(key).some((k) => k !== 'time' && k !== 'gain') ||
        !Number.isSafeInteger(Math.round(key.time * HZ)) ||
        !Number.isFinite(key.time) ||
        key.time < 0 ||
        key.time <= previous ||
        !level(key.gain)
      )
        throw new ParameterError(
          'keys[' + index + ']' + (key && level(key.gain) ? '.time' : '.gain'),
          '音量关键帧需按时间递增，音量范围是 0 到 1',
        )
      previous = key.time
    }
  }
}
export function envelope(keys: VolumeKey[], time: number) {
  if (!keys.length) return 1
  if (time <= keys[0].time) return keys[0].gain
  if (time >= keys[keys.length - 1].time) return keys[keys.length - 1].gain
  let a = 0,
    b = keys.length - 1
  while (a + 1 < b) {
    const mid = (a + b) >> 1
    if (keys[mid].time <= time) a = mid
    else b = mid
  }
  const from = keys[a],
    to = keys[b]
  return from.gain + (to.gain - from.gain) * ((time - from.time) / (to.time - from.time))
}
export function silenced(m: Mixer | undefined, bus: AudioBus) {
  return !!m && (!!m[bus]?.muted || (!m[bus]?.solo && buses.some((b) => m[b]?.solo)))
}
// Skip decoding only when the entire channel is silent. A single zero key
// can be the beginning of a fade and still needs the underlying source.
export function audibleBus(mixer: Mixer | undefined, bus: AudioBus) {
  const channel = mixer?.[bus]
  return (
    !silenced(mixer, bus) &&
    channel?.gain !== 0 &&
    (!channel?.keys.length || channel.keys.some((key) => key.gain > 0))
  )
}

export function mixGain(m: Mixer | undefined, bus: AudioBus, time: number) {
  if (!m) return 1
  if (silenced(m, bus)) return 0
  const c = m[bus]
  return c ? c.gain * envelope(c.keys, time) : 1
}

// Anchor cropped envelopes at both edges. Keeping only the keys strictly
// inside a proof tile would restart a long fade when the cache is reused.
export function sliceMixer(m: Mixer, start: number, end: number) {
  const scoped: Mixer = {}
  for (const bus of buses) {
    const c = m[bus]
    if (!c) continue
    const keys =
      c.keys.length && end > start
        ? [
            { time: 0, gain: envelope(c.keys, start) },
            ...c.keys
              .filter((k) => k.time > start && k.time < end)
              .map((k) => ({ ...k, time: k.time - start })),
            { time: end - start, gain: envelope(c.keys, end) },
          ]
        : []
    scoped[bus] = { ...c, keys }
  }
  return scoped
}

export function shiftedRecording(take: Music, seconds: number, duration: number): Music[] {
  if (!seconds) return [take]
  const start = Math.max(0, take.start + seconds),
    end = Math.min(duration, take.end + seconds)
  if (end - start < 1 / HZ) return []
  const lead = Math.max(0, -(take.start + seconds)) * (take.speed ?? 1)
  return [
    {
      ...take,
      floating: true,
      start,
      end,
      mediaOffset: (take.mediaOffset ?? 0) + lead,
      sourceStart: take.sourceStart === undefined ? undefined : take.sourceStart + lead,
    },
  ]
}
