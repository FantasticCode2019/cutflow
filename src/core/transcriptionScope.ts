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

// Preview and commit the same edit. A sentence can overlap an output boundary
// even when neither of its source timestamps falls inside the selected range.
export function reviewSelection(
  p: Project,
  cues: Cue[],
  scope: Extract<TranscriptionScope, { scope: 'selection' }>,
) {
  if (!cues.length) throw Error('没有找到有效语句')
  const t = compile(p)
  const eps = 1e-8
  if (!isTranscriptionScope(scope) || scope.end > t.duration + eps) throw Error('请重新选择成片转录范围')
  validateTranscript(cues, t.sourceDuration)
  const row = (cue: Cue) => {
    const { start, end } = outputSpan(t, cue.start, cue.end)
    const crossing = start < scope.start - eps || end > scope.end + eps
    return { cue, start, end, crossing }
  }
  const outside: Cue[] = []
  const before: ReturnType<typeof row>[] = []
  for (const c of p.transcript ?? []) {
    const line = row(c)
    if (Math.min(line.end, scope.end) - Math.max(line.start, scope.start) > eps) before.push(line)
    else outside.push(c)
  }
  const affected = before.map((line) => line.cue)
  const replacing = new Set(affected.map((c) => c.id))
  const kept = p.operations.filter((o) => o.kind !== 'caption' || !o.cueId || !replacing.has(o.cueId))
  const rematched: Pick<Project, 'transcript' | 'subtitleLibrary'> = rematchTranslations(
    { ...p, transcript: affected },
    cues,
  )
  const fresh = rematched.transcript ?? cues
  const after = fresh.map(row)
  if (after.some((line) => line.crossing || line.end <= line.start))
    throw Error('识别结果超出选区，请重新识别')
  const library = rematched.subtitleLibrary ?? p.subtitleLibrary
  const layout = p.subtitleLibrary?.layout ?? library?.layout
  const linked =
    library && layout
      ? fresh.map((c) => ({
          ...c,
          text: captionText(c.text, c.translations?.[library.target] ?? '', layout),
        }))
      : fresh
  const edit = {
    transcript: outside.concat(fresh).sort((a, b) => a.start - b.start),
    operations: kept.concat(captionOps(linked)),
    ...(library && layout && { subtitleLibrary: { ...library, layout } }),
  }
  validateTranscript(edit.transcript, t.sourceDuration)
  return { edit, scope, before, after, crossing: before.filter((line) => line.crossing).length }
}

export function withScopedTranscript(p: Project, cues: Cue[], scope?: TranscriptionScope) {
  return scope?.scope === 'selection' ? reviewSelection(p, cues, scope).edit : withTranscript(p, cues)
}
