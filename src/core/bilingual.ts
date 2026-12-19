import { captionOps } from './transcript'
import type { Cue, Operation, Project } from './types'

export type CaptionLayout = 'source-first' | 'translation-first' | 'source' | 'translation'

/** Each translation is used at most once, on the original sequence clock.
 * A weak overlap or a tie is left for the editor to resolve manually. */
export function alignTranslations(source: Cue[], input: Cue[]) {
  const byTime = (a: Cue, b: Cue) => a.start - b.start || a.end - b.end
  const lines = [...source].sort(byTime)
  const groups = new Map<string, string[]>()
  const unmatched: Cue[] = []
  let first = 0
  const eps = 1e-8
  for (const part of [...input].sort(byTime)) {
    while (first < lines.length && lines[first].end <= part.start) first++
    let best: Cue | undefined
    let overlap = 0
    let delta = Infinity
    for (let i = first; i < lines.length && lines[i].start < part.end; i++) {
      const line = lines[i]
      const shared = Math.min(line.end, part.end) - Math.max(line.start, part.start)
      if (shared + eps < (part.end - part.start) / 2 || shared <= 0) continue
      const offset = Math.abs(part.start - line.start) + Math.abs(part.end - line.end)
      const tied = Math.abs(shared - overlap) <= eps
      if (shared > overlap + eps || (tied && offset < delta - eps)) {
        best = line
        overlap = shared
        delta = offset
      } else if (tied && Math.abs(offset - delta) <= eps) best = undefined
    }
    if (!best) unmatched.push(part)
    else {
      const group = groups.get(best.id) ?? []
      group.push(part.text.trim())
      groups.set(best.id, group)
    }
  }
  const translations = new Map<string, string>()
  for (const [id, group] of groups) translations.set(id, group.join(' '))
  return { translations, unmatched }
}

/** Reopen existing captions without adding a second persisted transcript.
 * Match the entire original cue, including any line breaks it already had. */
export function readTranslations(project: Project) {
  const captions = new Map(
    project.operations.filter((op) => op.kind === 'caption' && op.cueId).map((op) => [op.cueId, op.text]),
  )
  const translations = new Map<string, string>()
  let layout: CaptionLayout | undefined
  for (const cue of project.transcript ?? []) {
    const text = captions.get(cue.id)
    if (!text || text === cue.text) continue
    if (text.startsWith(cue.text + '\n')) {
      layout ??= 'source-first'
      translations.set(cue.id, text.slice(cue.text.length + 1))
    } else if (text.endsWith('\n' + cue.text)) {
      layout ??= 'translation-first'
      translations.set(cue.id, text.slice(0, -cue.text.length - 1))
    } else {
      layout ??= 'translation'
      translations.set(cue.id, text)
    }
  }
  return { translations, layout: layout ?? 'source-first' }
}

export function captionText(source: string, translated: string, layout: CaptionLayout) {
  const text = translated.trim()
  if (!text || layout === 'source') return source
  if (layout === 'translation') return text
  return layout === 'source-first' ? source + '\n' + text : text + '\n' + source
}

/** Only change the display text. Preserve manual captions, disabled states,
 * timing, styling and IDs referenced by other edits or conversation turns. */
export function bilingualCaptions(
  project: Project,
  translations: ReadonlyMap<string, string>,
  layout: CaptionLayout,
): Operation[] {
  const cues = project.transcript ?? []
  const linked = new Set<string>()
  const texts = new Map(cues.map((c) => [c.id, captionText(c.text, translations.get(c.id) ?? '', layout)]))
  const operations = project.operations.map((op) => {
    if (op.kind !== 'caption' || !op.cueId || !texts.has(op.cueId)) return op
    linked.add(op.cueId)
    const text = texts.get(op.cueId)!
    return op.text === text ? op : { ...op, text }
  })
  const missing = cues.filter((c) => !linked.has(c.id)).map((c) => ({ ...c, text: texts.get(c.id)! }))
  return operations.concat(captionOps(missing))
}

/** A correction to a plain generated caption also corrects its transcript.
 * Once a separate subtitle has been written, edits only share the timing. */
export function syncCaption(cue: Cue, previous: Operation | undefined, change: Operation): Cue {
  const text = !previous || previous.text === cue.text ? change.text! : cue.text
  const next = { ...cue, text, start: change.start, end: change.end }
  if (text !== cue.text || change.start !== cue.start || change.end !== cue.end) delete next.words
  return next
}
