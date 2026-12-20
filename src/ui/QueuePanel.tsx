import { useState, type RefObject } from 'react'
import { Ban, CircleAlert, CircleCheck, Clock3, ListVideo, LoaderCircle, RotateCcw, X } from 'lucide-react'
import { segmentLabel } from '../core/segments'
import { templates } from '../core/delivery'
import type { QueueAction, QueueItem } from '../core/exportQueue'
import { Icon, Modal, stamp } from './common'
import { WorkflowEditor, type WorkflowSession } from './WorkflowEditor'
import { AutomationJobs } from './AutomationJobs'
import { QualityPanel } from './QualityPanel'
import { encodingLabel } from './encoding'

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

export default function QueuePanel({
  workflow,
  initialQuality,
  items,
  close,
  issue,
}: {
  workflow: RefObject<WorkflowSession | null>
  initialQuality?: string
  items: QueueItem[]
  close: () => void
  issue: string
}) {
  const [tab, show] = useState<'exports' | 'workflow' | 'cli' | 'quality'>(
    initialQuality ? 'quality' : 'exports',
  )
  const [target, setTarget] = useState(initialQuality)
  const [locked, lock] = useState(false)
  const workflowOpen = tab === 'workflow'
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
    <Modal
      title="导出队列"
      close={() => {
        if (!locked) close()
      }}
    >
      <section
        className={workflowOpen ? 'workflow-panel' : tab === 'quality' ? 'quality-panel' : 'export-queue'}
      >
        <div className="queue-tabs" role="group" aria-label="任务类型">
          <button
            type="button"
            disabled={locked}
            aria-pressed={tab === 'exports'}
            onClick={() => show('exports')}
          >
            桌面导出
          </button>
          <button
            type="button"
            disabled={locked}
            aria-pressed={workflowOpen}
            onClick={() => show('workflow')}
          >
            批量工作流
          </button>
          <button type="button" disabled={locked} aria-pressed={tab === 'cli'} onClick={() => show('cli')}>
            命令行任务
          </button>
          <button
            type="button"
            disabled={locked}
            aria-pressed={tab === 'quality'}
            onClick={() => {
              setTarget(undefined)
              show('quality')
            }}
          >
            成片质检
          </button>
        </div>
        {tab === 'quality' ? (
          <QualityPanel target={target} reset={() => setTarget(undefined)} />
        ) : workflowOpen ? (
          <WorkflowEditor session={workflow} lock={lock} tasks={() => show('cli')} />
        ) : tab === 'cli' ? (
          <AutomationJobs close={close} />
        ) : (
          <>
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
                上次退出时有未完成的任务。恢复时会复查原片和目标，复用通过校验的导出分段，跳过批次中已完成的文件。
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
                          {item.total && ' · 已完成 ' + item.completed + ' / ' + item.total} · {item.quality}p
                          · {templates[item.platform]?.label ?? item.platform}
                        </small>
                        <small>
                          {encodingLabel(item.encoding)}
                          {item.inspect && ' · 导出后自动质检'}
                        </small>
                        {item.segmentSeconds && (
                          <small className="segment-summary">
                            {item.status === 'paused' && item.segments
                              ? '上次完成 ' +
                                item.segments.completed +
                                ' / ' +
                                item.segments.total +
                                ' 段 · 恢复时重新核验'
                              : item.segments
                                ? segmentLabel(item.segments)
                                : '分段续算 · 每 ' + item.segmentSeconds + ' 秒'}
                          </small>
                        )}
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
                            {item.inspect && status === 'done' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setTarget(item.directory ?? path)
                                  show('quality')
                                }}
                              >
                                查看质检
                              </button>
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
          </>
        )}
      </section>
    </Modal>
  )
}
