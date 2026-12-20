import { homedir, uptime } from 'node:os'
import { join, resolve } from 'node:path'
import { readdir, readFile, writeFile, lstat, mkdir } from 'node:fs/promises'
import { busyJob, jobId, jobStates, type AutomationRow } from '../core/automation'
import { atomicWrite } from './projectStore'

// Shared by Electron and the headless client. Every attempt owns its own
// state and cancellation flag. A late request cannot cancel a future retry.
export function jobRoot() {
  return resolve(process.env.CUTFLOW_JOBS_DIR || join(homedir(), '.cutflow', 'jobs'))
}
export function jobFolder(id: string) {
  if (!jobId(id)) throw Error('无效的任务编号')
  return join(jobRoot(), id)
}
export async function existingFolder(id: string) {
  const folder = jobFolder(id)
  if (!(await lstat(folder)).isDirectory()) throw Error('任务目录不可用')
  return folder
}
export function stateFile(row: Pick<AutomationRow, 'id' | 'attempt'>) {
  return join(jobFolder(row.id), 'run-' + row.attempt + '.json')
}
export function cancelFlag(row: Pick<AutomationRow, 'id' | 'attempt'>) {
  return stateFile(row) + '.cancel'
}
export interface WorkerState extends AutomationRow {
  pid: number
  ticket: string
}
export async function persist(row: WorkerState, first = false) {
  row.updated = Date.now()
  const path = stateFile(row)
  if (first) await writeFile(path, JSON.stringify(row), { flag: 'wx', mode: 0o600, flush: true })
  else await atomicWrite(path, JSON.stringify(row))
}
export async function createFolder(id: string) {
  await mkdir(jobRoot(), { recursive: true, mode: 0o700 })
  await mkdir(jobFolder(id), { mode: 0o700 })
}
export async function loadWorker(id: string) {
  const files = await readdir(await existingFolder(id))
  const attempt = files.reduce(
    (n, f) => (/^run-[1-9]\d{0,7}\.json$/.test(f) ? Math.max(n, Number(f.slice(4, -5))) : n),
    0,
  )
  if (!attempt) throw Error('找不到任务记录')
  const path = stateFile({ id, attempt })
  const st = await lstat(path)
  if (!st.isFile() || st.size > 65536) throw Error('无效的任务记录')
  const row = JSON.parse(await readFile(path, 'utf8')) as WorkerState
  if (
    row.id !== id ||
    row.attempt !== attempt ||
    !jobStates.includes(row.status) ||
    typeof row.name !== 'string' ||
    typeof row.stage !== 'string' ||
    typeof row.remote !== 'boolean' ||
    ![row.pid, row.created, row.updated, row.completed, row.total].every(Number.isSafeInteger) ||
    !row.ticket ||
    row.total < 1 ||
    row.total > 500 ||
    row.completed < 0 ||
    row.completed > row.total ||
    (row.progress !== undefined &&
      (!Number.isFinite(row.progress) || row.progress < 0 || row.progress > 1)) ||
    (row.error !== undefined && typeof row.error !== 'string') ||
    row.pid < 1
  )
    throw Error('无效的任务记录')
  if (busyJob(row.status)) {
    let alive = true
    try {
      process.kill(row.pid, 0)
    } catch (e) {
      alive = (e as NodeJS.ErrnoException).code !== 'ESRCH'
    }
    // Some macOS sandboxes disallow the system uptime query. A missing
    // boot estimate must not prevent cancellation of a live worker.
    let rebooted = false
    try {
      rebooted = Date.now() - row.updated > (uptime() + 5) * 1000
    } catch {}
    if (row.status === 'starting' ? Date.now() - row.updated > 30000 : !alive || rebooted) {
      row.status = 'interrupted'
      row.stage = '进程已中断，请核对最后一步后重试'
    } else if (files.includes('run-' + attempt + '.json.cancel')) row.status = 'cancelling'
  }
  return row
}
export async function jobStatus(id: string): Promise<AutomationRow> {
  const { pid, ticket, ...item } = await loadWorker(id)
  return item
}
export async function listJobs() {
  const folders = await readdir(jobRoot()).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  const result: AutomationRow[] = []
  const ids = folders.filter(jobId)
  for (let offset = 0; offset < ids.length; offset += 16) {
    const batch = await Promise.all(
      ids.slice(offset, offset + 16).map((id) => jobStatus(id).catch(() => null)),
    )
    for (const row of batch) if (row) result.push(row)
  }
  return result.sort((a, b) => b.updated - a.updated)
}
export async function cancelJob(id: string) {
  const row = await jobStatus(id)
  if (busyJob(row.status)) {
    await writeFile(cancelFlag(row), 'cancel', { flag: 'wx', mode: 0o600 }).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e
      },
    )
  }
  return jobStatus(id)
}
