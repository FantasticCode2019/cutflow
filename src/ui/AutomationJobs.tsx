import { useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, LoaderCircle, RotateCcw, X, Terminal } from 'lucide-react'
import { busyJob, type AutomationRow } from '../core/automation'
import { Icon } from './common'

const labels = {
  starting: '准备中',
  running: '执行中',
  cancelling: '取消中',
  cancelled: '已取消',
  done: '已完成',
  failed: '失败',
  interrupted: '已中断',
}
export function AutomationJobs({ close }: { close: () => void }) {
  const [rows, setRows] = useState<AutomationRow[]>()
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState('')
  const [refresh, force] = useState(0)
  useEffect(() => {
    let stopped = false
    let timer: number
    const read = async () => {
      try {
        const items = await window.cutflow.automationJobs()
        if (!stopped) setRows(items)
      } catch {
        if (!stopped) setIssue('读取任务失败，请检查本机任务目录。')
      }
      if (!stopped) timer = window.setTimeout(read, 1200)
    }
    void read()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [refresh])
  async function act(action: 'cancel' | 'remove' | 'retry', id: string) {
    setBusy(id)
    setIssue('')
    try {
      await window.cutflow.automationAction(action, id)
      force((i) => i + 1)
    } catch (e) {
      setIssue(
        (e instanceof Error ? e.message : '操作失败').replace(
          /^Error invoking remote method '[^']+': (Error: )?/,
          '',
        ),
      )
    } finally {
      setBusy('')
    }
  }
  return (
    <>
      {issue && (
        <p className="error" role="alert">
          {issue}
        </p>
      )}
      {!rows?.length ? (
        <div className="queue-empty">
          <Terminal />
          {!rows ? '读取任务中…' : '暂无命令行任务'}
          <small>使用 cutflow jobs submit 任务.json 在后台处理。</small>
        </div>
      ) : (
        <ol className="queue-list" aria-label="命令行任务">
          {rows.map((row) => {
            const active = busyJob(row.status)
            const Symbol = active ? LoaderCircle : row.status === 'done' ? CircleCheck : CircleAlert
            return (
              <li key={row.id} data-job-id={row.id} data-status={active ? 'running' : row.status}>
                <Symbol className={active ? 'spin' : ''} aria-hidden="true" />
                <div className="queue-info">
                  <div className="queue-title">
                    <b title={row.name}>{row.name}</b>
                    <span>
                      {labels[row.status]} · {row.completed}/{row.total}
                    </span>
                  </div>
                  <small className="job-code">{row.id}</small>
                  <small title={row.stage}>
                    {row.stage} · 第 {row.attempt} 次执行
                  </small>
                  {active && <progress value={row.progress} max={1} />}
                  {row.error && <div className="error">{row.error}</div>}
                  {!active && row.remote && row.status !== 'done' && (
                    <p className="job-retry">
                      远程请求可能已计费。核对后用终端重试。
                      <code>cutflow jobs retry {row.id} --allow-remote</code>
                    </p>
                  )}
                </div>
                <div className="queue-actions">
                  {active ? (
                    <button
                      type="button"
                      disabled={!!busy || row.status === 'cancelling'}
                      onClick={() => act('cancel', row.id)}
                    >
                      取消任务
                    </button>
                  ) : (
                    <>
                      {!row.remote && row.status !== 'done' && (
                        <button type="button" disabled={!!busy} onClick={() => act('retry', row.id)}>
                          <RotateCcw />
                          重试
                        </button>
                      )}
                      <Icon title="移除任务记录" disabled={!!busy} onClick={() => act('remove', row.id)}>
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
          关闭应用后，命令行任务会继续执行。
          <br />
          移除记录会清理恢复快照，保留输出文件。
        </small>
        <button className="secondary" type="button" onClick={close}>
          继续剪辑
        </button>
      </footer>
    </>
  )
}
