import { frameClock } from './encoding'

export const commonRates = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
export const projectRates = [
  ...new Set([...commonRates, ...Array.from({ length: 37 }, (_, i) => i + 24)]),
].sort((a, b) => a - b)
export const editFps = (label = 30) => frameClock(label).fps

export function frameTime(t: { duration: number; fps?: number }, time: number) {
  if (time <= 0) return 0
  if (time >= t.duration) return t.duration
  const rate = editFps(t.fps)
  return Math.min(t.duration, Math.round(time * rate) / rate)
}

// Stepping off an unaligned time must land on the nearest frame in the
// requested direction. A fractional NTSC label is not an exact clock.
export function stepFrame(t: { duration: number; fps?: number }, time: number, direction: number) {
  const rate = editFps(t.fps)
  const pos = direction > 0 ? Math.floor(time * rate + 1e-7) + 1 : Math.ceil(time * rate - 1e-7) - 1
  return Math.max(0, Math.min(t.duration, pos / rate))
}
