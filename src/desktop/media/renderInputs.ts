import { frameClock } from '../../core/encoding'
import { exportWindow } from '../../core/exportRange'
import { renderInputs } from '../../core/renderInputs'
import type { Asset, Timeline } from '../../core/types'

export { renderInputs }

export function requireOnline(assets: Asset[], scope: string) {
  const missing = assets.filter((a) => a.offline)
  if (missing.length)
    throw Error(scope + '使用了离线素材，请先重新连接 · ' + missing.map((a) => a.name).join('、'))
}

export function movieSources(assets: Asset[], timeline: Timeline, fps: number, selection?: [number, number]) {
  const window = selection === undefined ? undefined : exportWindow(timeline.duration, fps, selection)
  const scope = renderInputs(assets, timeline, frameClock(fps), window)
  const sources = assets.filter((a) => scope.ids.has(a.id))
  requireOnline(sources, selection ? '选区' : '全片')
  return sources
}
