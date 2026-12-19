import { AudioLines, RotateCcw } from 'lucide-react'
import type { Operation } from '../core/types'
import './SilenceGroup.css'

type Props = {
  operations: Operation[]
  active: boolean
  select: () => void
  restore: () => void
  readOnly?: boolean
}

export function SilenceGroup({ operations, active, select, restore, readOnly }: Props) {
  if (!operations.length) return null
  const applied = operations.filter((op) => op.status === 'applied').length
  const pending = operations.filter((op) => op.status === 'pending').length
  const status = `${applied} 处已应用` + (pending ? ` · ${pending} 处待执行` : '')
  return (
    <section
      className={'silence-group' + (active ? ' active' : '')}
      data-batch-id={operations[0].batchId}
      aria-label="静音剪辑批次"
      onKeyDown={(e) => {
        // Keep native button activation from also toggling playback.
        if (e.key === ' ') e.stopPropagation()
      }}
    >
      <button
        type="button"
        className="silence-select"
        onClick={select}
        aria-pressed={active}
        title={`在时间线上查看这批静音（${status}）`}
      >
        <AudioLines aria-hidden="true" />
        <span>
          <strong>删除 {operations.length} 处静音</strong>
          <small>{status}</small>
        </span>
      </button>
      {!readOnly && (
        <button
          type="button"
          className="silence-restore"
          aria-label="整批恢复"
          title="整批恢复，停用本批所有删除静音指令"
          disabled={!applied && !pending}
          onClick={restore}
        >
          <RotateCcw aria-hidden="true" />
          <span>整批恢复</span>
        </button>
      )}
    </section>
  )
}
