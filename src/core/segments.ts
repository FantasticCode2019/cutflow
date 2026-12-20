export type SegmentProgress = {
  total: number
  completed: number
  reused: number
  audioReused: boolean
  stage: 'video' | 'audio' | 'join' | 'complete' | 'continuous'
  reason?: string
}

export const validSegmentSeconds = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 10 && n <= 600

export function validSegmentProgress(value: unknown): value is SegmentProgress {
  if (!value || typeof value !== 'object') return false
  const s = value as SegmentProgress
  return (
    [s.total, s.completed, s.reused].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    s.reused <= s.completed &&
    s.completed <= s.total &&
    typeof s.audioReused === 'boolean' &&
    ['video', 'audio', 'join', 'complete', 'continuous'].includes(s.stage) &&
    (s.reason === undefined || (typeof s.reason === 'string' && s.reason.length <= 512))
  )
}

export function segmentLabel(s: SegmentProgress) {
  if (s.stage === 'continuous') return '连续渲染 · ' + (s.reason ?? '当前工程需要完整处理')
  const action = { video: '分段渲染', audio: '合成音轨', join: '合并成片', complete: '分段完成' }[s.stage]
  return (
    action +
    ' · ' +
    s.completed +
    ' / ' +
    s.total +
    ' 段 · 复用 ' +
    s.reused +
    ' 段' +
    (s.audioReused ? ' · 已复用音轨' : '')
  )
}
