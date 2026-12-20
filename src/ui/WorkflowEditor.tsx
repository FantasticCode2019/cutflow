import { useEffect, useState, type RefObject } from 'react'
import {
  ArrowRight,
  Check,
  CircleCheck,
  FileVideo2,
  FolderOpen,
  FolderInput,
  FolderOutput,
  LoaderCircle,
  Play,
  RotateCw,
  Save,
  Send,
  Square,
} from 'lucide-react'
import { busyJob, type AutomationRow, type WorkflowCheck, type WorkflowSubmission } from '../core/automation'
import { newWorkflow, validateWorkflow, type FolderWorkflow } from '../core/folderWorkflow'
import { WorkflowOutputs, WorkflowSteps } from './WorkflowFields'
import { stamp } from './common'
import './workflowEditor.css'

type Role = 'folder' | 'destination'
type Running = WorkflowSubmission & { trial: boolean }
export type WorkflowSession = {
  draft: FolderWorkflow
  checked?: WorkflowCheck
  selected: number
  submitted?: Running
  saved?: string
  names: string[]
}

const leaf = (path: string) => path.split(/[\\/]/).at(-1) || path
function directoryLabel(path: string) {
  if (path.length <= 54) return path
  const parts = path.split(/[\\/]/)
  return '…' + (path.includes('\\') ? '\\' : '/') + parts.slice(-2).join(path.includes('\\') ? '\\' : '/')
}
const serial = (i: number) => String(i + 1).padStart(3, '0')
const api = window.cutflow
function describeError(error: unknown) {
  return (error instanceof Error ? error.message : '操作未完成，请重试').replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  )
}

function WorkflowStatus({ job, tasks, reveal }: { job: Running; tasks: () => void; reveal: () => void }) {
  const [row, update] = useState<AutomationRow>()
  const [missing, unavailable] = useState(false)
  useEffect(() => {
    let stopped = false
    let timer: number
    const poll = async () => {
      const jobs = await api.automationJobs().catch(() => [])
      if (stopped) return
      const current = jobs.find((v) => v.id === job.id)
      update(current)
      unavailable(!current)
      if (current && busyJob(current.status)) timer = window.setTimeout(poll, 1000)
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [job.id])
  const active = !missing && (!row || busyJob(row.status))
  const done = row?.status === 'done'
  const label = missing
    ? '记录不可用'
    : !row
      ? '已提交'
      : done
        ? '已完成'
        : row.status === 'cancelled'
          ? '已取消'
          : row.stage
  return (
    <div className="wf-latest" data-workflow-job={job.id} data-status={row?.status} role="status">
      <div>
        {active ? <LoaderCircle className="spin" /> : done ? <CircleCheck /> : null}
        <b>{job.trial ? '单条试跑' : '批量任务'}</b>
        <span title={label}>{label}</span>
        <button type="button" onClick={tasks}>
          查看任务
          <ArrowRight />
        </button>
      </div>
      {row?.error && <small className="error">{row.error}</small>}
      <button type="button" onClick={reveal} title={job.directory} aria-label="打开输出文件夹">
        <FolderOpen />
        <span>{leaf(job.directory)}</span>
      </button>
    </div>
  )
}

type Props = {
  session: RefObject<WorkflowSession | null>
  lock: (pending: boolean) => void
  tasks: () => void
}
export function WorkflowEditor({ session, lock, tasks }: Props) {
  const [state, setState] = useState<WorkflowSession>(
    () => session.current ?? { draft: newWorkflow(), selected: 0, names: [] },
  )
  const { draft, checked, submitted, names, selected, saved } = state
  const [busy, working] = useState('')
  const [progress, advance] = useState(0)
  const [issue, fail] = useState('')
  const [note, tell] = useState('')
  const [revision, replace] = useState(0)
  const [filter, search] = useState('')
  const ready = !!draft.folder && !!draft.destination
  const total = names.length * draft.renders.length
  useEffect(() => api.onWorkflowProgress(advance), [])

  // Keep the editor in memory when switching tabs or returning to the
  // timeline. Persist paths to disk only if the user saves a workflow.
  function update(patch: Partial<WorkflowSession>) {
    session.current = { ...state, ...patch }
    setState(session.current)
  }
  function change(patch: Partial<FolderWorkflow>) {
    update({ draft: { ...draft, ...patch }, checked: undefined, saved: undefined })
    fail('')
    tell('')
  }
  async function run(operation: string, fn: () => Promise<void>) {
    if (busy) return
    working(operation)
    lock(true)
    fail('')
    tell('')
    try {
      await fn()
    } catch (e) {
      const message = describeError(e)
      if (operation === 'check' && /AbortError|aborted|已取消/.test(message)) tell('预检已取消')
      else fail(message)
    } finally {
      lock(false)
      working('')
    }
  }
  async function scan(next: FolderWorkflow) {
    let input: string[] = []
    if (next.folder) {
      try {
        input = await api.workflowSources(next.folder)
      } catch (e) {
        fail(describeError(e))
      }
    }
    update({ draft: next, checked: undefined, saved: undefined, names: input, selected: 0 })
    search('')
  }
  function choose(role: Role) {
    void run(role, async () => {
      const directory = await api.chooseWorkflowFolder(role)
      if (!directory) return
      if (role === 'folder') await scan({ ...draft, folder: directory })
      else change({ destination: directory })
    })
  }
  function open() {
    void run('open', async () => {
      const value = await api.openWorkflow()
      if (!value) return
      for (const role of value.reselect) value.draft[role] = ''
      await scan(value.draft)
      replace((v) => v + 1)
      tell(value.reselect.length ? '已载入设置，请重新选择文件夹' : '已载入工作流，可修改后重新预检')
    })
  }
  function save() {
    void run('save', async () => {
      validateWorkflow(draft)
      const file = await api.saveWorkflow(draft)
      if (file) update({ saved: file })
    })
  }
  function check() {
    void run('check', async () => {
      advance(0)
      update({ checked: undefined })
      validateWorkflow(draft)
      const review = await api.checkWorkflow(draft)
      const files = review.items.map((row) => leaf(row.input))
      const index = files.indexOf(names[selected])
      update({ checked: review, names: files, selected: Math.max(index, 0) })
      search('')
    })
  }
  function submit(trial: boolean) {
    if (!checked) return
    void run('submit', async () => {
      try {
        const job = await api.runWorkflow(checked.token, trial ? selected : null)
        if (!job) return
        update({ submitted: { ...job, trial }, checked: trial ? checked : undefined })
        tell(trial ? '试跑写入独立子文件夹，保留正式文件名。' : '已加入命令行任务，可关闭窗口继续剪辑。')
      } catch (e) {
        update({ checked: undefined })
        throw e
      }
    })
  }
  const list = names
    .map((name, index) => ({ name, index }))
    .filter(({ name }) => name.toLowerCase().includes(filter.trim().toLowerCase()))
  const item = list.some((row) => row.index === selected) ? checked?.items[selected] : undefined
  return (
    <>
      <div className="wf-toolbar">
        <button disabled={!!busy} type="button" onClick={open}>
          <FolderOpen />
          打开工作流
        </button>
        <button disabled={!!busy || !ready} type="button" onClick={save}>
          <Save />
          保存工作流
        </button>
      </div>
      <div className="wf-body">
        <fieldset disabled={!!busy} className="wf-settings">
          <div className="wf-directories">
            {(['folder', 'destination'] as const).map((role) => {
              const input = role === 'folder'
              const Symbol = input ? FolderInput : FolderOutput
              return (
                <button
                  type="button"
                  key={role}
                  aria-label={input ? '选择素材文件夹' : '选择输出文件夹'}
                  onClick={() => choose(role)}
                  title={draft[role] || undefined}
                >
                  <Symbol />
                  <span>{input ? '素材文件夹' : '输出文件夹'}</span>
                  <span className="wf-dir-text">
                    <bdi dir="ltr">{directoryLabel(draft[role]) || '点击选择…'}</bdi>
                  </span>
                  <FolderOpen />
                </button>
              )
            })}
          </div>
          <WorkflowSteps key={'steps-' + revision} draft={draft} change={change} />
          <WorkflowOutputs key={revision} draft={draft} change={change} />
        </fieldset>
        <div className="wf-preview">
          <div className="wf-summary">
            <b>任务清单</b>
            {checked ? (
              <span className="wf-verified">
                <CircleCheck />
                预检通过
              </span>
            ) : (
              <small>待预检</small>
            )}
            {!!draft.folder && (
              <button
                type="button"
                className="icon"
                title="重新读取素材"
                aria-label="重新读取素材"
                disabled={!!busy}
                onClick={() => void run('scan', () => scan(draft))}
              >
                <RotateCw />
              </button>
            )}
          </div>
          {names.length > 0 ? (
            <>
              <div className="wf-counts">
                {names.length} 条素材 <ArrowRight /> {total} 个视频
                {draft.project && ' · ' + names.length + ' 份工程'}
              </div>
              {names.length > 6 && (
                <input
                  type="search"
                  value={filter}
                  onChange={(e) => search(e.currentTarget.value)}
                  aria-label="查找试跑素材"
                  placeholder="按文件名查找试跑素材"
                />
              )}
              <div className="wf-files" role="group" aria-label="选择试跑素材">
                {list.map(({ name, index }) => (
                  <button
                    type="button"
                    disabled={!!busy}
                    key={name}
                    title={name}
                    onClick={() => update({ selected: index })}
                    aria-pressed={index === selected}
                  >
                    <span>{serial(index)}</span>
                    <b>{name}</b>
                    {checked && <time>{stamp(checked.items[index].duration)}</time>}
                    {index === selected ? <Check /> : <span />}
                  </button>
                ))}
                {!list.length && <small>没有匹配的文件</small>}
              </div>
              {item ? (
                <div className="wf-targets">
                  <small>第 {serial(selected)} 项 · 输出文件</small>
                  {item.files.map((file) => (
                    <div key={file} title={file}>
                      {leaf(file)}
                    </div>
                  ))}
                </div>
              ) : (
                <small className="wf-help">
                  {checked
                    ? '请选择列表中的素材试跑。'
                    : '预检会逐条检查剪辑范围和文件名。选中一条素材可单独试跑。'}
                </small>
              )}
            </>
          ) : (
            <div className="wf-empty-preview">
              <FileVideo2 />
              <b>选择素材文件夹</b>
              <span>
                每个视频生成一个任务
                <br />
                只读取当前目录，最多 500 条
              </span>
            </div>
          )}
          {submitted && (
            <WorkflowStatus
              key={submitted.id}
              job={submitted}
              tasks={tasks}
              reveal={() => void run('show', () => api.revealWorkflowFolder(submitted.directory))}
            />
          )}
        </div>
      </div>
      <footer className="wf-footer">
        <div className="wf-message" role={issue ? 'alert' : 'status'}>
          {busy === 'check' ? (
            <>
              <span>正在检查剪辑和输出 · {Math.round(progress * 100)}%</span>
              <progress max={1} value={progress} />
            </>
          ) : issue ? (
            <span className="error">{issue}</span>
          ) : (
            note ||
            (saved ? (
              <span title={saved}>已保存 · {leaf(saved)}</span>
            ) : checked ? (
              '试跑仅处理所选素材，批量提交会处理全部素材。'
            ) : (
              '工作流由本机 CLI 执行，已有文件不会被覆盖。'
            ))
          )}
        </div>
        {busy === 'check' ? (
          <button type="button" className="secondary" onClick={() => api.cancel('workflow-check')}>
            <Square />
            取消预检
          </button>
        ) : (
          <button
            type="button"
            disabled={!ready || !!busy}
            className={checked ? 'secondary' : 'primary'}
            onClick={check}
          >
            <CircleCheck />
            {checked ? '重新预检' : '预检工作流'}
          </button>
        )}
        <button type="button" disabled={!item || !!busy} className="secondary" onClick={() => submit(true)}>
          <Play />
          试跑一条
        </button>
        <button
          type="button"
          disabled={!checked || !!busy}
          className={checked ? 'primary' : 'secondary'}
          onClick={() => submit(false)}
        >
          <Send />
          批量提交{checked ? ' · ' + names.length : ''}
        </button>
      </footer>
    </>
  )
}
