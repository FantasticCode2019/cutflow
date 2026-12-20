import { translationCues } from './captionTranslation'
import { checkProject, editSnapshot } from './document'
import { editFps } from './editClock'
import { sliceMixer } from './mixer'
import { layerDuration } from './stickers'
import { compile, outputSpan, validateOutputCuts, type OutputCut } from './timeline'
import type { Project, Timeline, Variant } from './types'

export type ShortPick = {
  title: string
  reason: string
  /** Anchors on the original, uncut sequence. */
  start: number
  end: number
  /** Playback seconds after cuts, overlaps and speed changes. */
  outputStart: number
  outputEnd: number
  text: string
}
type Options = { count: number; seconds: number; prompt?: string }
const eps = 1e-8

function label(value: unknown, max: number, field: string) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > max ||
    /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)
  )
    throw Error('短片' + field + '需为 1 至 ' + max + ' 字的单行文字')
  return value.trim()
}

function normalized(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{Cf}\s]/gu, '')
}

function indexTranscript(project: Project, timeline: Timeline) {
  // Disabled captions and partial word cuts must never be disclosed to a model.
  const cues = translationCues(project, timeline)
  if (!cues.length) throw Error('请先识别语音或导入逐字稿，成片中至少需要一句完整可见的语句')
  const visible = new Set(cues)
  const skipped = (project.transcript ?? []).filter(
    (c) => !visible.has(c) && outputSpan(timeline, c.start, c.end).duration > eps,
  )

  function resolve(rows: unknown, count: number, seconds: number) {
    if (!Array.isArray(rows) || !rows.length || rows.length > count)
      throw Error('请提供 1 至 ' + count + ' 条短片建议')
    const picks: ShortPick[] = []
    const titles = new Set<string>()
    const texts = new Set<string>()
    for (const row of rows) {
      if (
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        Object.keys(row).some((key) => !['first', 'last', 'title', 'reason'].includes(key))
      )
        throw Error('短片建议格式无效')
      const { first, last } = row
      if (
        !Number.isSafeInteger(first) ||
        !Number.isSafeInteger(last) ||
        first < 0 ||
        first > last ||
        last >= cues.length
      )
        throw Error('短片首末语句编号无效')
      const title = label(row.title, 30, '标题')
      const reason = label(row.reason, 200, '理由')
      const start = cues[first].start,
        end = cues[last].end
      const { start: outputStart, end: outputEnd, duration } = outputSpan(timeline, start, end)
      if (duration < 1 / editFps(timeline.fps) - eps || duration > seconds + eps)
        throw Error('短片至少需要一帧画面，且包含停顿的总时长不能超过 ' + seconds + ' 秒')
      if (
        skipped.some((c) => c.start < end - eps && c.end > start + eps) ||
        cues.some((c, i) =>
          i < first ? c.end > start + eps : i > last ? c.start < end - eps : c.end > end + eps,
        )
      )
        throw Error('短片跨过隐藏或不完整的语句，请重新选择完整范围')
      if (
        picks.some(
          (p) =>
            (start < p.end - eps && end > p.start + eps) ||
            (outputStart < p.outputEnd - eps && outputEnd > p.outputStart + eps),
        )
      )
        throw Error('短片时间范围重叠，请重新选择不同片段')
      const text = cues
        .slice(first, last + 1)
        .map((c) => c.text)
        .join('\n')
      const key = normalized(text),
        name = normalized(title)
      if (!key || !name || titles.has(name) || texts.has(key)) throw Error('短片标题或内容为空或重复')
      titles.add(name)
      texts.add(key)
      picks.push({ title, reason, start, end, outputStart, outputEnd, text })
    }
    return picks
  }
  return { cues, resolve }
}

export function shortsRequest(project: Project, { count, seconds, prompt = '' }: Options) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 10) throw Error('短片数量需为 1 至 10 的整数')
  if (!Number.isFinite(seconds) || seconds < 5 || seconds > 180)
    throw Error('每条短片时长上限需在 5 至 180 秒之间')
  if (typeof prompt !== 'string' || prompt.length > 500 || prompt.includes('\0'))
    throw Error('短片要求需为 500 字以内的文字')
  const timeline = compile(project)
  const { cues, resolve } = indexTranscript(project, timeline)
  const lines = cues.map((cue, id) => {
    const { start, end } = outputSpan(timeline, cue.start, cue.end)
    return { id, text: cue.text, start, end }
  })
  const payload = { count, seconds, prompt: prompt.trim(), lines }
  if (JSON.stringify(payload).length > 320000) throw Error('逐字稿过长，请先缩小剪辑范围再生成短片')
  return {
    payload,
    decode(raw: unknown) {
      if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        !Object.hasOwn(raw, 'shorts') ||
        Object.keys(raw).length !== 1
      )
        throw Error('模型未返回有效的短片建议')
      return resolve((raw as { shorts: unknown }).shorts, count, seconds)
    },
  }
}

// Timed media runs on its own playback clock. An edge cut would otherwise
// restart music or a sticker at the first frame of every short.
function rebaseMedia(edit: Variant, project: Project, timeline: Timeline, pick: ShortPick) {
  if (edit.mixer) {
    edit.mixer = sliceMixer(edit.mixer, pick.outputStart, pick.outputEnd)
    for (const channel of Object.values(edit.mixer)) {
      // Adding boundary samples around a full 64-key envelope can exceed
      // the project limit. A constant tail already holds its nearest key.
      const keys = channel.keys
      if (keys.length > 64 && keys[0].gain === keys[1].gain) keys.shift()
      if (keys.length > 64 && keys.at(-1)!.gain === keys.at(-2)!.gain) keys.pop()
    }
  }
  const assets = new Map(project.assets.map((a) => [a.id, a]))
  for (const op of edit.operations) {
    if (
      op.status !== 'applied' ||
      !op.assetId ||
      op.detached ||
      op.start >= pick.start ||
      op.end <= pick.start
    )
      continue
    const media = assets.get(op.assetId)!
    const elapsed = pick.outputStart - outputSpan(timeline, op.start, op.end).start
    if (elapsed <= eps) continue
    if (op.kind === 'music') op.mediaOffset = ((op.mediaOffset ?? 0) + elapsed) % media.duration
    else if (op.kind === 'overlay') {
      const offset = (op.mediaOffset ?? 0) + elapsed
      if (offset >= layerDuration(media, op.layer) - eps) op.status = 'disabled'
      else op.mediaOffset = offset
    } else if (op.kind === 'effect') {
      const offset = Number(op.params?.offset ?? 0) + elapsed
      if (offset >= media.duration - eps) op.status = 'disabled'
      else op.params = { ...op.params, offset }
    }
  }
}

export function createShortVersions(project: Project, picks: ShortPick[]): Variant[] {
  if (!Array.isArray(picks) || !picks.length || picks.length > 10) throw Error('请勾选 1 至 10 条短片')
  if ((project.versions?.length ?? 0) + picks.length > 30)
    throw Error('每个工程最多保留 30 个方案，请减少勾选数量或删除旧方案')
  const timeline = compile(project)
  const { cues, resolve } = indexTranscript(project, timeline)
  // Revalidate reviewed picks against the current edit before saving anything.
  const checked = resolve(
    picks.map((p) => ({
      first: cues.findIndex((c) => c.start === p?.start),
      last: cues.findLastIndex((c) => c.end === p?.end),
      title: p?.title,
      reason: p?.reason,
    })),
    10,
    180,
  )
  return checked.map((pick, i) => {
    const current = picks[i]
    if (
      pick.text !== current.text ||
      pick.outputStart !== current.outputStart ||
      pick.outputEnd !== current.outputEnd
    )
      throw Error('逐字稿或时间线已变化，请重新生成短片')
    const edit: Variant = {
      id: crypto.randomUUID(),
      name: pick.title,
      ...structuredClone(editSnapshot(project)),
    }
    const cuts: OutputCut[] = []
    function cut(start: number, end: number, from: number, to: number) {
      if (end - start <= eps) return
      cuts.push({
        start,
        end,
        op: {
          id: crypto.randomUUID(),
          kind: 'cut',
          status: 'applied',
          start: from,
          end: to,
          prompt: '提取短片 · ' + pick.title,
        },
      })
    }
    cut(0, pick.outputStart, timeline.clips[0].sourceStart, pick.start)
    cut(pick.outputEnd, timeline.duration, pick.end, timeline.clips.at(-1)!.sourceEnd)
    validateOutputCuts(project, timeline, cuts)
    rebaseMedia(edit, project, timeline, pick)
    edit.operations.push(...cuts.map((c) => c.op))
    const result = checkProject({
      ...project,
      ...editSnapshot(edit),
      assistant: undefined,
      versions: undefined,
    })
    if (Math.abs(result.duration - (pick.outputEnd - pick.outputStart)) > eps)
      throw Error('短片边界改变了转场时长，请调整剪辑后重试')
    return edit
  })
}
