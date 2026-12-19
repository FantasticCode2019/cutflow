import type { Project, Timeline } from './types'

export const translationLanguages = {
  en: '英语',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁体中文',
  ja: '日语',
  ko: '韩语',
  es: '西班牙语',
  fr: '法语',
  de: '德语',
  pt: '葡萄牙语',
  it: '意大利语',
  ru: '俄语',
  th: '泰语',
  vi: '越南语',
  id: '印尼语',
  hi: '印地语',
  ar: '阿拉伯语',
}
export type TranslationLanguage = keyof typeof translationLanguages

export function visibleCues(project: Project, timeline: Timeline) {
  // Without word timings a partially cut cue may contain deleted speech. Omit it.
  const spans: { start: number; end: number }[] = []
  for (const clip of timeline.clips) {
    const last = spans.at(-1)
    if (last && clip.sourceStart <= last.end + 1e-8) last.end = clip.sourceEnd
    else spans.push({ start: clip.sourceStart, end: clip.sourceEnd })
  }
  let cursor = 0
  const source = [...(project.transcript ?? [])].sort((a, b) => a.start - b.start)
  return source.filter((cue) => {
    while (cursor < spans.length && spans[cursor].end <= cue.start) cursor++
    const span = spans[cursor]
    return span && span.start <= cue.start + 1e-8 && span.end + 1e-8 >= cue.end
  })
}

// A transcript can outlive its linked captions. Only applied or newly
// generated captions are candidates for sharing with the translation service.
export function translationCues(project: Project, timeline: Timeline) {
  const hidden = new Set(
    project.operations.filter((op) => op.kind === 'caption' && op.status !== 'applied').map((op) => op.cueId),
  )
  return visibleCues(project, timeline).filter((cue) => !hidden.has(cue.id))
}
