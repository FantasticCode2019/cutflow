import { resolve } from 'node:path'
import { recordingsByClip } from '../../core/detach'
import type { Music } from '../../core/types'
import { HZ, seconds, stereo } from './format'
import { audibleBus, mixEnvelope } from './mixEnvelope'
import { checkRange, type RenderGraph } from './renderGraph'

function tempo(speed: number) {
  // Avoid atempo's sample skipping above 2x and its lower limit of 0.5x.
  if (speed === 1) return ''
  if (speed < 0.5) return `,atempo=0.5,atempo=${speed * 2}`
  if (speed > 2) return `,atempo=2,atempo=${speed / 2}`
  return `,atempo=${speed}`
}

const sourceAudio = (
  slot: number,
  from: number,
  to: number,
  speed: number,
  volume: number,
  envelope: string,
) =>
  `[${slot}:a:0]atrim=start=${seconds(from)}:end=${seconds(to)},asetpts=PTS-${seconds(from)}/TB,` +
  `aresample=${HZ}:first_pts=0,${stereo}${tempo(speed)},volume=${volume}${envelope},apad`

// Register detached recordings before the main sources. The returned mixer
// appends each clip's audio next to its video, before any crossfade joins.
export function prepareClipAudio({ timeline, assets, graph, addInput, span }: RenderGraph) {
  const sound = audibleBus(timeline.mixer, 'sound')
  const dialogue = audibleBus(timeline.mixer, 'recording')
  const recordings = dialogue ? recordingsByClip(timeline) : new Map<number, Music[]>()
  const recordingInputs = new Map<string, number>()
  const floating: string[] = []
  function recording(take: Music) {
    const slot = recordingInputs.get(resolve(assets.get(take.assetId)!.path))!
    const offset = take.mediaOffset ?? 0
    const speed = take.speed ?? 1
    // Trim before atempo. Padding a short source must never fetch samples
    // from the following deletion or loop the beginning of the recording.
    return sourceAudio(
      slot,
      offset,
      offset + (take.end - take.start) * speed,
      speed,
      take.volume,
      mixEnvelope(timeline.mixer, 'recording', take.start, take.end),
    )
  }
  for (const track of timeline.music) {
    if (!dialogue || !track.detached) continue
    const asset = assets.get(track.assetId)
    if (!asset?.hasAudio) throw new Error('分离音频缺少音轨')
    span(track.start, track.end)
    checkRange(track.speed ?? 1, 0.25, 4)
    checkRange(track.volume, 0, 1)
    checkRange(track.mediaOffset ?? 0, 0, asset.duration)
    const path = resolve(asset.path)
    if (!recordingInputs.has(path)) recordingInputs.set(path, addInput(path))
    if (track.floating) {
      const delay = Math.round(track.start * HZ)
      const count = Math.round(track.end * HZ) - delay
      if (count <= 0 || track.volume === 0) continue
      const label = `[floating${floating.length}]`
      graph.push(
        `${recording(track)},atrim=end_sample=${count},asetpts=N/SR/TB,adelay=${delay}S:all=1${label}`,
      )
      floating.push(label)
    }
  }

  function mixClip(i: number, sourceSlot: number, hasAudio: boolean) {
    const clip = timeline.clips[i]
    // Round absolute sample positions, including for cuts shorter than a video frame.
    const samples = Math.round(clip.end * HZ) - Math.round(clip.start * HZ)
    if (samples <= 0) return
    const tracks: string[] = []
    if (sound && hasAudio && clip.volume > 0)
      tracks.push(
        sourceAudio(
          sourceSlot,
          clip.in,
          clip.out,
          clip.speed,
          clip.volume,
          mixEnvelope(timeline.mixer, 'sound', clip.start, clip.end),
        ),
      )
    for (const take of recordings.get(i) ?? []) {
      const count = Math.round(take.end * HZ) - Math.round(take.start * HZ)
      if (count <= 0 || take.volume === 0) continue
      const delay = Math.round(take.start * HZ) - Math.round(clip.start * HZ)
      const source = recording(take)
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
  // Moved takes run independently of shot boundaries. Mix into dialogue
  // after the crossfades, before voice effects and the music ducking sidechain.
  mixClip.appendFloating = () => {
    if (floating.length)
      graph.push(
        `[sound]${floating.join('')}amix=inputs=${1 + floating.length}:duration=first:normalize=0[sound]`,
      )
  }
  return mixClip
}

// Music loops independently of source cuts. composeEffects combines the
// resulting labels with the joined clip audio after timed effects.
export function appendMusic({ timeline, assets, graph, addInput, span }: RenderGraph) {
  const mix: string[] = []
  if (!audibleBus(timeline.mixer, 'music')) return mix
  for (const track of [...timeline.music].sort((a, b) => a.start - b.start)) {
    if (track.detached) continue
    const asset = assets.get(track.assetId)
    if (!asset?.hasAudio) throw new Error('背景音乐缺少音轨')
    span(track.start, track.end)
    checkRange(track.volume, 0, 1)
    const slot = addInput(asset.path, 'loop')
    graph.push(
      `[${slot}:a:0]atrim=start=${seconds(track.mediaOffset ?? 0)}:duration=${seconds(track.end - track.start)},asetpts=PTS-STARTPTS,${stereo},` +
        `volume=${track.volume}${mixEnvelope(timeline.mixer, 'music', track.start, track.end)},adelay=${Math.round(track.start * HZ)}S:all=1[m${slot}]`,
    )
    mix.push(`[m${slot}]`)
  }

  return mix
}
