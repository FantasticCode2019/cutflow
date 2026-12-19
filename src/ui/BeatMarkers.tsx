import { useSyncExternalStore } from 'react'
import type { Asset, Music } from '../core/types'

// Playback hints are session data. An edit, reimport, or a source trim
// must not leave stale markers against a different piece of music.
type Marks = { offset: number; beats: number[] }
const marks = new WeakMap<Asset, Marks>()
const listeners = new Set<() => void>()
function subscribe(cb: () => void) {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
export function publishBeats(asset: Asset, marksForAsset?: Marks) {
  if (marksForAsset) marks.set(asset, marksForAsset)
  else marks.delete(asset)
  listeners.forEach((fn) => fn())
}
export function BeatMarkers({ asset, cue }: { asset: Asset; cue: Music }) {
  const marksForAsset = useSyncExternalStore(subscribe, () => marks.get(asset))
  if (!marksForAsset) return null
  const start = cue.mediaOffset ?? 0
  const length = cue.end - cue.start
  const lines = marksForAsset.beats
    .map((t) => t + marksForAsset.offset - start)
    .filter((t) => t >= 0 && t < length)
  if (!lines.length) return null
  return (
    <svg
      className="beat-marks"
      aria-hidden="true"
      viewBox="0 0 10000 10"
      preserveAspectRatio="none"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        pointerEvents: 'none',
        width: '100%',
        height: 6,
        opacity: 0.9,
      }}
    >
      <path
        stroke="currentColor"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
        d={lines.map((t) => 'M' + Math.round((10000 * t) / length) + ' 0v10').join('')}
      />
    </svg>
  )
}
