import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile, open, unlink } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { busyJob } from '../core/automation'
import {
  cancelFlag,
  cancelJob,
  createFolder,
  existingFolder,
  jobFolder,
  jobStatus,
  listJobs,
  loadWorker,
  persist,
  type WorkerState,
} from '../desktop/automation'
import { maxFileBytes } from '../desktop/projectStore'
import { executePipeline, inspectPipeline, manifestHash } from './workflow'
import { preflight, readPipeline, validatePipeline, type Pipeline } from './pipeline'
import { configure } from './runtime'
import { CliError, invalid, Outputs, readJson } from './io'
import type { Args } from './args'
import type { Execution } from './run'

const conflict = (msg: string) => new CliError('CONFLICT', msg, 3)
async function readSpec(id: string, signal: AbortSignal) {
  const dir = await existingFolder(id)
  const data = (await readJson(join(dir, 'request.json'), signal, true)) as Pipeline
  const p = validatePipeline(data.items, data.base, data.workflow)
  if (data.scope) p.scope = data.scope
  if (manifestHash(p) !== (await readFile(join(dir, 'request.sha256'), 'utf8')))
    throw conflict('任务快照被修改，请重新提交')
  return p
}
type LaunchOptions = Pick<Args, 'optional' | 'flag'>
async function launch(row: WorkerState, a: LaunchOptions) {
  await persist(row, true)
  const config = a.optional('config')
  // Secrets are inherited from the invoking CLI only. No env contents or
  // config paths are copied to request or status files.
  const args = [
    ...(process.argv[1].endsWith('.ts') ? ['--import', 'tsx'] : []),
    resolve(process.argv[1]),
    '--job-worker',
    row.id,
  ]
  try {
    if (config === '-') invalid('请使用本地配置文件')
    const worker = spawn(process.execPath, args, {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        CUTFLOW_JOB_TICKET: row.ticket,
        CUTFLOW_JOB_CONFIG: config ? resolve(config) : '',
        CUTFLOW_JOB_REMOTE: a.flag('allow-remote') ? '1' : '',
      },
    })
    await new Promise<void>((ok, fail) => {
      worker.once('spawn', ok)
      worker.once('error', fail)
    })
    worker.unref()
  } catch (e) {
    row.status = 'failed'
    row.error = '后台进程启动失败'
    await persist(row)
    throw e
  }
  return jobStatus(row.id)
}
export async function submit(p: Pipeline, a: LaunchOptions, name: string) {
  if (Buffer.byteLength(JSON.stringify(p)) > maxFileBytes) invalid('任务清单过大')
  await preflight(p, new Set(), () => 0)
  const id = 'job_' + randomUUID().replaceAll('-', '')
  const now = Date.now()
  const row: WorkerState = {
    id,
    ticket: randomUUID(),
    pid: process.pid,
    name: name.slice(0, 180),
    created: now,
    updated: now,
    status: 'starting',
    stage: '准备启动',
    completed: 0,
    total: p.items.length,
    attempt: 1,
    remote: a.flag('allow-remote'),
  }
  await createFolder(id)
  const dir = jobFolder(id)
  await writeFile(join(dir, 'request.json'), JSON.stringify(p), { flag: 'wx', mode: 0o600, flush: true })
  await writeFile(join(dir, 'request.sha256'), manifestHash(p), { flag: 'wx', mode: 0o600 })
  return launch(row, a)
}
export async function jobsCommand(a: Args, ctx: Execution) {
  const [action, arg] = a.args
  if (a.command === 'workflow') {
    a.count(2)
    if (action !== 'run') invalid('请使用 workflow run <流程.json>')
    if (ctx.dry && a.flag('background')) invalid('预检时请去掉 --background')
    if (a.flag('verify-edits')) {
      if (!ctx.dry || !a.flag('dry-run')) invalid('--verify-edits 需要同时指定 --dry-run')
      if (ctx.remote || a.flag('allow-remote')) invalid('--verify-edits 仅限离线，不能指定 --allow-remote')
      return inspectPipeline(arg, ctx)
    }
    const p = await readPipeline(arg, true, ctx.signal)
    return a.flag('background') ? submit(p, a, basename(arg)) : executePipeline(p, ctx)
  }
  if (action !== 'submit' && a.flag('workflow')) invalid('--workflow 仅用于提交')
  if (!['submit', 'retry'].includes(action) && ctx.remote) invalid('此操作无需 --allow-remote')
  a.count(action === 'list' ? 1 : 2)
  switch (action) {
    case 'list':
      return listJobs()
    case 'status':
      return jobStatus(arg)
    case 'cancel':
      return cancelJob(arg)
    case 'submit': {
      const p = await readPipeline(arg, a.flag('workflow'), ctx.signal)
      const name = arg === '-' ? String(p.items[0].name || '标准输入') : basename(arg)
      return submit(p, a, name)
    }
    case 'wait': {
      for (;;) {
        const row = await jobStatus(arg)
        if (!busyJob(row.status)) {
          if (row.status !== 'done') throw new CliError(row.status.toUpperCase(), row.error || row.stage)
          const dir = jobFolder(arg)
          const items = []
          for (let i = 0; i < row.total; i++) {
            const { files, duration, revision } = JSON.parse(
              await readFile(join(dir, 'done-' + i + '.json'), 'utf8'),
            )
            items.push({ files, duration, revision })
          }
          return { ...row, items }
        }
        ctx.progress(row.stage)
        await sleep(300, undefined, { signal: ctx.signal })
      }
    }
    case 'remove':
    case 'retry': {
      const dir = await existingFolder(arg)
      const current = await jobStatus(arg)
      if (busyJob(current.status)) throw conflict('任务仍在运行')
      // Reserve just this generation before retry or removal, then recheck.
      const lock = join(dir, 'action-' + current.attempt)
      const handle = await open(lock, 'wx', 0o600).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'EEXIST') throw conflict('重试或移除正在进行，若进程异常退出请核对任务锁 · ' + lock)
        throw e
      })
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, action, created: Date.now() }))
        const row = await loadWorker(arg)
        if (row.attempt !== current.attempt || busyJob(row.status)) throw conflict('任务状态已变化')
        if (action === 'remove') {
          await handle.close()
          await rm(dir, { recursive: true, force: true })
          return { id: arg, removed: true }
        }
        if (row.status === 'done') throw conflict('任务已完成')
        if (row.remote && !ctx.remote)
          throw new CliError(
            'REMOTE_DENIED',
            '上次任务允许外部调用，未确认的请求可能再次计费，核对后请加 --allow-remote',
            4,
          )
        await readSpec(arg, ctx.signal)
        return await launch(
          {
            ...row,
            attempt: row.attempt + 1,
            ticket: randomUUID(),
            pid: process.pid,
            stage: '准备恢复',
            status: 'starting',
            error: undefined,
            progress: undefined,
            remote: ctx.remote,
          },
          a,
        )
      } finally {
        await handle.close()
        await unlink(lock).catch(() => {})
      }
    }
    default:
      invalid('未知的 jobs 子命令')
  }
}

export async function worker(id: string, ctrl: AbortController) {
  const row = await loadWorker(id)
  const config = process.env.CUTFLOW_JOB_CONFIG || undefined
  const remote = process.env.CUTFLOW_JOB_REMOTE === '1'
  if (row.ticket !== process.env.CUTFLOW_JOB_TICKET || !['starting', 'cancelling'].includes(row.status))
    throw conflict('无效的启动请求')
  delete process.env.CUTFLOW_JOB_TICKET
  delete process.env.CUTFLOW_JOB_CONFIG
  delete process.env.CUTFLOW_JOB_REMOTE
  const { signal } = ctrl
  row.pid = process.pid
  row.status = 'running'
  row.stage = '检查任务'
  await persist(row)
  let pending = Promise.resolve()
  let last = 0
  function update(completed: number, stage: string, progress?: number) {
    row.completed = completed
    row.stage = stage.slice(0, 240)
    row.progress = progress
    if (progress !== undefined && progress < 1 && Date.now() - last < 250) return
    last = Date.now()
    const copy = { ...row }
    pending = pending.then(() => persist(copy)).catch((e) => ctrl.abort(e))
  }
  const cancel = () => {
    if (existsSync(cancelFlag(row))) ctrl.abort(new CliError('CANCELLED', '用户取消任务'))
  }
  const timer = setInterval(cancel, 150)
  const out = new Outputs(signal)
  try {
    cancel()
    await configure(config, signal)
    const p = await readSpec(id, signal)
    await executePipeline(p, { signal, out, remote, dry: false, progress: () => {} }, jobFolder(id), update)
    row.status = 'done'
    row.stage = '已完成'
    row.progress = 1
  } catch (e) {
    row.status = signal.aborted ? 'cancelled' : 'failed'
    if (signal.aborted) row.stage = '已取消'
    else row.error = (e instanceof Error ? e.message : '任务失败').slice(0, 1000)
  } finally {
    clearInterval(timer)
    await pending
    await persist(row)
    await out.clean()
  }
}
