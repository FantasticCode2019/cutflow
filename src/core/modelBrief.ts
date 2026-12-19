import type { Project } from './types'
import type { Brief } from './roughCut'
import { visibleCues } from './captionTranslation'
import { matchesMood, soundtrackAssets } from './finishing'
import { compile, outputSpan } from './timeline'

export function briefRequest(p: Project, brief: Brief) {
  const t = compile(p)
  const cues = visibleCues(p, t)
  const lines = cues.map((cue, id) => ({
    id,
    text: cue.text,
    duration: outputSpan(t, cue.start, cue.end).duration,
  }))
  if (!lines.length) throw Error('没有完整语句，可使用智能创作中的演示粗剪')
  const music = brief.music ? soundtrackAssets(p) : []
  const videos = brief.overlay ? p.assets.filter((a) => a.kind === 'video' && !p.sequence.includes(a.id)) : []
  const payload = {
    request: brief.prompt,
    seconds: brief.seconds,
    lines,
    music: music.map((a, id) => ({
      id,
      duration: a.duration,
      moods: ['轻快', '舒缓', '动感', '忧伤', '电影感'].filter((s) => matchesMood(a.name, s)),
    })),
    videos: videos.map((a, id) => ({ id, duration: a.duration, tags: a.visual?.tags ?? [] })),
  }
  return {
    payload,
    decode(result: unknown) {
      const { ids, track, overlays } = (result ?? {}) as {
        ids?: number[]
        track?: number | null
        overlays?: number[]
      }
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        new Set(ids).size !== ids.length ||
        ids.some((i) => !Number.isSafeInteger(i) || !lines[i])
      )
        throw Error('模型未选择有效语句')
      if (ids.reduce((total, i) => total + lines[i].duration, 0) > brief.seconds + 0.01)
        throw Error('模型选择超出了时长预算，请调整目标后重试')
      if (track != null && (!Number.isSafeInteger(track) || !music[track])) throw Error('模型选择的配乐无效')
      if (
        overlays !== undefined &&
        (!Array.isArray(overlays) || overlays.some((i) => !Number.isSafeInteger(i) || !videos[i]))
      )
        throw Error('模型选择的画面无效')
      return {
        cues: new Set(ids.map((i) => cues[i].id)),
        track: track == null ? undefined : music[track].id,
        overlays: new Set((overlays ?? []).map((i) => videos[i].id)),
      }
    },
  }
}
