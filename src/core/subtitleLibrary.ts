import { bilingualCaptions, readTranslations, type CaptionLayout } from './bilingual'
import { translationLanguages, type TranslationLanguage as Language } from './captionTranslation'
import type { Project, Cue } from './types'

type Unpaired = Pick<Cue, 'text' | 'start' | 'end'>
export type SubtitleLibrary = {
  target: Language
  layout: CaptionLayout
  unmatched: Partial<Record<Language, Unpaired[]>>
}
type Edition = { translations: Map<string, string>; unmatched: Cue[] }

export function validateLibrary(book?: SubtitleLibrary) {
  if (book === undefined) return
  const invalid = new Error('字幕语言或未匹配译文无效')
  if (
    !book ||
    !Object.hasOwn(translationLanguages, book.target) ||
    !['source-first', 'translation-first', 'translation', 'source'].includes(book.layout) ||
    !book.unmatched ||
    typeof book.unmatched !== 'object' ||
    Array.isArray(book.unmatched)
  )
    throw invalid
  for (const [language, lines] of Object.entries(book.unmatched)) {
    if (!Object.hasOwn(translationLanguages, language) || !Array.isArray(lines)) throw invalid
    for (const line of lines) {
      if (
        !line ||
        !Number.isFinite(line.start) ||
        !Number.isFinite(line.end) ||
        line.start < 0 ||
        line.end <= line.start ||
        typeof line.text !== 'string' ||
        !line.text.trim() ||
        line.text.includes('\0')
      )
        throw invalid
    }
  }
}

export function editions(p: Project) {
  const { translations, layout } = readTranslations(p)
  const target = p.subtitleLibrary?.target ?? 'en'
  const sets = new Map<Language, Edition>()
  for (const code of Object.keys(translationLanguages) as Language[]) {
    const values = new Map<string, string>()
    for (const c of p.transcript ?? []) if (c.translations?.[code]) values.set(c.id, c.translations[code]!)
    const unused = p.subtitleLibrary?.unmatched[code] ?? []
    sets.set(code, {
      translations: values,
      unmatched: unused.map((c) => ({ ...c, id: crypto.randomUUID() })),
    })
  }
  // Older files only have display text. Also keep direct edits to the
  // displayed translation when the editor is opened after a timeline edit.
  for (const [id, value] of translations) sets.get(target)!.translations.set(id, value)
  return { sets, target, layout: p.subtitleLibrary?.layout ?? layout }
}

function snapshot(p: Project, sets: Map<Language, Edition>, target: Language, layout: CaptionLayout) {
  const transcript = p.transcript?.map((cue) => {
    const translations: NonNullable<Cue['translations']> = {}
    for (const [code, set] of sets) {
      const text = set.translations.get(cue.id)?.trim()
      if (text) translations[code] = text
    }
    const updated = { ...cue }
    delete updated.translations
    if (Object.keys(translations).length) updated.translations = translations
    return updated
  })
  const unmatched: SubtitleLibrary['unmatched'] = {}
  for (const [code, set] of sets)
    if (set.unmatched.length)
      unmatched[code] = set.unmatched.map(({ start, end, text }) => ({ start, end, text }))
  return { transcript, subtitleLibrary: { target, layout, unmatched } }
}

export function saveEditions(
  p: Project,
  sets: Map<Language, Edition>,
  target: Language,
  layout: CaptionLayout,
) {
  const operations = bilingualCaptions(p, sets.get(target)!.translations, layout)
  return { ...snapshot(p, sets, target, layout), operations }
}

export function translationExport(p: Project, values: Map<string, string>, target: Language) {
  const operations = bilingualCaptions(p, values, 'translation').filter(
    (o) => o.kind !== 'caption' || (o.cueId && values.get(o.cueId)?.trim()),
  )
  return { ...p, operations, name: p.name + '-' + target }
}

// A new recognizer assigns fresh IDs. Only transfer translations where
// normalized source text AND time both agree, with a unique match both ways.
export function rematchTranslations(p: Project, cues: Cue[]) {
  const { sets, target } = editions(p)
  if (![...sets.values()].some((set) => set.translations.size || set.unmatched.length))
    return { transcript: cues }
  const norm = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\p{P}\s]+/gu, '')
  const source = [...(p.transcript ?? [])].sort((a, b) => a.start - b.start)
  const ordered = [...cues].sort((a, b) => a.start - b.start)
  const pairs = new Map<string, string>()
  const taken = new Set<string>()
  let first = 0
  for (const old of source) {
    while (first < ordered.length && ordered[first].end <= old.start) first++
    let candidate: string | undefined
    const text = norm(old.text)
    if (!text) continue
    for (let i = first; i < ordered.length && ordered[i].start < old.end; i++) {
      const c = ordered[i]
      const shared = Math.min(c.end, old.end) - Math.max(c.start, old.start)
      if (shared < 0.5 * Math.max(c.end - c.start, old.end - old.start) || norm(c.text) !== text) continue
      if (candidate) {
        candidate = undefined
        break
      }
      candidate = c.id
    }
    if (!candidate) continue
    if (taken.has(candidate)) pairs.delete(candidate)
    else {
      pairs.set(candidate, old.id)
      taken.add(candidate)
    }
  }
  const matched = new Map([...pairs].map(([id, old]) => [old, id]))
  for (const [code, set] of sets) {
    const translations = new Map<string, string>()
    for (const c of source) {
      const text = set.translations.get(c.id)
      if (!text) continue
      const id = matched.get(c.id)
      if (id) translations.set(id, text)
      else set.unmatched.push({ id: crypto.randomUUID(), start: c.start, end: c.end, text })
    }
    sets.set(code, { translations, unmatched: set.unmatched })
  }
  return snapshot({ ...p, transcript: cues }, sets, target, 'source')
}
