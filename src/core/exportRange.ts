import { frameClock } from './encoding'

// Frame timestamps are measured on the full movie's clock. The first
// sample on or after the out point belongs to the following selection.
export function exportWindow(duration: number, fps: number, selection: [number, number], mode = 'movie') {
  if (mode !== 'movie' && mode !== 'flat') throw Error('仅成片视频和合成工程可导出选区')
  if (
    !Number.isFinite(duration) ||
    !Array.isArray(selection) ||
    selection.length !== 2 ||
    !selection.every(Number.isFinite) ||
    selection[0] < 0 ||
    selection[1] > duration + 1e-7 ||
    selection[0] >= selection[1]
  )
    throw Error('导出选区超出成片范围，请重新选择')
  const clock = frameClock(fps)
  const fromFrame = Math.max(0, clock.first(selection[0]))
  const toFrame = Math.min(clock.frame(duration), clock.first(selection[1]))
  if (!Number.isSafeInteger(toFrame) || fromFrame >= toFrame)
    throw Error('当前选区没有可导出的画面，请扩大选区或提高帧率')
  return { fromFrame, toFrame }
}
