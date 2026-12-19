import { translationLanguages } from './captionTranslation'
import { validTiming } from './wordTiming'
import { outputSpan } from './timeline'
import type { Cue, Operation, Timeline } from './types'

const MAX_SECONDS = Number.MAX_SAFE_INTEGER / 1000
const byStart = (a: Cue, b: Cue) => a.start - b.start

export function speakerName(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)) return
  const name = value.trim()
  if (name && name.length <= 40) return name
}

/** Check original-sequence anchors, independently of current cuts and playback speed. */
export function validateTranscript(cues: Cue[], duration: number): void {
  if (!Array.isArray(cues) || !Number.isFinite(duration) || duration < 0) {
    throw new Error('逐字稿或原片时长无效')
  }
  const ids = new Set<string>()
  cues.forEach((cue, i) => {
    const label = `逐字稿第 ${i + 1} 条`
    if (!cue || typeof cue.id !== 'string' || !cue.id.trim() || ids.has(cue.id)) {
      throw new Error(label + '编号为空或重复')
    }
    ids.add(cue.id)
    if (typeof cue.text !== 'string' || !cue.text.trim() || cue.text.includes('\0')) {
      throw new Error(label + '没有有效文字')
    }
    if (cue.speaker !== undefined && speakerName(cue.speaker) !== cue.speaker)
      throw new Error(label + '说话人名称无效，请输入 1 至 40 个字符')
    const { start, end } = cue
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start <= 1e-8) {
      throw new Error(label + '时间无效，结束时间必须晚于开始时间')
    }
    if (cue.words !== undefined && !validTiming(cue.words, cue.text, end - start))
      throw Error(label + '字词时间无效')
    if (
      cue.translations !== undefined &&
      (!cue.translations ||
        Array.isArray(cue.translations) ||
        typeof cue.translations !== 'object' ||
        Object.entries(cue.translations).some(
          ([k, v]) =>
            !Object.hasOwn(translationLanguages, k) || typeof v !== 'string' || !v.trim() || v.includes('\0'),
        ))
    )
      throw Error(label + '多语言译文无效')
    if (end > duration + 1e-8) throw new Error(label + '超出原片时长，请核对字幕与素材是否匹配')
  })
}

function seconds(value: string, index: number) {
  const parts = value.match(/^(?:(\d+):)?([0-5]?\d):([0-5]\d)[,.](\d{1,3})$/)
  if (!parts) throw new Error(`第 ${index} 条字幕的时间格式无效，请使用 00:00:01,250 或 00:01.250`)
  const whole = Number(parts[1] ?? 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3])
  return (whole * 1000 + Number(parts[4].padEnd(3, '0'))) / 1000
}

// The editor stores plain text, with the original line breaks but no VTT positioning or inline timing.
function plainText(input: string) {
  const entities: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    nbsp: ' ',
    quot: '"',
    apos: "'",
    '#39': "'",
  }
  return input
    .replace(/<\/?(?:b|i|u|c|v|ruby|rt|lang|font)(?:[.\s][^<>]*)?>|<\d[\d:]*\.\d{3}>/gi, '')
    .replace(/&(amp|lt|gt|nbsp|quot|apos|#39);/g, (_, key: string) => entities[key])
    .trim()
}

// A VTT voice annotation is metadata. Explicit SRT prefixes remain visible
// as authored. Never assign a whole line of dialogue to one of several voices.
function cueSpeaker(body: string, text: string) {
  const voices = [...body.matchAll(/<v(?:\.[^\s<>]+)?[ \t]([^<>\n]*)>/gi)]
  if (voices.length) {
    if (plainText(body.slice(0, voices[0].index))) return
    const names = new Set(voices.map((v) => speakerName(plainText(v[1]))))
    return names.size === 1 ? names.values().next().value : undefined
  }
  const role =
    /^[\[【]?((?:speaker|说话人|发言人|主持人|嘉宾|采访者|受访者)(?:[ _-]?(?:\d+|[a-z甲乙丙丁]))?)\s*[:：\]】]/i
  const labels = text.split('\n').map((line) => {
    const start = line.replace(/^[-–—]\s*/, '')
    return start.match(/^[\[【]([^\]】]+)[\]】]\s*[:：]/)?.[1] ?? start.match(role)?.[1]
  })
  if (labels.every((label) => !label || label === labels[0])) return speakerName(labels[0])
}

export function parseSrt(input: string): Cue[] {
  if (typeof input !== 'string' || input.includes('\0'))
    throw new Error('请导入 UTF-8 编码的 SRT 或 WebVTT 文件')
  const blocks = input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n(?:[ \t]*\n)+/)
  const cues: Cue[] = []
  for (const block of blocks) {
    if (!block || /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(block.trimStart())) continue
    const lines = block.split('\n').map((line) => line.trim())
    const header = /^WEBVTT(?:\s|$)/i.test(lines[0])
    // Some SRT writers omit the blank line between numbered cues. Only another
    // timestamp starts a cue, so literal arrows in a subtitle are preserved.
    const markers = lines.flatMap((line, i) => (/^\d+:[\d:.,]*\s*-->/.test(line) ? [i] : []))
    if (header && !markers.length) continue
    if (!markers.length || (!header && markers[0] > 1)) {
      throw new Error(`第 ${cues.length + 1} 条字幕缺少时间行，请检查 SRT 或 WebVTT 格式`)
    }
    markers.forEach((line, i) => {
      const index = cues.length + 1
      const match = lines[line].match(/^(\S+?)\s*-->\s*(\S+)(?:\s+.*)?$/)
      if (!match) throw new Error(`第 ${index} 条字幕的时间行不完整`)
      const body = lines.slice(line + 1, markers[i + 1])
      if (i + 1 < markers.length && body.length > 1 && /^\d+$/.test(body.at(-1)!)) body.pop()
      const raw = body.join('\n')
      const text = plainText(raw)
      const speaker = cueSpeaker(raw, text)
      cues.push({
        id: crypto.randomUUID(),
        start: seconds(match[1], index),
        end: seconds(match[2], index),
        text,
        ...(speaker && { speaker }),
      })
    })
  }
  if (!cues.length) throw new Error('没有找到字幕，请选择包含时间码和文字的 SRT 或 WebVTT 文件')
  validateTranscript(cues, MAX_SECONDS)
  return cues.sort(byStart)
}

function stamp(ms: number) {
  const pad = (n: number, width = 2) => String(Math.floor(n)).padStart(width, '0')
  return `${pad(ms / 3600000)}:${pad((ms / 60000) % 60)}:${pad((ms / 1000) % 60)},${pad(ms % 1000, 3)}`
}

/** Pass the compiled caption track to serialize final-output timings. */
export function serializeSrt(cues: Cue[]): string {
  validateTranscript(cues, MAX_SECONDS)
  return [...cues]
    .sort(byStart)
    .map(({ start, end, text }, i) => {
      const a = Math.round(start * 1000)
      const b = Math.max(a + 1, Math.round(end * 1000))
      const body = text
        .trim()
        .replace(/\r\n?/g, '\n')
        .replace(/\n(?:[ \t]*\n)+/g, '\n')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
      return `${i + 1}\n${stamp(a)} --> ${stamp(b)}\n${body}\n`
    })
    .join('\n')
}

export function captionOps(cues: Cue[]): Operation[] {
  return cues.map(({ id, start, end, text }) => ({
    id: crypto.randomUUID(),
    cueId: id,
    kind: 'caption',
    status: 'applied',
    start,
    end,
    text,
  }))
}

export function transcriptCuts(cues: Cue[], prompt: string): Operation[] {
  return cues.map(({ id, start, end }) => ({
    id: crypto.randomUUID(),
    cueId: id,
    kind: 'cut',
    status: 'applied',
    start,
    end,
    prompt,
  }))
}

function normalized(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, ' ')
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '')
    .trim()
}

function hesitation(line: string) {
  return (
    !!line &&
    line.split(' ').every((token) => /^(?:[嗯呃唔啊]+|u+h*m+|u+h+|er+m*|hm+|m+m|mhm|ah+)$/u.test(token))
  )
}

/** Without word-level timings, only propose isolated, whole cues. */
export function fillerCues(cues: Cue[]): Cue[] {
  const sorted = [...cues].sort(byStart)
  let previous = ''
  let occupiedUntil = 0
  return sorted.filter((cue, i) => {
    const line = normalized(cue.text)
    const isolated = cue.start >= occupiedUntil && cue.end <= (sorted[i + 1]?.start ?? Infinity)
    const sentence = line.length >= 4 && /[ \p{Script=Han}]/u.test(line)
    const repeated = sentence && line === previous && cue.start - occupiedUntil <= 2
    previous = line
    occupiedUntil = Math.max(occupiedUntil, cue.end)
    return isolated && (hesitation(line) || repeated)
  })
}

// Chinese bigrams and English content words keep ranking local and deterministic
// without a tokenizer, a model, or any access to the media itself.
const common = new Set(
  'the and for you your are this that have with from then just like well 一个 我们 这个 那个 然后 就是 大家'.split(
    ' ',
  ),
)
function terms(line: string) {
  const words = new Set<string>()
  for (const part of line.match(/\p{Script=Han}+|[a-z]+|\d+/gu) ?? []) {
    if (/\p{Script=Han}/u.test(part)) {
      const chars = [...part]
      for (let i = 1; i < chars.length; i++) words.add(chars[i - 1] + chars[i])
    } else if (part.length >= 2 || /\d/.test(part)) words.add(part)
  }
  for (const word of common) words.delete(word)
  return words
}

/** Return source cues in narrative order. The budget is in edited playback seconds. */
export function suggestHighlights(cues: Cue[], timeline: Timeline, seconds: number): Cue[] {
  if (!(seconds > 0) || !Number.isFinite(seconds)) return []
  const ranked = []
  for (const cue of cues) {
    const { duration } = outputSpan(timeline, cue.start, cue.end)
    if (duration <= 1e-8 || duration > seconds + 1e-8) continue
    const line = normalized(cue.text)
    if (hesitation(line) || /^(?:music|applause|laughter|silence|音乐|掌声|笑声|静音)$/.test(line)) continue
    const words = terms(line)
    if (!words.size) continue
    const informative =
      /关键|重点|步骤|方法|注意|解决|示例|演示|结果|结论|例如|\b(?:key|step|tip|result|example|solution)\b/.test(
        line,
      )
    const greeting =
      /大家好|欢迎收看|感谢观看|点赞关注|\b(?:hello|welcome|subscribe|thanks for watching)\b/.test(line)
    const score =
      ((Math.log2(1 + words.size) + Number(informative) + 0.5 * Number(/\d/.test(line))) /
        Math.sqrt(Math.max(1, duration))) *
      (greeting ? 0.25 : 1)
    ranked.push({ cue, duration, words, score, line })
  }
  ranked.sort((a, b) => b.score - a.score || byStart(a.cue, b.cue))
  const chosen: Cue[] = []
  const seen = new Set<string>()
  const covered = new Set<string>()
  let remaining = seconds
  for (const item of ranked) {
    if (item.duration > remaining + 1e-8 || seen.has(item.line)) continue
    const fresh = [...item.words].filter((word) => !covered.has(word)).length
    if (item.words.size >= 4 && fresh / item.words.size < 0.2) continue
    chosen.push(item.cue)
    seen.add(item.line)
    for (const word of item.words) covered.add(word)
    remaining -= item.duration
    if (remaining <= 1e-8) break
  }
  return chosen.sort(byStart)
}
