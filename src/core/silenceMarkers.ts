import { outputSpan, toOutput } from './timeline'
import type { Operation, Timeline } from './types'

export interface CutMarker {
  op: Operation
  start: number
  end: number
  // Source order in the highlighted group, including restored and pending items.
  ordinal?: number
}

export function cutMarkers(operations: Operation[], timeline: Timeline, batchId?: string, original = false) {
  const result: CutMarker[] = []
  let number = 0
  for (const op of operations) {
    if (op.kind !== 'cut') continue
    const ordinal = batchId && op.batchId === batchId ? ++number : undefined
    if (op.status === 'applied' && !original) {
      const start = toOutput(timeline, op.start)
      result.push({ op, start, end: start, ordinal })
    } else if (ordinal) {
      // Retained audio still occupies time. A second cut can hide a restored
      // gap entirely, so don't put its restore control on a different seam.
      const { start, end } = outputSpan(timeline, op.start, op.end)
      if (end > start) result.push({ op, start, end, ordinal })
    }
  }
  return result
}
