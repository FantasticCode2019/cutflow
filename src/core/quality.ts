export const scanKinds = ['black', 'silence', 'freeze', 'peak'] as const
export type ScanKind = (typeof scanKinds)[number]
// Bound each category separately so a noisy track cannot crowd out video findings.
export const maxIssuesPerKind = 100

export type QualityIssue = {
  kind: ScanKind
  start: number
  end: number
  peakDb?: number
  intentional?: boolean
}
export type QualityReport = {
  duration: number
  hasAudio: boolean
  issues: QualityIssue[]
  truncated?: boolean
}
export type PreflightIssue = {
  kind: 'offline' | 'selection' | 'overlap' | 'caption'
  message: string
  blocking: boolean
  start?: number
  end?: number
}

export function setIntentional(report: QualityReport, index: number, intentional: boolean): QualityReport {
  const item = report.issues[index]
  if (
    !Number.isSafeInteger(index) ||
    !item ||
    !['black', 'silence'].includes(item.kind) ||
    typeof intentional !== 'boolean'
  )
    throw Error('仅可确认检测到的黑场或静音')
  return {
    ...report,
    issues: report.issues.map((issue, i) => (i === index ? { ...issue, intentional } : issue)),
  }
}
export function needsReview(report: QualityReport) {
  return !!report.truncated || report.issues.some((i) => !i.intentional)
}
export type QualityRow = {
  id: string
  name: string
  path: string
  status: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled'
  progress: number
  review: boolean
  pending: number
  error?: string
}
export type QualityDetail = { url: string; report: QualityReport }
export type QualityAction = 'cancel' | 'retry' | 'remove' | 'clear'

// Minimum duration (s) for visual/silence issues and sample levels (dBFS).
export const qualityThresholds = { black: 0.5, silence: 2, freeze: 2, peak: -1, silenceDb: -50 } as const
