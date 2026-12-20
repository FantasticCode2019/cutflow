import { bRollAssets } from './mediaRoles'
import { sourceSpans } from './sequence'
import { outputSpan, toSource, validateAll } from './timeline'
import { visualMentions, visualPhrase } from './visual'
import type { Asset, Operation, Project, Timeline } from './types'

type Finish = 'motion' | 'fade' | 'music' | 'overlay'
type Span = { start: number; end: number }
type Placement = Span & { assetId?: string; value?: number }
const EPS = 1e-8
const byStart = (a: Span, b: Span) => a.start - b.start
const overlaps = (a: Span, b: Span) => a.start < b.end - EPS && b.start < a.end - EPS

// The compiler also creates clip boundaries for volume, zoom and speed
// changes. Only visible picture cuts and explicit splits are transitions.
function joins(project: Project, t: Timeline) {
  const splits = new Set(
    project.operations.filter((o) => o.kind === 'split' && o.status === 'applied').map((o) => o.start),
  )
  for (const span of sourceSpans(project)) splits.add(span.start)
  return t.clips
    .slice(1)
    .filter((clip, i) => {
      const prev = t.clips[i]
      return (
        prev.assetId !== clip.assetId ||
        Math.abs(prev.out - clip.in) > EPS ||
        clip.sourceStart - prev.sourceEnd > EPS ||
        splits.has(clip.sourceStart)
      )
    })
    .map((c) => c.start)
}

const generic = new Set(
  'clip video broll roll footage stock music bgm audio the and for with 镜头 素材 视频 画面 补充 背景 音乐 配乐'.split(
    ' ',
  ),
)
function terms(text: string) {
  const clean = text
    .normalize('NFKC')
    .replace(/背景音乐|补充画面|视频素材/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
  const words = new Set<string>()
  for (const token of clean.match(/[a-z]+|\p{Script=Han}+/gu) ?? []) {
    if (/^[a-z]/.test(token)) {
      if (token.length > 1) words.add(token)
    } else {
      const chars = [...token]
      for (let i = 1; i < chars.length; i++) words.add(chars[i - 1] + chars[i])
    }
  }
  for (const word of generic) words.delete(word)
  return words
}

function matches(name: Set<string>, text: Set<string>) {
  let count = 0
  for (const word of name) if (text.has(word)) count++
  return count
}

const moods = [
  /轻快|欢快|愉快|活泼|明快|开心|upbeat|sunny|happy|cheerful|playful|bright/i,
  /平静|安静|舒缓|轻柔|温柔|放松|治愈|宁静|慢节奏|calm|ambient|chill|soft|relax|soothing|lo[-_ ]?fi|gentle/i,
  /动感|热血|活力|激昂|快节奏|energetic|dynamic|dance|sport|rock|action/i,
  /忧伤|悲伤|伤感|低沉|melanchol|sad|sorrow/i,
  /电影感|宏大|史诗|cinematic|epic|orchestral/i,
]
export function matchesMood(name: string, request: string) {
  return moods.some((re) => re.test(request) && re.test(name))
}
function namedAssets(assets: Asset[], prompt: string) {
  const request = terms(prompt)
  const name = prompt.normalize('NFKC').toLowerCase()
  return assets.map((asset) => {
    const base = asset.name.replace(/\.[^.]+$/, '').normalize('NFKC')
    const words = terms(base)
    const stem = base.toLowerCase()
    const explicit =
      name.includes(asset.name.normalize('NFKC').toLowerCase()) ||
      (stem.length >= 2 &&
        words.size > 0 &&
        (/^[a-z]+$/.test(stem) ? request.has(stem) : name.includes(stem)))
    return { asset, words, priority: explicit ? 20 : Math.min(matches(words, request), 5) }
  })
}

// Never choose a detached recording as background music. The source can
// include dialogue the editor has deliberately cut out of the timeline.
export function soundtrackAssets(project: Project) {
  const recordings = new Set(
    [project, ...(project.versions ?? [])].flatMap((edit) =>
      edit.operations.filter((o) => o.detached).map((o) => o.assetId),
    ),
  )
  return project.assets.filter(
    (a) => a.kind === 'audio' && a.hasAudio && a.duration > 0 && !a.recording && !recordings.has(a.id),
  )
}

function soundtrack(project: Project, t: Timeline, prompt: string, allowed?: ReadonlySet<string>) {
  const audio = soundtrackAssets(project).filter((a) => !allowed || allowed.has(a.id))
  if (!audio.length) throw new Error('请先导入音频素材，可在文件名中标注轻快或舒缓等风格')
  const ranked = namedAssets(audio, prompt).map(({ asset, priority }) => {
    const mood = matchesMood(asset.name, prompt)
    const fit = Math.min(asset.duration, t.duration) / Math.max(asset.duration, t.duration)
    const score = priority + (mood ? 6 : 0) + fit + (asset.duration >= t.duration ? 0.25 : 0)
    return { asset, score }
  })
  const best = ranked.sort((a, b) => b.score - a.score)[0].asset
  return [{ start: 0, end: t.duration, assetId: best.id, value: 0.18 }]
}

// Find a full-length gap closest to the desired start. A text match must
// remain over its own line even if another overlay has already claimed space.
function freeStart(t: Timeline, taken: Span[], target: number, length: number, line?: Span) {
  let cursor = 0
  let nearest: number | undefined
  for (const span of [...taken, { start: t.duration, end: t.duration }]) {
    if (span.start - cursor >= length - EPS) {
      const start = Math.max(cursor, Math.min(target, span.start - length))
      if (
        (!line || overlaps({ start, end: start + length }, line)) &&
        (nearest === undefined || Math.abs(start - target) < Math.abs(nearest - target))
      )
        nearest = start
    }
    cursor = Math.max(cursor, span.end)
  }
  return nearest
}

function overlayTags(text: string) {
  const match = text
    .replace(/[。！!，, ]/g, '')
    .match(/^(?:自动)?(?:匹配|添加|插入)(.*?)(?:补充画面|画面|b-?roll)$/i)
  if (match) return match[1] ? visualPhrase(match[1]) : []
}

export function isOverlayRequest(text: string) {
  return overlayTags(text) !== undefined
}

function bRoll(
  project: Project,
  t: Timeline,
  prompt: string,
  existing: Placement[],
  allowed?: ReadonlySet<string>,
) {
  const used = new Set(existing.map((e) => e.assetId))
  const required = overlayTags(prompt) ?? []
  const videos = bRollAssets(project).filter(
    (a) =>
      (!allowed || allowed.has(a.id)) &&
      !used.has(a.id) &&
      required.every((tag) => a.visual?.tags.includes(tag)),
  )
  if (!videos.length)
    throw new Error(
      '请先导入尚未用于主轨或补充画面的' + (required.length ? required.join('、') + '素材' : '视频素材'),
    )
  const lines = (project.transcript ?? [])
    .map((cue) => ({
      ...outputSpan(t, cue.start, cue.end),
      words: terms(cue.text),
      tags: visualMentions(cue.text),
    }))
    .filter((c) => c.end - c.start > EPS)
    .sort(byStart)
  const ranked = namedAssets(videos, prompt)
    .map(({ asset, priority, words }) => {
      const options = lines
        .map((line) => ({
          line,
          score:
            matches(words, line.words) + line.tags.filter((tag) => asset.visual?.tags.includes(tag)).length,
        }))
        .filter((m) => m.score > 0)
        .sort((a, b) => b.score - a.score)
      return { asset, options, score: priority + (options[0]?.score ?? 0) }
    })
    .sort((a, b) => b.score - a.score)
  // When matches exist, don't fill the remaining slots with unrelated footage.
  const candidates = ranked[0].score > 0 ? ranked.filter((item) => item.score > 0) : ranked
  // A subsequent slow-down can make an old raw cue longer than its footage.
  // Reserve only what the compiler can actually show, including queued clips.
  const durations = new Map(project.assets.map((asset) => [asset.id, asset.duration]))
  const taken: Span[] = existing
    .map(({ start, end, assetId }) => ({
      start,
      end: Math.min(end, start + (durations.get(assetId!) ?? Infinity)),
    }))
    .sort(byStart)
  const plans: Placement[] = []
  const anchors = lines.length ? lines.map((l) => l.start) : joins(project, t)
  const slots = Math.min(8, candidates.length)
  for (const candidate of candidates) {
    if (plans.length >= slots) break
    const { asset, options } = candidate
    const length = Math.min(3, asset.duration, t.duration)
    let start: number | undefined
    for (const { line } of options) {
      start = freeStart(t, taken, line.start, length, line)
      if (start !== undefined) break
    }
    if (!options.length) {
      const target = Math.max(0, ((plans.length + 0.5) * t.duration) / slots - length / 2)
      const nearest = anchors.reduce(
        (best, point) => (Math.abs(point - target) < Math.abs(best - target) ? point : best),
        Infinity,
      )
      const anchor = Math.abs(nearest - target) <= t.duration / (2 * slots) ? nearest : target
      start = freeStart(t, taken, anchor, length)
    }
    if (start === undefined) continue
    const plan = { start, end: Math.min(t.duration, start + length), assetId: asset.id }
    plans.push(plan)
    taken.push(plan)
    taken.sort(byStart)
  }
  if (!plans.length) throw new Error('当前时间线没有足够的空位，请先调整已有补充画面')
  return plans.sort(byStart)
}

export function finishingOps(
  project: Project,
  timeline: Timeline,
  kind: Finish,
  prompt: string,
  allowed?: ReadonlySet<string>,
): Operation[] {
  if (!timeline.duration || !timeline.clips.length) throw new Error('请先在时间线上保留一段视频')
  const t = timeline
  const existing = project.operations
    .filter((o) => o.kind === kind && !o.detached && !o.layer && o.status !== 'disabled')
    .map((o) => ({
      ...outputSpan(t, o.start, o.end),
      assetId: o.assetId,
    }))
    .filter((e) => e.end - e.start > EPS)
  let plans: Placement[]
  if (kind === 'music') {
    if (existing.length) throw new Error('时间线中已有配乐，请先停用或移除已有音乐，避免重复混音')
    plans = soundtrack(project, t, prompt, allowed)
  } else if (kind === 'overlay') {
    plans = bRoll(project, t, prompt, existing, allowed)
  } else if (kind === 'fade') {
    const points = joins(project, t)
    plans = []
    for (const [i, point] of points.entries()) {
      const half = Math.min(
        0.25,
        (point - (points[i - 1] ?? 0)) / 2,
        ((points[i + 1] ?? t.duration) - point) / 2,
      )
      const span = { start: point - half, end: point + half }
      if (half >= 0.06 && !existing.some((e) => overlaps(e, span))) plans.push(span)
    }
    if (!plans.length) throw new Error('没有适合添加转场的切点，请先分割片段或添加其他视频')
  } else {
    // Each compiled clip has its own animation clock. End the zoom at a
    // picture cut so a volume change cannot introduce a visible jump back.
    const endings = new Set([...joins(project, t), t.duration])
    plans = t.clips
      .filter((c) => endings.has(c.end) && c.end - c.start >= 1 && !existing.some((e) => overlaps(e, c)))
      .map((c) => ({ start: c.start, end: c.end, value: 1.08 }))
    if (!plans.length) throw new Error('请保留至少一秒且尚未添加动态缩放的片段')
  }
  const operations = plans.map(({ start, end, ...fields }): Operation => {
    return {
      id: crypto.randomUUID(),
      kind,
      status: 'pending',
      prompt,
      start: toSource(t, start),
      end: toSource(t, end, 'left'),
      ...fields,
    }
  })
  validateAll(operations, project)
  return operations
}
