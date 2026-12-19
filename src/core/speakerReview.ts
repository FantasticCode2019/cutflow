import type { Cue, Project, Timeline } from './types'
import { sourceSpans } from './sequence'
import { visibleCues } from './captionTranslation'

type Group = { id: number; source: number; voice: number; name?: string; lines: Cue[] }
export type MergeSuggestion = { name: string; groups: Group[] }

export function speakerGroups(p: Project, t: Timeline, acoustic: Cue[]) {
  const visible = visibleCues(p, t)
  const spans = sourceSpans(p)
  const sources = [...new Set(spans.map((s) => s.asset.id))]
  const voiceById = new Map(acoustic.map((c) => [c.id, Number(c.speaker)]))
  const groups = new Map<string, Group>()
  let offset = 0
  for (const line of visible) {
    while (offset < spans.length && spans[offset].end <= line.start) offset++
    const span = spans[offset]
    if (!span || line.end > span.end + 1e-8) continue
    const source = sources.indexOf(span.asset.id) + 1
    const voice = voiceById.get(line.id)
    if (!voice || !Number.isSafeInteger(voice)) continue
    const key = JSON.stringify([source, voice, line.speaker])
    const group = groups.get(key) ?? { id: groups.size + 1, source, voice, name: line.speaker, lines: [] }
    group.lines.push(line)
    groups.set(key, group)
  }
  const rows = [...groups.values()]
  return {
    rows,
    skipped: visible.length - rows.reduce((count, g) => count + g.lines.length, 0),
    payload: {
      groups: rows.map(({ id, source, voice, lines }) => ({
        id,
        source,
        voice,
        examples: lines.slice(0, 2).map((c) => c.text.slice(0, 120)),
      })),
    },
  }
}

export function reviewMatches(groups: Group[], lines: Cue[], prediction?: unknown) {
  const local = prediction === undefined
  const links = new Map<number, number>()
  if (local) {
    const representatives = new Map<number, Group>()
    for (const group of groups) {
      const old = representatives.get(group.voice)
      if (!old) representatives.set(group.voice, group)
      else if (old.source !== group.source) links.set(group.id, old.id)
    }
  } else {
    const matches = (prediction as { matches?: unknown })?.matches
    const error = Error('模型返回的说话人分组无效，未应用更改')
    if (!Array.isArray(matches) || matches.length > groups.length) throw error
    for (const entry of matches) {
      const { from, to } = entry ?? {}
      if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        !groups[from - 1] ||
        !groups[to - 1] ||
        to >= from ||
        groups[from - 1].source === groups[to - 1].source ||
        links.has(from)
      )
        throw error
      links.set(from, to)
    }
  }
  const clusters = new Map<number, Group[]>()
  for (const group of groups) {
    let id = group.id
    while (links.has(id)) id = links.get(id)!
    const members = clusters.get(id) ?? []
    members.push(group)
    clusters.set(id, members)
  }
  const taken = new Set(lines.map((c) => c.speaker))
  let serial = 0,
    conflicts = 0
  const suggestions: MergeSuggestion[] = []
  for (const members of clusters.values()) {
    if (members.length < 2) continue
    const names = new Set(members.map((g) => g.name).filter(Boolean))
    if (names.size > 1) {
      conflicts++
      continue
    }
    if (members.every((g) => g.name)) continue
    let name = members.find((g) => g.name)?.name
    if (!name) {
      do name = '跨片说话人 ' + ++serial
      while (taken.has(name))
    }
    taken.add(name)
    suggestions.push({ groups: members, name })
  }
  return { suggestions, conflicts }
}

export function acceptMatch(lines: Cue[], suggestion: MergeSuggestion) {
  const ids = new Set(suggestion.groups.flatMap((g) => g.lines.map((c) => c.id)))
  return lines.map((c) => (!c.speaker && ids.has(c.id) ? { ...c, speaker: suggestion.name } : c))
}
