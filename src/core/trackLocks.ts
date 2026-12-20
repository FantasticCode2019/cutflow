import { silenced } from './mixer'
import type { Operation, Project, Timeline } from './types'

export type TrackId = 'video' | 'sound' | 'caption' | 'effect' | 'music' | 'recording' | `layer-${number}`
export function validateTrackLocks(locks: unknown) {
  if (locks === undefined) return
  if (
    !Array.isArray(locks) ||
    locks.length > 10 ||
    new Set(locks).size !== locks.length ||
    Array.from(locks).some(
      (id) =>
        typeof id !== 'string' || !/^(video|sound|caption|effect|music|recording|layer-[1-4])$/.test(id),
    )
  ) {
    throw Error('无效的锁定轨道')
  }
}
export const layerTrack = (n: number): TrackId => `layer-${n}`
export const trackLabel = (id: TrackId) =>
  id.startsWith('layer-')
    ? '叠加 ' + id.slice(6)
    : (
        {
          video: '视频',
          sound: '原声',
          caption: '字幕',
          effect: '效果',
          music: '音乐',
          recording: '分离音频',
        } as Record<string, string>
      )[id]

export function trackFor(op: Operation): TrackId {
  if (op.layer) return layerTrack(op.layer.track)
  switch (op.kind) {
    case 'caption':
      return 'caption'
    case 'volume':
      return 'sound'
    case 'cut':
    case 'speed':
    case 'split':
    case 'reframe':
    case 'zoom':
      return 'video'
    case 'music':
      return op.detached ? 'recording' : 'music'
    default:
      return 'effect'
  }
}

// Check source commands as well as their presentation time. E.g. trimming
// the video may move a locked subtitle without changing its saved command.
function projection(p: Project, t: Timeline, id: TrackId) {
  const ops = p.operations.filter((op) => trackFor(op) === id)
  switch (id) {
    case 'video':
      return [p.ratio, p.sequence, p.ranges, ops, t.transitions]
    case 'sound':
      return [
        p.mixer?.sound,
        silenced(p.mixer, 'sound'),
        p.sequence,
        p.ranges,
        ops,
        p.operations.filter((o) => ['speed', 'cut'].includes(o.kind)),
        t.transitions,
      ]
    case 'caption':
      return [ops, t.captions]
    case 'music':
      return [p.mixer?.music, silenced(p.mixer, 'music'), ops, t.music.filter((c) => !c.detached)]
    case 'recording':
      return [p.mixer?.recording, silenced(p.mixer, 'recording'), ops, t.music.filter((c) => c.detached)]
    case 'effect':
      return [
        ops,
        t.effects,
        t.transitions,
        t.fades,
        t.overlays?.filter((o) => !o.layer) ?? [],
        t.clips.filter((c) => c.motion).map((c) => [c.start, c.end, c.motion, c.motionRange]),
      ]
    default:
      return [ops, t.overlays?.filter((o) => o.layer && layerTrack(o.layer.track) === id) ?? []]
  }
}

export function checkTrackLocks(
  locked: ReadonlySet<TrackId>,
  p: Project,
  t: Timeline,
  next: Project,
  after: Timeline,
) {
  for (const id of locked) {
    if (JSON.stringify(projection(p, t, id)) !== JSON.stringify(projection(next, after, id)))
      throw Error(trackLabel(id) + '轨已锁定，请先解锁。此次修改未应用。')
  }
}
