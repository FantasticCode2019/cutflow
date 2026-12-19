import type { Asset, Clip, Operation, Project, Timeline } from './types'

const epsilon = 1e-8

export function checkDetach(p: Project, t: Timeline, clip: Clip): Asset {
  const asset = p.assets.find((a) => a.id === clip.assetId)
  if (!asset || asset.kind !== 'video' || asset.still || !asset.hasAudio)
    throw Error('请选择含原声的视频片段')
  if (clip.speed !== 1) throw Error('请先将片段恢复为 1 倍速，再分离音频')
  if (
    t.music.some(
      (track) => track.detached && track.start < clip.end - epsilon && track.end > clip.start + epsilon,
    )
  )
    throw Error('此片段已分离音频，请先移除原有分离音轨')
  if (!(clip.volume > 0)) throw Error('此片段已静音，请先恢复原声音量')
  if (t.transitions?.some((tr) => tr.start < clip.end - epsilon && tr.end > clip.start + epsilon))
    throw Error('此片段与交叠转场重合，请先停用转场再分离音频')
  // A source may occur multiple times. Check the actual selection again
  // after extraction, before muting anything in the current timeline.
  if (
    !t.clips.some(
      (c) =>
        c.assetId === clip.assetId &&
        c.sourceStart === clip.sourceStart &&
        c.sourceEnd === clip.sourceEnd &&
        c.in === clip.in &&
        c.out === clip.out &&
        c.start === clip.start &&
        c.end === clip.end &&
        c.speed === clip.speed &&
        c.volume === clip.volume,
    )
  )
    throw Error('时间线已变化，请重新选择要分离的片段')
  return asset
}

export function detachAudio(p: Project, t: Timeline, clip: Clip, audio: Asset): Operation[] {
  const video = checkDetach(p, t, clip)
  if (
    audio.kind !== 'audio' ||
    !audio.hasAudio ||
    !Number.isFinite(audio.duration) ||
    Math.abs(audio.duration - video.duration) > 0.001 ||
    clip.in >= audio.duration
  )
    throw Error('分离的音频与原片时长不匹配，请重新提取')
  const range = {
    batchId: crypto.randomUUID(),
    prompt: '音画分离',
    status: 'applied' as const,
    start: clip.sourceStart,
    end: clip.sourceEnd,
  }
  return [
    { ...range, id: crypto.randomUUID(), kind: 'volume', value: 0 },
    {
      ...range,
      id: crypto.randomUUID(),
      kind: 'music',
      assetId: audio.id,
      detached: true,
      mediaOffset: clip.in,
      value: clip.volume,
    },
  ]
}
