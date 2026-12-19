import type { FrameClock } from '../core/encoding'
import type { Asset } from '../core/types'
import { holdStill } from './stills'

// Layer, camera and chroma-key cuts may land between two input frames.
// Keep the visible frame at the cut even when the source has a VFR gap.
export function overlaySource(
  clock: FrameClock,
  asset: Asset,
  sourceStart: number,
  frames: number,
  transform: string,
) {
  if (asset.still) return holdStill(transform, frames, clock.timeBase)
  return (
    `settb=1/${clock.hz},setpts=PTS-STARTPTS-${clock.ticks(sourceStart)},tpad=stop_mode=clone:stop=-1,` +
    `fps=${clock.rate}:start_time=0:round=up,trim=end_frame=${frames},${transform}`
  )
}
