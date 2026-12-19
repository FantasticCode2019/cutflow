import { resolve } from 'node:path'
import { recordingsByClip } from '../../core/detach'
import { HZ, seconds, stereo } from './format'
import { checkRange, type RenderGraph } from './renderGraph'

function tempo(speed: number) {
  // Avoid atempo's sample skipping above 2x and its lower limit of 0.5x.
  if (speed === 1) return ''
  if (speed < 0.5) return `,atempo=0.5,atempo=${speed * 2}`
  if (speed > 2) return `,atempo=2,atempo=${speed / 2}`
  return `,atempo=${speed}`
}

const sourceAudio = (slot: number, from: number, to: number, speed: number, volume: number) =>
  `[${slot}:a:0]atrim=start=${seconds(from)}:end=${seconds(to)},asetpts=PTS-${seconds(from)}/TB,` +
  `aresample=${HZ}:first_pts=0,${stereo}${tempo(speed)},volume=${volume},apad`

// Register detached recordings before the main sources. The returned mixer
// appends each clip's audio next to its video, before any crossfade joins.
export function prepareClipAudio({ timeline, assets, graph, addInput, span }: RenderGraph) {
  const recordings = recordingsByClip(timeline)
  const recordingInputs = new Map<string, number>()
  for (const track of timeline.music) {
    if (!track.detached) continue
    const asset = assets.get(track.assetId)
    if (!asset?.hasAudio) throw new Error('分离音频缺少音轨')
    span(track.start, track.end)
    checkRange(track.speed ?? 1, 0.25, 4)
    checkRange(track.volume, 0, 1)
    checkRange(track.mediaOffset ?? 0, 0, asset.duration)
    const path = resolve(asset.path)
    if (!recordingInputs.has(path)) recordingInputs.set(path, addInput(path))
  }

  return function mixClip(i: number, sourceSlot: number, hasAudio: boolean) {
    const clip = timeline.clips[i]
    // Round absolute sample positions, including for cuts shorter than a video frame.
    const samples = Math.round(clip.end * HZ) - Math.round(clip.start * HZ)
    if (samples <= 0) return
    const tracks: string[] = []
    if (hasAudio && clip.volume > 0)
      tracks.push(sourceAudio(sourceSlot, clip.in, clip.out, clip.speed, clip.volume))
    for (const take of recordings.get(i) ?? []) {
      const count = Math.round(take.end * HZ) - Math.round(take.start * HZ)
      if (count <= 0 || take.volume === 0) continue
      const delay = Math.round(take.start * HZ) - Math.round(clip.start * HZ)
      const slot = recordingInputs.get(resolve(assets.get(take.assetId)!.path))!
      const offset = take.mediaOffset ?? 0
      const speed = take.speed ?? 1
      // Trim before atempo. Padding a short source must never fetch samples
      // from the following deletion or loop the beginning of the recording.
      const source = sourceAudio(slot, offset, offset + (take.end - take.start) * speed, speed, take.volume)
      tracks.push(
        count === samples ? source : `${source},atrim=end_sample=${count},adelay=${delay}S:all=1,apad`,
      )
    }
    if (!tracks.length) tracks.push(`anullsrc=r=${HZ}:cl=stereo,${stereo}`)
    const labels = tracks.map((track, j) => {
      const label = tracks.length === 1 ? `[a${i}]` : `[a${i}_${j}]`
      graph.push(`${track},atrim=end_sample=${samples},asetpts=N/SR/TB${label}`)
      return label
    })
    if (labels.length > 1) graph.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0[a${i}]`)

    return `[a${i}]`
  }
}

// Music loops independently of source cuts. composeEffects combines the
// resulting labels with the joined clip audio after timed effects.
export function appendMusic({ timeline, assets, graph, addInput, span }: RenderGraph) {
  const mix: string[] = []
  for (const track of [...timeline.music].sort((a, b) => a.start - b.start)) {
    if (track.detached) continue
    const asset = assets.get(track.assetId)
    if (!asset?.hasAudio) throw new Error('背景音乐缺少音轨')
    span(track.start, track.end)
    checkRange(track.volume, 0, 1)
    const slot = addInput(asset.path, 'loop')
    graph.push(
      `[${slot}:a:0]atrim=start=${seconds(track.mediaOffset ?? 0)}:duration=${seconds(track.end - track.start)},asetpts=PTS-STARTPTS,${stereo},` +
        `volume=${track.volume},adelay=${Math.round(track.start * HZ)}S:all=1[m${slot}]`,
    )
    mix.push(`[m${slot}]`)
  }

  return mix
}
