import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Ban, CircleAlert, CircleCheck, Clock3, ListVideo, LoaderCircle, RotateCcw, X } from 'lucide-react'
import { templates } from '../core/delivery'
import type { QueueAction, QueueItem } from '../core/exportQueue'
import { Icon, Modal, stamp } from './common'
import { encodingLabel } from './encoding'
import './exportQueue.css'

const modes = { movie: '成片视频', flat: '合成工程', batch: '批量处理' }
const states = {
  paused: { label: '待恢复', icon: RotateCcw },
  waiting: { label: '等待中', icon: Clock3 },
  running: { label: '导出中', icon: LoaderCircle },
  done: { label: '已完成', icon: CircleCheck },
  failed: { label: '失败', icon: CircleAlert },
  cancelled: { label: '已取消', icon: Ban },
}

function percent(item: QueueItem) {
  return Math.round(100 * Math.max(0, Math.min(1, item.progress)))
}

// Keep progress notifications out of the main editor and timeline render path.
export function QueueControls({
  visible,
  open,
  close,
}: {
  visible: boolean
  open: () => void
  close: () => void
}) {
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
      {visible && createPortal(<QueuePanel items={queue} close={close} issue={issue} />, document.body)}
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

function QueuePanel({ items, close, issue }: { items: QueueItem[]; close: () => void; issue: string }) {
  const [pending, setPending] = useState<QueueAction>()
  const [error, setError] = useState('')
  const running = items.filter((item) => item.status === 'running')
  const waiting = items.filter((item) => item.status === 'waiting')
  const paused = items.filter((item) => item.status === 'paused')
  const ended = items.filter(
    (item) => item.status !== 'running' && item.status !== 'waiting' && item.status !== 'paused',
  )

  async function act(action: QueueAction, item?: QueueItem) {
    if (pending) return
    setPending(action)
    setError('')
    try {
      await window.cutflow.queueAction(action, item?.id)
    } catch (e) {
      const message = String(e instanceof Error ? e.message : e)
        .replace(/^Error invoking remote method '[^']+': /, '')
        .replace(/^Error: /, '')
      setError((item ? item.name + ' · ' : '') + (message || '队列操作失败，请重试。'))
    } finally {
      setPending(undefined)
    }
  }

  return (
    <Modal title="导出队列" close={close}>
      <section className="export-queue">
        {items.length ? (
          <div className="queue-summary">
            <span role="status">
              {running.length} 项导出中 · {waiting.length} 项等待 ·{' '}
              {!!paused.length && <>{paused.length} 项待恢复 · </>}
              {ended.length} 项已结束
            </span>
            <button
              type="button"
              data-action="clear"
              disabled={!ended.length || !!pending}
              onClick={() => act('clear')}
            >
              清除已结束
            </button>
          </div>
        ) : (
          <div className="queue-empty">
            <ListVideo />
            暂无导出任务
            <small>从顶部的「导出」添加任务。</small>
          </div>
        )}
        {!!paused.length && (
          <p className="queue-recovery">
            上次退出时有未完成的任务。确认恢复后将复查原片与目标，从头导出未完成的视频，跳过批次中已完成的文件。
          </p>
        )}
        {(error || issue) && (
          <p role="alert" className="error">
            {error || issue}
          </p>
        )}
        {!!items.length && (
          <ol className="queue-list" aria-label="导出任务">
            {[...running, ...waiting, ...paused, ...ended.reverse()].map((item) => {
              const { status, name, path } = item
              const { label, icon: State } = states[status]
              const active = status === 'running' || status === 'waiting'
              return (
                <li key={item.id} data-queue-id={item.id} data-status={status}>
                  <State aria-hidden="true" className={status === 'running' ? 'spin' : undefined} />
                  <div className="queue-info">
                    <div className="queue-title">
                      <b title={name}>{name}</b>
                      <span>
                        {label}
                        {status === 'running' && ' ' + percent(item) + '%'}
                      </span>
                    </div>
                    <small>
                      {modes[item.mode]}
                      {item.selection &&
                        ' · 选区 ' + stamp(item.selection[0]) + ' – ' + stamp(item.selection[1])}
                      {item.total && ' · 已完成 ' + item.completed + ' / ' + item.total} · {item.quality}p ·{' '}
                      {templates[item.platform]?.label ?? item.platform}
                    </small>
                    <small>{encodingLabel(item.encoding)}</small>
                    <small className="queue-path" title={item.directory ?? path}>
                      <bdi dir="ltr">{item.directory ?? path}</bdi>
                    </small>
                    {status === 'running' && (
                      <progress max="100" value={percent(item)} aria-label={name + ' 导出进度'} />
                    )}
                    {item.error && <div className="error">{item.error}</div>}
                  </div>
                  <div className="queue-actions">
                    {active ? (
                      <button
                        type="button"
                        data-action="cancel"
                        disabled={!!pending}
                        onClick={() => act('cancel', item)}
                      >
                        取消导出
                      </button>
                    ) : (
                      <>
                        {status === 'paused' ? (
                          <button
                            type="button"
                            data-action="resume"
                            disabled={!!pending}
                            onClick={() => act('resume', item)}
                          >
                            恢复导出
                          </button>
                        ) : (
                          status !== 'done' &&
                          !item.unreadable && (
                            <button
                              type="button"
                              data-action="retry"
                              disabled={!!pending}
                              onClick={() => act('retry', item)}
                            >
                              <RotateCcw />
                              重试
                            </button>
                          )
                        )}
                        <Icon
                          title="移除记录"
                          data-action="remove"
                          disabled={!!pending}
                          onClick={() => act('remove', item)}
                        >
                          <X />
                        </Icon>
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ol>
        )}
        <footer>
          <small>
            关闭面板后继续导出。未完成任务保存在本机，重启后需手动恢复。
            <br />
            移除或清除记录不会删除已导出的文件。
          </small>
          <button type="button" className="secondary" onClick={close}>
            继续剪辑
          </button>
        </footer>
      </section>
    </Modal>
  )
}
