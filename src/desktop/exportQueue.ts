import { randomUUID } from 'node:crypto'
import { constants, lstatSync, realpathSync, statSync } from 'node:fs'
import { copyFile, link, mkdtemp, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { validateEncoding } from '../core/encoding'
import { checkQuality, frameSize } from '../core/frameSize'
import { delivery } from '../core/delivery'
import { checkProject } from '../core/document'
import type { QueueAction, QueueItem, QueueRequest } from '../core/exportQueue'
import type { Project } from '../core/types'
import { batchExport } from './delivery'
import { render } from './media/render'
import { checkSources } from './projectMedia'

const maxJobs = 32
const maxBytes = 128 * 1024 * 1024
const active = (item: QueueItem) => item.status === 'waiting' || item.status === 'running'
const key = (path: string) => resolve(path).normalize('NFC').toLowerCase()
const canonical = (path: string) => key(join(realpathSync.native(dirname(path)), basename(path)))

// Store the project once, without editor caches, alternate cuts or unused transcripts.
// PNG strings are immutable. Copy their dictionary without duplicating the encoded data.
function snapshot({ project, frames, quality, mode, platform }: QueueRequest) {
  if (!['movie', 'flat', 'batch'].includes(mode) || typeof platform !== 'string')
    throw Error('无效的导出设置')
  checkQuality(quality)
  delivery(project, platform)
  if (mode !== 'batch' && !checkProject(project).duration) throw Error('没有可导出的视频')
  if (mode === 'batch' && !project.assets.some((a) => a.kind === 'video')) throw Error('请先导入视频')
  const data = JSON.stringify({
    ...project,
    transcript: undefined,
    versions: undefined,
    assets: project.assets.map(({ poster, peaks, imageUrl, ...asset }) => asset),
  })
  let bytes = Buffer.byteLength(data)
  const images: Record<string, string> = Object.create(null)
  if (mode !== 'batch') {
    if (!frames || typeof frames !== 'object' || Array.isArray(frames)) throw Error('导出字幕格式错误')
    for (const id of Object.keys(frames)) {
      const frame = frames[id]
      if (typeof frame !== 'string') throw Error('导出字幕格式错误')
      bytes += Buffer.byteLength(frame) + Buffer.byteLength(id) + 96
      if (bytes > maxBytes) break
      images[id] = frame
    }
  }
  return { data, images, bytes }
}

// These metadata reads happen once at the save-dialog boundary, before yielding
// to another enqueue. Keep the original revision across every retry.
function revision(path: string, folder: boolean) {
  const parent = statSync(folder ? path : dirname(path), { bigint: true })
  if (!parent.isDirectory()) throw Error('导出目录无效')
  const dir = [parent.dev, parent.ino].join(':')
  const file = folder ? undefined : lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (file && !file.isFile()) throw Error('请选择普通 MP4 文件，不能写入目录或符号链接')
  const stamp = file ? [dir, file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':') : dir
  return { stamp, file }
}

type Job = {
  item: QueueItem
  snapshot?: ReturnType<typeof snapshot>
  revision: string
  canonical: string
  controller?: AbortController
}

function verifyDestination(job: Job) {
  const { stamp, file } = revision(job.item.path, job.item.mode === 'batch')
  if (stamp !== job.revision) throw Error('排队后导出目标已变化，未覆盖文件。请选择新位置重新加入队列')
  return file
}

// A hard link publishes a complete file only if the destination is still free.
// Removable volumes such as exFAT may only support an exclusive copy.
async function publishNew(source: string, target: string) {
  try {
    await link(source, target)
  } catch (e) {
    if (!['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV'].includes((e as NodeJS.ErrnoException).code!)) throw e
    await copyFile(source, target, constants.COPYFILE_EXCL)
  }
}

async function execute(job: Job, signal: AbortSignal, progress: (fraction: number) => void) {
  const { mode, quality, platform, path, encoding } = job.item
  const { data, images } = job.snapshot!
  const { project, template } = delivery(JSON.parse(data) as Project, platform)
  signal.throwIfAborted()
  verifyDestination(job)
  await checkSources(project, mode === 'batch', signal)
  signal.throwIfAborted()
  if (mode === 'batch') {
    verifyDestination(job)
    return batchExport(project, path, quality, platform, progress, signal, true, encoding)
  }

  // render() protects its own output, which here is a staging file. Check the
  // user's actual destination as well, including hard links to an original.
  const previous = verifyDestination(job)
  if (previous) {
    for (const asset of project.assets) {
      signal.throwIfAborted()
      const info = await stat(asset.path, { bigint: true })
      if (previous.dev === info.dev && previous.ino === info.ino)
        throw Error('导出路径与原始素材相同，请选择其他位置')
    }
  }
  const stage = await mkdtemp(join(dirname(path), '.cutflow-queue-'))
  const movie = join(stage, 'movie.mp4')
  let recipe: string | undefined
  try {
    await render(
      project,
      checkProject(project),
      movie,
      frameSize(project, quality),
      images,
      progress,
      signal,
      { ...template, background: true, encoding },
    )
    signal.throwIfAborted()
    await checkSources(project, false, signal)
    signal.throwIfAborted()
    if (mode === 'flat') {
      const output = path + '.' + randomUUID().slice(0, 8) + '.json'
      const staged = join(stage, 'recipe.json')
      const doc = { clips: [{ src: basename(path) }], output: 'rendered-' + basename(path) }
      await writeFile(staged, JSON.stringify(doc, null, 2), { flag: 'wx', signal })
      await publishNew(staged, output)
      recipe = output
    }
    signal.throwIfAborted()
    verifyDestination(job)
    if (previous) await rename(movie, path)
    else await publishNew(movie, path)
    return recipe ?? path
  } catch (e) {
    if (recipe) await unlink(recipe).catch(() => {})
    throw e
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

export class ExportQueue {
  private jobs: Job[] = []
  private worker?: Promise<void>
  private closed = false

  constructor(private readonly changed: (items: QueueItem[]) => void) {}

  list(): QueueItem[] {
    return this.jobs.map(({ item }) => ({ ...item, encoding: { ...item.encoding } }))
  }

  isReserved(path: string) {
    const direct = key(path)
    const pending = this.jobs.filter(({ item }) => active(item))
    if (pending.some(({ item }) => key(item.path) === direct)) return true
    if (!pending.length) return false
    const target = canonical(path)
    return pending.some((job) => job.canonical === target)
  }

  async enqueue(request: QueueRequest, destination: string): Promise<string> {
    if (this.closed) throw Error('导出队列已关闭')
    if (this.jobs.length >= maxJobs) throw Error('导出队列最多保留 32 项，请清理已结束的任务')
    const { mode, quality, platform } = request
    const encoding = validateEncoding(request.encoding)
    if (!isAbsolute(destination) || (mode !== 'batch' && extname(destination).toLowerCase() !== '.mp4'))
      throw Error('请选择有效的导出路径')
    const path = resolve(destination)
    if (this.isReserved(path)) throw Error('导出路径已被队列占用，请选择其他位置')
    const expected = revision(path, mode === 'batch')
    const saved = snapshot(request)
    if (this.jobs.reduce((n, job) => n + (job.snapshot?.bytes ?? 0), saved.bytes) > maxBytes)
      throw Error('队列快照总量超过 128 MB，请清理已结束的任务或使用立即导出')
    const id = randomUUID()
    this.jobs.push({
      item: {
        id,
        name: request.project.name.slice(0, 160),
        path,
        mode,
        quality,
        encoding,
        platform,
        status: 'waiting',
        progress: 0,
      },
      snapshot: saved,
      canonical: canonical(path),
      revision: expected.stamp,
    })
    this.schedule()
    return id
  }

  action(action: QueueAction, id?: string) {
    if (this.closed) throw Error('导出队列已关闭')
    if (action === 'clear') {
      this.jobs = this.jobs.filter(({ item }) => active(item))
    } else {
      const job = this.jobs.find(({ item }) => item.id === id)
      if (!job) throw Error('找不到该导出任务')
      const { item } = job
      if (action === 'cancel' && active(item)) {
        if (job.controller) {
          job.controller.abort()
          return
        }
        item.status = 'cancelled'
      } else if (action === 'retry' && (item.status === 'cancelled' || item.status === 'failed')) {
        if (this.isReserved(item.path)) throw Error('导出路径已被队列占用，请稍后重试')
        item.status = 'waiting'
        item.progress = 0
        delete item.error
        this.jobs.splice(this.jobs.indexOf(job), 1)
        this.jobs.push(job)
        this.schedule()
        return
      } else if (action === 'remove' && !active(item)) {
        this.jobs.splice(this.jobs.indexOf(job), 1)
      } else throw Error('任务状态已经变化，请检查导出队列')
    }
    this.changed(this.list())
  }

  private schedule() {
    // Defer starting until the worker promise is visible to shutdown and
    // reentrant listeners. Retried jobs join the tail of the same FIFO.
    this.worker ??= Promise.resolve().then(() => this.drain())
    this.changed(this.list())
  }

  private async drain() {
    while (!this.closed) {
      const job = this.jobs.find(({ item }) => item.status === 'waiting')
      if (!job) break
      const { item } = job
      const controller = new AbortController()
      job.controller = controller
      item.status = 'running'
      this.changed(this.list())
      let sent = 0,
        percent = 0
      const progress = (fraction: number) => {
        if (!Number.isFinite(fraction) || controller.signal.aborted || fraction <= item.progress) return
        item.progress = Math.min(0.99, fraction)
        const now = Date.now(),
          next = Math.round(item.progress * 100)
        if (now - sent < 100 || next === percent) return
        sent = now
        percent = next
        this.changed(this.list())
      }
      try {
        item.path = await execute(job, controller.signal, progress)
        item.progress = 1
        item.status = 'done'
        delete job.snapshot
      } catch (e) {
        if (controller.signal.aborted) item.status = 'cancelled'
        else {
          item.status = 'failed'
          item.error = (e instanceof Error ? e.message : String(e)).slice(0, 2048)
        }
      }
      delete job.controller
      this.changed(this.list())
    }
    this.worker = undefined
  }

  async shutdown() {
    this.closed = true
    for (const job of this.jobs) {
      job.controller?.abort()
      if (job.item.status === 'waiting') job.item.status = 'cancelled'
    }
    await this.worker
    for (const job of this.jobs) delete job.snapshot
  }
}
