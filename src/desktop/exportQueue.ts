import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { mkdtemp, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { projectEncoding, validateEncoding } from '../core/encoding'
import { checkQuality, frameSize } from '../core/frameSize'
import { batchAssets } from '../core/mediaRoles'
import { delivery } from '../core/delivery'
import { checkProject } from '../core/document'
import type { QueueAction, QueueItem, QueueRequest } from '../core/exportQueue'
import type { Project } from '../core/types'
import { batchFile } from './delivery'
import { validMedia } from './assetRegistry'
import { canOpenOffline } from './offlineMedia'
import { exportWindow } from '../core/exportRange'
import { queuedBatch, publishNew } from './queuedBatch'
import { ExportRecovery, maxBytes, maxJobs, type BatchCheckpoint, type StoredExport } from './exportRecovery'
import { validSegmentSeconds, type SegmentProgress } from '../core/segments'
import { renderDelivery, type ResumeSettings } from './segmentedExport'
import { segmentFolder } from './segmentCache'
import { movieSources, requireOnline } from './media/renderInputs'
import { checkSources } from './projectMedia'
import { qualityVersion } from './qualityScan'

const active = (item: QueueItem) => item.status === 'waiting' || item.status === 'running'
const ended = (item: QueueItem) => !active(item) && item.status !== 'paused'
const canRestart = (item: QueueItem, action: QueueAction) =>
  (action === 'retry' && (item.status === 'cancelled' || item.status === 'failed')) ||
  (action === 'resume' && item.status === 'paused')
const key = (path: string) => resolve(path).normalize('NFC').toLowerCase()
const canonical = (path: string) => key(join(realpathSync.native(dirname(path)), basename(path)))

// Store the project once, without editor caches, alternate cuts or unused transcripts.
// PNG strings are immutable. Copy their dictionary without duplicating the encoded data.
function snapshot({ project, frames, quality, mode, platform, selection, encoding }: QueueRequest) {
  if (!['movie', 'flat', 'batch'].includes(mode) || typeof platform !== 'string')
    throw Error('无效的导出设置')
  checkQuality(quality)
  delivery(project, platform)
  const timeline = checkProject(project)
  if (selection !== undefined && mode === 'batch')
    exportWindow(timeline.duration, projectEncoding(project, encoding).fps, selection, mode)
  if (mode !== 'batch' && !timeline.duration) throw Error('没有可导出的视频')
  if (mode !== 'batch')
    movieSources(project.assets, timeline, projectEncoding(project, encoding).fps, selection)
  const data = JSON.stringify({
    ...project,
    operations: project.operations.map(({ prompt, ...op }) => op),
    assistant: undefined,
    transcript: undefined,
    subtitleLibrary: undefined,
    versions: undefined,
    assets: project.assets.map(({ poster, peaks, imageUrl, visual, url, gifFrameTimes, ...asset }) => asset),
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
  batch?: BatchCheckpoint
  inspected?: Map<string, string>
  sources: string[]
  batchNames: string[]
  batchInputs?: string[]
  restored?: boolean
  created: number
  controller?: AbortController
}

function verifyDestination(job: Job) {
  const { stamp, file } = revision(job.item.path, job.item.mode === 'batch')
  if (stamp !== job.revision || canonical(job.item.path) !== job.canonical)
    throw Error('排队后导出目标已变化，未覆盖文件。请选择新位置重新加入队列')
  return file
}

async function execute(
  job: Job,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  checkpoint: (s: BatchCheckpoint) => Promise<void>,
  onMovie?: (path: string) => Promise<void>,
  resume?: ResumeSettings,
) {
  const { mode, quality, platform, path, encoding } = job.item
  const { data, images } = job.snapshot!
  const { project, template } = delivery(JSON.parse(data) as Project, platform)
  signal.throwIfAborted()
  verifyDestination(job)
  if (mode === 'batch')
    return queuedBatch(
      project,
      job.item,
      job.batch,
      checkpoint,
      () => verifyDestination(job),
      signal,
      progress,
      job.batchInputs,
      onMovie,
    )
  const timeline = checkProject(project)
  const assets = movieSources(project.assets, timeline, encoding.fps, job.item.selection)
  await checkSources({ ...project, assets }, false, signal)
  signal.throwIfAborted()

  // render() protects its own output, which here is a staging file. Check the
  // user's actual destination as well, including hard links to an original.
  const previous = verifyDestination(job)
  if (previous) {
    for (const asset of project.assets) {
      signal.throwIfAborted()
      if (asset.offline) continue
      const info = await stat(asset.path, { bigint: true })
      if (previous.dev === info.dev && previous.ino === info.ino)
        throw Error('导出路径与原始素材相同，请选择其他位置')
    }
  }
  const stage = await mkdtemp(join(dirname(path), '.cutflow-queue-'))
  const movie = join(stage, 'movie.mp4')
  let recipe: string | undefined
  try {
    await renderDelivery(
      project,
      timeline,
      movie,
      frameSize(project, quality),
      images,
      progress,
      signal,
      {
        ...template,
        background: true,
        encoding,
        selection: job.item.selection,
      },
      resume,
    )
    signal.throwIfAborted()
    await checkSources({ ...project, assets }, false, signal)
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
    await onMovie?.(path)
    return recipe ?? path
  } catch (e) {
    if (recipe) await unlink(recipe).catch(() => {})
    throw e
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

function makeJob(
  id: string,
  request: QueueRequest,
  path: string,
  metadata?: Pick<StoredExport, 'canonical' | 'revision' | 'created'>,
): Job {
  const { project, mode, quality, platform, selection } = request
  if (
    request.segmentSeconds !== undefined &&
    (!validSegmentSeconds(request.segmentSeconds) || mode === 'batch')
  )
    throw Error('仅成片和合成工程可按 10 至 600 秒分段')
  if (request.inspect !== undefined && typeof request.inspect !== 'boolean') throw Error('无效的质检设置')
  const encoding = projectEncoding(project, request.encoding)
  if (
    !isAbsolute(path) ||
    path.includes('\0') ||
    /^[\\/]{2}/.test(path) ||
    (mode !== 'batch' && extname(path).toLowerCase() !== '.mp4')
  )
    throw Error('请选择有效的导出路径')
  path = resolve(path)
  const saved = snapshot(request)
  if (mode !== 'batch' && project.assets.some((a) => key(a.path) === key(path)))
    throw Error('导出路径与原始素材相同，请选择其他位置')
  if (mode !== 'batch' && request.batchInputs !== undefined) throw Error('仅批量导出可指定素材')
  // Before selection support, every visual source was an output. Preserve
  // that original order on recovery so existing checkpoints never shift.
  const previous =
    metadata && !request.batchInputs
      ? project.assets.filter((a) => a.kind === 'video').map((a) => a.id)
      : undefined
  const inputs = mode === 'batch' ? batchAssets(project, request.batchInputs ?? previous) : []
  if (mode === 'batch' && !inputs.length) throw Error('请先选择要批量处理的视频或图片')
  requireOnline(inputs, '批量导出')
  const batchNames = inputs.map((a) => a.name)
  return {
    item: {
      id,
      name: project.name.slice(0, 160),
      path,
      mode,
      quality,
      encoding,
      platform,
      ...(request.segmentSeconds ? { segmentSeconds: request.segmentSeconds } : {}),
      ...(request.inspect ? { inspect: true } : {}),
      ...(selection ? { selection: [...selection] } : {}),
      ...(mode === 'batch' ? { total: batchNames.length, completed: 0 } : {}),
      status: metadata ? 'paused' : 'waiting',
      progress: 0,
    },
    snapshot: saved,
    sources: project.assets.filter((a) => !a.offline).map((a) => a.path),
    batchNames,
    ...(mode === 'batch' && { batchInputs: inputs.map((a) => a.id) }),
    restored: !!metadata,
    created: metadata?.created ?? Date.now(),
    canonical: metadata?.canonical ?? canonical(path),
    revision: metadata?.revision ?? revision(path, mode === 'batch').stamp,
  }
}

function setBatch(job: Job, state: BatchCheckpoint) {
  job.batch = state
  job.item.directory = join(job.item.path, state.folder)
  job.item.completed = state.files.length
}

function resumeProgress(item: QueueItem) {
  if (item.segments?.total && item.segments.stage !== 'continuous')
    return (0.87 * item.segments.completed) / item.segments.total
  return item.total ? (item.completed ?? 0) / item.total : 0
}

function recoverable(job: Job) {
  const { canonical, revision, created } = job
  const { path, mode, platform, quality, encoding, selection } = job.item
  const { data, images } = job.snapshot!
  return {
    canonical,
    revision,
    created,
    path,
    request: {
      mode,
      platform,
      quality,
      encoding,
      selection,
      project: JSON.parse(data) as Project,
      batchInputs: job.batchInputs,
      inspect: job.item.inspect,
      segmentSeconds: job.item.segmentSeconds,
      frames: images,
    },
  }
}

function validateStored(record: StoredExport) {
  if (
    !Number.isSafeInteger(record.created) ||
    typeof record.revision !== 'string' ||
    !/^-?\d+:-?\d+(?::-?\d+){0,5}$/.test(record.revision) ||
    typeof record.canonical !== 'string' ||
    !isAbsolute(record.canonical)
  )
    throw Error('导出记录不完整')
  for (const a of record.request.project.assets) {
    if (
      (a.offline === true
        ? !canOpenOffline(a)
        : !validMedia(a.path) || !a.fingerprint || !/^[a-f0-9]{64}$/.test(a.fingerprint)) ||
      typeof a.name !== 'string' ||
      typeof a.id !== 'string' ||
      !['audio', 'video'].includes(a.kind) ||
      ![a.duration, a.width, a.height, a.fps].every(Number.isFinite) ||
      a.duration <= 0
    )
      throw Error('原片信息不完整')
  }
}

// Without a storage path, the headless queue remains usable for transient renders.
// The desktop always commits the snapshot before reporting a successful enqueue.
export class ExportQueue {
  private jobs: Job[] = []
  private worker?: Promise<void>
  private closed = false
  private readonly archive?: ExportRecovery
  private writes: Promise<void>
  readonly ready: Promise<void>
  private readonly exit = Error('应用退出')

  constructor(
    private readonly changed: (items: QueueItem[]) => void,
    directory?: string,
    private readonly confirmReplace?: (path: string) => Promise<boolean>,
    private readonly onMovie?: (path: string) => void,
  ) {
    if (directory) this.archive = new ExportRecovery(directory)
    this.ready = this.archive ? this.restore(this.archive) : Promise.resolve()
    this.writes = this.ready.catch(() => {})
  }

  get segmentDirectory() {
    if (!this.archive) throw Error('请先配置导出缓存目录')
    return join(this.archive.directory, segmentFolder)
  }

  private async restore(archive: ExportRecovery) {
    const ids = await archive.ids()
    for (const id of ids) {
      try {
        const entry = await archive.read(id)
        validateStored(entry)
        const job = makeJob(id, entry.request, entry.path, entry)
        this.capacity(job)
        if (job.item.mode === 'batch') {
          const state = await archive.progress(id, job.item.total!)
          if (state) setBatch(job, state)
        }
        if (job.item.segmentSeconds) job.item.segments = await archive.segments(id)
        job.item.progress = resumeProgress(job.item)
        this.jobs.push(job)
      } catch {
        // Never trust a partial document enough to run it or remove an output.
        // Keep the record visible so the user can remove only this entry.
        this.jobs.push({
          item: {
            id,
            name: '无法恢复的导出记录',
            quality: 720,
            mode: 'movie',
            platform: 'current',
            path: join(archive.directory, id + '.job'),
            encoding: validateEncoding(),
            status: 'failed',
            progress: 0,
            unreadable: true,
            error: '记录损坏或版本不兼容。请打开原工程重新加入队列。',
          },
          sources: [],
          batchNames: [],
          canonical: '',
          revision: '',
          created: 0,
        })
      }
    }
    this.jobs.sort((a, b) => a.created - b.created)
    if (ids.length) this.changed(this.list())
  }

  private serial<T>(task: () => Promise<T>) {
    const next = this.writes.then(task)
    this.writes = next.then(
      () => {},
      () => {},
    )
    return next
  }

  private capacity(job: Job) {
    if (this.jobs.length >= maxJobs) throw Error('导出队列最多保留 32 项，请清理已结束的任务')
    if (this.jobs.reduce((n, j) => n + (j.snapshot?.bytes ?? 0), job.snapshot?.bytes ?? 0) > maxBytes)
      throw Error('队列快照总量超过 128 MB，请清理已结束的任务或使用立即导出')
  }

  list(): QueueItem[] {
    return this.jobs.map(({ item }) => ({
      ...item,
      encoding: { ...item.encoding },
      ...(item.segments ? { segments: { ...item.segments } } : {}),
      ...(item.selection ? { selection: [...item.selection] } : {}),
    }))
  }

  protectedMedia(): string[] {
    return this.jobs.flatMap(({ item, sources, batchNames }) => [
      ...sources,
      item.path,
      ...(item.directory ? batchNames.map((name, i) => batchFile(item.directory!, i, name)) : []),
    ])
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
    if (this.isReserved(destination)) throw Error('导出路径已被队列占用，请选择其他位置')
    if (request.segmentSeconds !== undefined && !this.archive) throw Error('分段续算需要持久化队列')
    const id = randomUUID()
    const job = makeJob(id, request, destination)
    const commit = async () => {
      if (this.closed) throw Error('导出队列已关闭')
      if (this.archive && this.isReserved(job.item.path)) throw Error('导出路径已被队列占用，请选择其他位置')
      this.capacity(job)
      if (this.archive) {
        await this.ready
        job.created = Math.max(job.created, ...this.jobs.map((j) => j.created + 1))
        const record = recoverable(job)
        validateStored(record)
        await this.archive.save(id, record)
      }
      this.jobs.push(job)
      this.schedule()
      return id
    }
    return this.archive ? this.serial(commit) : commit()
  }

  action(action: QueueAction, id?: string) {
    if (!this.archive) return this.transition(action, id)
    const archive = this.archive
    return this.serial(async () => {
      if (this.closed) throw Error('导出队列已关闭')
      const job = this.jobs.find((j) => j.item.id === id)
      if (action === 'clear' || (action === 'remove' && job && !active(job.item))) {
        const records = action === 'clear' ? this.jobs.filter((j) => ended(j.item)) : [job!]
        // Do not hide a paused snapshot from the user if deleting its record fails.
        for (const entry of records) {
          await archive.discard(entry.item.id)
          this.transition('remove', entry.item.id)
        }
        return
      }
      if (job?.snapshot && canRestart(job.item, action)) {
        if (job.restored && verifyDestination(job)) {
          if (!this.confirmReplace) throw Error('恢复需要再次确认替换目标，请选择新位置重新加入队列')
          if (!(await this.confirmReplace(job.item.path))) return
        }
        if (action === 'retry' && job.item.status === 'cancelled') {
          if (this.isReserved(job.item.path)) throw Error('导出路径已被队列占用，请稍后重试')
          if (job.batch) await archive.checkpoint(job.item.id, job.batch)
          await archive.save(job.item.id, recoverable(job))
        }
      }
      this.transition(action, id)
      if (action === 'cancel' && job?.item.status === 'cancelled') await archive.discard(job.item.id)
    })
  }

  private transition(action: QueueAction, id?: string) {
    if (this.closed) throw Error('导出队列已关闭')
    if (action === 'clear') {
      this.jobs = this.jobs.filter(({ item }) => !ended(item))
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
      } else if (job.snapshot && canRestart(item, action)) {
        if (this.isReserved(item.path)) throw Error('导出路径已被队列占用，请稍后重试')
        item.status = 'waiting'
        item.progress = resumeProgress(item)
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

  private async inspectMovie(job: Job, path: string) {
    if (!job.item.inspect || !this.onMovie) return
    try {
      // Retries revisit completed members. Preserve the current review only
      // for the same file version in this session. A restart needs a fresh scan.
      const stamp = await qualityVersion(path)
      if (!stamp) throw Error('无效的成片')
      if (job.inspected?.get(path) === stamp) return
      await this.onMovie(path)
      job.inspected ??= new Map()
      job.inspected.set(path, stamp)
    } catch {
      // Inspection is optional and must never roll back a published movie.
      job.item.error = '成片已导出，但未能启动质检。请在成片质检中手动添加文件。'
    }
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
      const checkpoint = async (s: BatchCheckpoint) => {
        if (this.archive) await this.archive.checkpoint(item.id, s)
        setBatch(job, s)
        this.changed(this.list())
      }
      const report = async (s: SegmentProgress) => {
        // Recheck each cached segment after resuming. A user may have cleared
        // the cache or changed a source since the last checkpoint.
        if (s.stage === 'video' && !s.completed) item.progress = 0
        item.segments = s
        if (s.stage === 'video' && s.completed) await this.archive!.saveSegments(item.id, s)
        this.changed(this.list())
      }
      let status: QueueItem['status']
      let result = item.path
      try {
        result = await execute(
          job,
          controller.signal,
          progress,
          checkpoint,
          (path) => this.inspectMovie(job, path),
          item.segmentSeconds
            ? { seconds: item.segmentSeconds, directory: this.segmentDirectory, report }
            : undefined,
        )
        status = 'done'
      } catch (e) {
        if (controller.signal.aborted)
          status = this.archive && controller.signal.reason === this.exit ? 'paused' : 'cancelled'
        else {
          status = 'failed'
          item.error = (e instanceof Error ? e.message : String(e)).slice(0, 2048)
        }
      }
      // Keep ownership until cleanup finishes. A retry must never race a late
      // unlink from the preceding run of that same job.
      if (this.archive && (status === 'done' || status === 'cancelled')) {
        await this.archive.discard(item.id).catch(() => {
          item.error = '未能清除本地导出记录。请检查磁盘权限。'
        })
      }
      delete job.controller
      item.status = status
      if (status === 'done') {
        if (item.segments?.stage === 'join') item.segments.stage = 'complete'
        item.path = result
        item.progress = 1
        delete job.snapshot
        delete job.inspected
      }
      this.changed(this.list())
    }
    this.worker = undefined
  }

  async shutdown() {
    this.closed = true
    for (const job of this.jobs) {
      job.controller?.abort(this.exit)
      if (job.item.status === 'waiting') job.item.status = this.archive ? 'paused' : 'cancelled'
    }
    await this.writes
    await this.worker
    for (const job of this.jobs) delete job.snapshot
  }
}
