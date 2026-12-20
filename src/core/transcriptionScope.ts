import { captionText } from './bilingual'
import { withTranscript } from './scriptEdits'
import { rematchTranslations } from './subtitleLibrary'
import { compile, outputSpan } from './timeline'
import { captionOps, validateTranscript } from './transcript'
import type { Cue, Project } from './types'

export type TranscriptionScope =
  { scope: 'output' | 'full' } | { scope: 'selection'; start: number; end: number }

export function isTranscriptionScope(value: unknown): value is TranscriptionScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { scope, start, end } = value as Record<string, unknown>
  if (scope === 'output' || scope === 'full') return Object.keys(value).length === 1
  return (
    scope === 'selection' &&
    Object.keys(value).length === 3 &&
    typeof start === 'number' &&
    Number.isFinite(start) &&
    start >= 0 &&
    typeof end === 'number' &&
    Number.isFinite(end) &&
    end > start
  )
}

// A selection replaces intersecting sentences only. Keep untouched cue and
// operation IDs, including disabled captions and links to previous edits.
export function withScopedTranscript(p: Project, cues: Cue[], scope?: TranscriptionScope) {
  if (scope?.scope !== 'selection' || !p.transcript?.length) return withTranscript(p, cues)
  if (!cues.length) throw Error('没有找到有效语句')
  const t = compile(p)
  validateTranscript(cues, t.sourceDuration)
  const outside: Cue[] = [],
    affected: Cue[] = []
  for (const c of p.transcript) {
    const span = outputSpan(t, c.start, c.end)
    const overlap = Math.min(span.end, scope.end) - Math.max(span.start, scope.start)
    if (overlap > 1e-8) affected.push(c)
    else outside.push(c)
  }
  const replacing = new Set(affected.map((c) => c.id))
  const kept = p.operations.filter((o) => o.kind !== 'caption' || !o.cueId || !replacing.has(o.cueId))
  const edit: Pick<Project, 'transcript' | 'subtitleLibrary'> = rematchTranslations(
    { ...p, transcript: affected },
    cues,
  )
  const fresh = edit.transcript ?? cues
  const library = edit.subtitleLibrary ?? p.subtitleLibrary
  const layout = p.subtitleLibrary?.layout ?? library?.layout
  const linked =
    library && layout
      ? fresh.map((c) => ({
          ...c,
          text: captionText(c.text, c.translations?.[library.target] ?? '', layout),
        }))
      : fresh
  return {
    transcript: outside.concat(fresh).sort((a, b) => a.start - b.start),
    operations: kept.concat(captionOps(linked)),
    ...(library && layout && { subtitleLibrary: { ...library, layout } }),
  }
}
