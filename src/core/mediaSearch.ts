import { sourceSpans } from './sequence'
import type { Cue, Project } from './types'
import { locateWords } from './wordTiming'

// All ranges in this index are half-open seconds in the original media file.
// Neither the output clock nor an occurrence's position in the edit is stored.
export type SearchSpan = { start: number; end: number }
export type SearchLine = SearchSpan & { text: string; speaker?: string }
export type SearchIndex = {
  assetId: string
  shots: SearchLine[]
  speech: SearchLine[]
  shotRanges: SearchSpan[]
  speechRanges: SearchSpan[]
  error?: string
}
export type MediaHit = SearchSpan & {
  assetId: string
  shot?: string
  speech?: string
  speaker?: string
  score: number
}

const eps = 1e-8
const byTime = (a: SearchSpan, b: SearchSpan) => a.start - b.start || a.end - b.end
const key = (s: SearchSpan) => Math.round(s.start * 1e6) + '/' + Math.round(s.end * 1e6)
const folded = (value: string) => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')

function valid(span: SearchSpan, duration: number) {
  return (
    Number.isFinite(span.start) &&
    span.start >= 0 &&
    span.end - span.start > eps &&
    span.end <= duration + eps
  )
}

function distinct(lines: SearchLine[], duration: number) {
  // The project transcript takes precedence over a linked caption, a repeated
  // occurrence and the same dialogue from a prior ASR run.
  const seen = new Map<string, SearchLine>()
  for (const line of lines) {
    if (!valid(line, duration) || !line.text.trim()) continue
    const id = key(line) + '/' + folded(line.text)
    const prior = seen.get(id)
    if (!prior || (!prior.speaker && line.speaker))
      seen.set(id, {
        start: line.start,
        end: Math.min(line.end, duration),
        text: line.text.trim(),
        ...(line.speaker && { speaker: line.speaker }),
      })
  }
  return [...seen.values()].sort(byTime)
}

function coverage(spans: SearchSpan[], duration: number) {
  const ranges: SearchSpan[] = []
  for (const s of spans.sort(byTime)) {
    if (!valid(s, duration)) continue
    const end = Math.min(s.end, duration)
    const last = ranges.at(-1)
    if (last && s.start <= last.end + eps) last.end = Math.max(last.end, end)
    else ranges.push({ start: s.start, end })
  }
  return ranges
}

// Binary search rather than restarting from the beginning of a long sequence
// for every transcript line. Overlapping and unsorted cues are both legal.
function firstAfter(spans: SearchSpan[], time: number) {
  let lo = 0,
    hi = spans.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (spans[mid].end <= time + eps) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function buildMediaIndex(p: Project, cached: SearchIndex[]): SearchIndex[] {
  const videos = p.assets.filter((a) => a.kind === 'video' && !a.still)
  const index = new Map<string, SearchIndex>()
  for (const a of videos)
    index.set(a.id, { assetId: a.id, shots: [], speech: [], shotRanges: [], speechRanges: [] })
  const spans = sourceSpans(p)
  function project(cue: Pick<Cue, 'start' | 'end' | 'text' | 'speaker' | 'words'>) {
    let i = firstAfter(spans, cue.start)
    const words = cue.words && spans[i]?.end < cue.end - eps ? locateWords(cue.text, cue.words) : undefined
    for (; i < spans.length && spans[i].start < cue.end - eps; i++) {
      const span = spans[i],
        result = index.get(span.asset.id)
      if (!result) continue
      let start = Math.max(cue.start, span.start),
        end = Math.min(cue.end, span.end),
        text = cue.text
      if (words) {
        const first = firstAfter(words, start - cue.start)
        if (!words[first] || cue.start + words[first].start >= end - eps) continue
        let last = first
        while (words[last + 1] && cue.start + words[last + 1].start < end - eps) last++
        text = cue.text.slice(words[first].from, words[last].until)
        start = Math.max(start, cue.start + words[first].start)
        end = Math.min(end, cue.start + words[last].end)
      }
      result.speech.push({
        start: span.in + (start - span.start),
        end: Math.min(span.out, span.in + (end - span.start)),
        text,
        ...(cue.speaker && { speaker: cue.speaker }),
      })
    }
  }
  // An applied caption may reference a transcript sentence or be authored on
  // its own. Do not add the unsplit caption a second time across a file cut.
  const sentences = new Set<string>()
  for (const cue of p.transcript ?? []) {
    sentences.add(key(cue) + '/' + folded(cue.text))
    project(cue)
  }
  for (const op of p.operations) {
    if (op.kind !== 'caption' || op.status !== 'applied' || !op.text) continue
    if (sentences.has(key(op) + '/' + folded(op.text))) continue
    project({ start: op.start, end: op.end, text: op.text })
  }

  for (const part of cached) {
    const entry = index.get(part.assetId)
    if (!entry) continue
    for (const shot of part.shots) entry.shots.push(shot)
    for (const line of part.speech) entry.speech.push(line)
    for (const span of part.shotRanges) entry.shotRanges.push(span)
    for (const span of part.speechRanges) entry.speechRanges.push(span)
    if (part.error) entry.error = part.error
  }
  for (const asset of videos) {
    const entry = index.get(asset.id)!
    entry.shots = distinct(entry.shots, asset.duration)
    entry.speech = distinct(entry.speech, asset.duration)
    // Explicit cache windows may cover silence. Project-only cues provide
    // evidence for their own text intervals, never for a whole occurrence.
    entry.shotRanges = coverage([...entry.shotRanges, ...entry.shots], asset.duration)
    entry.speechRanges = coverage([...entry.speechRanges, ...entry.speech], asset.duration)
  }
  return [...index.values()]
}

const plain = (text: string) =>
  folded(text)
    .replace(/(?<=[a-z])['’](?=[a-z])/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
const clean = (text: string) => plain(text).replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '')

// Speech and pictures are distinct conditions when explicitly requested.
// Keep literal searches (including "展示", "讲到") usable on their own.
const pairedChinese =
  /^(?:请|帮我|搜索|找出|找|在|当)*(?:讲到|说到|谈到|提到|提及)(.+?)(?:的时候|时)(?:候)?[, ]*(?:画面)?(?:展示|显示|出现|呈现|看到|切到)了?(.+)$/u
const pairedEnglish = /^(?:say|saying|says|mentions?|mentioning) (.+?) while (?:showing|displaying) (.+)$/
const tokenizer = new Intl.Segmenter('zh', { granularity: 'word' })
function terms(text: string) {
  const result = new Set<string>()
  for (const part of tokenizer.segment(plain(text))) if (part.isWordLike) result.add(part.segment)
  return [...result]
}

function queryPlan(query: string) {
  let text = folded(query)
  const clock = text.match(/(?:^|\s)(?:(\d+):)?(\d+):([0-5]\d(?:[.,]\d{1,3})?)(?=\s|$)/)
  let time: number | undefined
  if (clock) {
    const [, hours, minutes, seconds] = clock
    time = Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds.replace(',', '.'))
    if (hours && +minutes > 59) return
    text = text.replace(clock[0], ' ').trim()
  }
  if (!text) return { time, phrase: '', speech: [], shot: [], paired: false }
  const pair = text.match(pairedChinese) ?? text.match(pairedEnglish)
  const phrase = clean(text)
  if (!phrase) return
  const speech = terms(pair?.[1] ?? text)
  const shot = pair ? terms(pair[2]) : speech
  if (!speech.length || !shot.length) return
  return { time, phrase, speech, shot, paired: !!pair }
}

export function mediaTerms(query: string) {
  const plan = queryPlan(query)
  return plan ? [...new Set([...plan.shot, ...plan.speech])] : []
}

type Candidate = { line: SearchLine; matches: string[]; score: number }
function candidates(lines: SearchLine[], terms: string[], phrase: string, time?: number) {
  const found: Candidate[] = []
  for (const line of lines) {
    if (time !== undefined && (line.start > time + eps || line.end <= time + eps)) continue
    if (!terms.length) {
      found.push({ line, matches: [], score: 0 })
      continue
    }
    const body = clean(line.text)
    const text = line.speaker ? clean(line.speaker) + ' ' + body : body
    // Allow English word prefixes, but avoid matching "rain" in "train".
    const matches = terms.filter((term) => {
      let at = text.indexOf(term)
      if (!/^[a-z0-9]/.test(term)) return at >= 0
      while (at > 0 && /[a-z0-9]/.test(text[at - 1])) at = text.indexOf(term, at + 1)
      return at >= 0
    })
    if (!matches.length) continue
    const score = body === phrase || text === phrase ? 100 : text.includes(phrase) ? 95 : 85
    found.push({ line, matches, score })
  }
  return found
}

export function searchMedia(
  index: SearchIndex[],
  query: string,
  kind: 'all' | 'shot' | 'speech' = 'all',
): MediaHit[] {
  const plan = queryPlan(query)
  if (!plan) return []
  const results: MediaHit[] = []
  for (const section of index) {
    const { assetId } = section
    const speech = kind === 'shot' ? [] : candidates(section.speech, plan.speech, plan.phrase, plan.time)
    const shots = kind === 'speech' ? [] : candidates(section.shots, plan.shot, plan.phrase, plan.time)
    const hits: MediaHit[] = []
    const byRange = new Map<string, MediaHit>()
    const combine = kind === 'all' && plan.paired
    for (const { line, score, matches } of shots) {
      if (combine || matches.length !== plan.shot.length) continue
      const hit = { assetId, start: line.start, end: line.end, shot: line.text, score }
      byRange.set(key(line), hit)
      hits.push(hit)
    }
    const joins = new Set<string>()
    let cursor = 0
    for (const { line, score, matches } of speech) {
      const detail = { speech: line.text, ...(line.speaker && { speaker: line.speaker }) }
      if (!combine && matches.length === plan.speech.length) {
        const hit = byRange.get(key(line))
        if (hit && !hit.speech) Object.assign(hit, detail, { score: Math.max(hit.score, score) })
        else hits.push({ assetId, start: line.start, end: line.end, ...detail, score })
        continue
      }
      if (kind !== 'all' || (combine && matches.length !== plan.speech.length)) continue
      // Sorted, contiguous shot windows allow a single forward sweep. A
      // touching endpoint or a similar frame in another file never qualifies.
      while (cursor < shots.length && shots[cursor].line.end <= line.start + eps) cursor++
      for (let i = cursor; i < shots.length && shots[i].line.start < line.end - eps; i++) {
        const shot = shots[i]
        if (
          combine
            ? shot.matches.length !== plan.shot.length
            : shot.matches.length === plan.shot.length ||
              new Set([...matches, ...shot.matches]).size !== plan.shot.length
        )
          continue
        const start = Math.max(line.start, shot.line.start),
          end = Math.min(line.end, shot.line.end)
        if (end - start <= eps) continue
        // The original speech index and a trimmed transcript can have
        // different sentence bounds yet yield exactly the same intersection.
        const id = JSON.stringify([key({ start, end }), shot.line.text, line.text, line.speaker])
        if (joins.has(id)) continue
        joins.add(id)
        hits.push({ assetId, start, end, ...detail, shot: shot.line.text, score: 110 })
      }
    }
    for (const hit of hits.sort(byTime)) results.push(hit)
  }
  return results.sort((a, b) => b.score - a.score)
}
