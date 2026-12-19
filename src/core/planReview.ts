import type { Project, Operation } from './types'
import { replan } from './replan'
import { checkProject } from './document'
import { checkTrackLocks } from './trackLocks'
import { compile } from './timeline'
export type ReviewKind = '新增' | '调整' | '保留' | '跳过' | '冲突'
export interface PlanChange {
  op: Operation
  before?: Operation
  kind: ReviewKind
}
export function reviewPlan(p: Project) {
  const before = new Map(p.operations.map((o) => [o.id, o]))
  let current = p.operations.find((o) => o.status === 'pending')
  try {
    const result = replan(p, (op) => {
      current = op
    })
    const rows: PlanChange[] = []
    for (const op of result.operations) {
      const prev = before.get(op.id)
      if (prev && prev.status !== 'pending') continue
      const kind = !prev ? '新增' : op.status === 'disabled' ? '跳过' : op === prev ? '保留' : '调整'
      rows.push({ op, before: prev, kind })
    }
    const after = { ...p, operations: result.operations }
    checkProject(after)
    if (p.trackLocks?.length) {
      const next = {
        ...p,
        operations: result.operations.map((op) =>
          op.status === 'pending' ? { ...op, status: 'applied' as const } : op,
        ),
      }
      checkTrackLocks(new Set(p.trackLocks), p, compile(p), next, compile(next))
    }
    return { ...result, rows, conflict: false }
  } catch (e) {
    const rows: PlanChange[] = current ? [{ op: current, kind: '冲突' }] : []
    return {
      operations: p.operations,
      rows,
      changed: 0,
      conflict: true,
      messages: [e instanceof Error ? e.message : '剪辑计划存在冲突'],
    }
  }
}
