import { useState } from 'react'
import type { Operation } from '../core/types'
import type { reviewPlan } from '../core/planReview'
import { Modal, describe, stamp } from './common'
import './planReview.css'

export function PlanReview({
  value,
  locate,
  accept,
  close,
}: {
  value: ReturnType<typeof reviewPlan>
  locate: (o: Operation) => void
  accept: () => void
  close: () => void
}) {
  const [limit, more] = useState(80)
  const [active, select] = useState('')
  const bounds = (op: Operation) => stamp(op.start) + ' – ' + stamp(op.end)
  return (
    <Modal title="审阅后续剪辑" close={close}>
      <div className="plan-review">
        <p>
          {value.conflict
            ? '请先返回时间线解决冲突。'
            : '已完成的剪辑会保留。点击下方任一项可定位到画面，时间按拼接原片显示。'}
        </p>
        <div className="plan-counts">
          {['新增', '调整', '保留', '跳过', '冲突'].map((label) => (
            <span key={label}>
              {label} {value.rows.filter((r) => r.kind === label).length}
            </span>
          ))}
        </div>
        {value.messages.map((m, i) => (
          <p className={value.conflict ? 'error' : ''} key={i}>
            {m}
          </p>
        ))}
        <div className="plan-events">
          {value.rows.slice(0, limit).map(({ op, before, kind }) => (
            <button
              key={op.id}
              aria-pressed={active === op.id}
              onClick={() => {
                select(op.id)
                locate(op)
              }}
            >
              <strong>{kind}</strong>
              <span>{describe(op)}</span>
              <small>
                {kind === '调整' && before ? bounds(before) + ' → ' : ''}
                {bounds(op)}
              </small>
            </button>
          ))}
          {value.rows.length > limit && <button onClick={() => more(limit + 80)}>显示更多</button>}
        </div>
      </div>
      <footer>
        <button className="secondary" onClick={close}>
          返回编辑
        </button>
        <button disabled={value.conflict} className="primary" onClick={accept}>
          确认并继续
        </button>
      </footer>
    </Modal>
  )
}
