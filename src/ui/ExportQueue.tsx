import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ListVideo } from 'lucide-react'
import type { WorkflowSession } from './WorkflowEditor'
import type { QueueItem } from '../core/exportQueue'
import './exportQueue.css'

const QueuePanel = lazy(() => import('./QueuePanel'))

function percent(item: QueueItem) {
  return Math.round(100 * Math.max(0, Math.min(1, item.progress)))
}

// Keep progress notifications out of the main editor and timeline render path.
export function QueueControls({
  visible,
  quality,
  open,
  close,
}: {
  visible: boolean
  quality?: string
  open: () => void
  close: () => void
}) {
  const workflow = useRef<WorkflowSession | null>(null)
  const api = window.cutflow
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [issue, setIssue] = useState('')
  const queueActive = queue.some((item) => item.status === 'waiting' || item.status === 'running')
  useEffect(() => {
    let initial = true
    const stop = api.onQueue((items) => {
      initial = false
      setQueue(items)
    })
    void api
      .exportQueue()
      .then((items) => {
        if (initial) setQueue(items)
      })
      .catch(() => {
        if (initial) setIssue('无法读取本机导出记录，请检查数据目录权限。')
      })
    return () => {
      initial = false
      stop()
    }
  }, [])
  useEffect(() => {
    if (!queueActive) return
    const confirm = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', confirm)
    return () => window.removeEventListener('beforeunload', confirm)
  }, [queueActive])
  return (
    <>
      <QueueButton items={queue} open={open} />
      {visible &&
        createPortal(
          <Suspense fallback={null}>
            <QueuePanel
              initialQuality={quality}
              workflow={workflow}
              items={queue}
              close={close}
              issue={issue}
            />
          </Suspense>,
          document.body,
        )}
    </>
  )
}

function QueueButton({ items, open }: { items: QueueItem[]; open: () => void }) {
  const current = items.find((item) => item.status === 'running')
  const waiting = items.filter((item) => item.status === 'waiting').length
  const paused = items.filter((item) => item.status === 'paused').length
  const failed = items.filter((item) => item.status === 'failed').length
  const text = current
    ? percent(current) + '%'
    : waiting
      ? '等待 ' + waiting
      : paused
        ? '待恢复 ' + paused
        : failed
          ? '失败 ' + failed
          : items.length
            ? '队列 ' + items.length
            : '队列'
  return (
    <button
      type="button"
      className="queue-button"
      aria-label="导出队列"
      aria-description={current ? '导出中 ' + text + '，等待 ' + waiting + ' 项' : text}
      aria-haspopup="dialog"
      title="导出队列"
      data-status={
        current ? 'running' : waiting ? 'waiting' : paused ? 'paused' : failed ? 'failed' : undefined
      }
      onClick={open}
    >
      <ListVideo />
      {text}
    </button>
  )
}
