import { stat } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import { checkAssetCount, checkProject } from '../core/document'
import type { Asset, Project, Timeline } from '../core/types'
import type { Payloads } from './ipc/channels'
import { filmstrip, prepare, probe, smoothProxy } from './media/assets'
import { mediaFingerprint } from './projectMedia'
import { trimProxyCache } from './proxyCache'

export const extensions = [
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mkv',
  'avi',
  'mts',
  'm2ts',
  'png',
  'gif',
  'jpg',
  'jpeg',
  'webp',
  'mp3',
  'm4a',
  'aac',
  'wav',
  'ogg',
  'opus',
  'flac',
]

export const validMedia = (path: string) =>
  typeof path === 'string' &&
  isAbsolute(path) &&
  !/^[\\/]{2}/.test(path) &&
  extensions.includes(extname(path).slice(1).toLowerCase())

type Send = <K extends 'status' | 'strip' | 'peaks'>(name: K, data: Payloads[K]) => void

export class AssetRegistry {
  readonly paths = new Map<string, string>()
  readonly assets = new Map<string, Asset>()
  private readonly placeholders = new Map<string, Asset>()
  private readonly tasks = new Map<string, AbortController>()
  private readonly closing = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  private thumbnails = Promise.resolve()
  private smoothTail = Promise.resolve()
  private smooth = new Map<string, { ctrl: AbortController; task: Promise<string | null> }>()

  constructor(
    private readonly cacheDir: string,
    private readonly send: Send,
    private readonly analyzePoster?: (poster?: string) => Asset['visual'],
  ) {}

  private track<T>(task: Promise<T>) {
    this.pending.add(task)
    const done = () => this.pending.delete(task)
    task.then(done, done)
    return task
  }

  ingest(files: string[], signal: AbortSignal): Promise<Asset[]> {
    return this.track(this.load(files, AbortSignal.any([signal, this.closing.signal])))
  }

  private async load(files: string[], signal: AbortSignal) {
    signal.throwIfAborted()
    checkAssetCount(files.length)
    if (files.length) await trimProxyCache(this.cacheDir, new Set([...this.paths.values(), ...files]))
    const batch: Asset[] = []
    // An auxiliary scan may complete while a later source is still loading.
    // Don't send updates for a batch the editor might never receive.
    let buffered: Array<() => void> | undefined = []
    const notify = (publish: () => void) => {
      if (buffered) buffered.push(publish)
      else publish()
    }
    try {
      for (const file of files) {
        signal.throwIfAborted()
        if (!validMedia(file) || !(await stat(file).catch(() => undefined))?.isFile())
          throw Error('找不到本地素材或格式不支持：' + file)
        signal.throwIfAborted()
        this.send('status', `正在读取素材 ${batch.length + 1} / ${files.length}`)
        const asset = await probe(file, signal)
        asset.fingerprint = await mediaFingerprint(file)
        signal.throwIfAborted()
        this.send('status', '准备预览 · ' + asset.name)
        batch.push(asset)
        await this.publish(asset, signal, notify)
      }
      signal.throwIfAborted()
      if (batch.some((asset) => !this.assets.has(asset.id))) throw Error('已取消导入')
      for (const publish of buffered) publish()
      signal.throwIfAborted()
      return batch
    } catch (error) {
      this.discard(batch)
      throw error
    } finally {
      buffered = undefined
    }
  }

  private async publish(asset: Asset, signal: AbortSignal, notify: (publish: () => void) => void) {
    signal.throwIfAborted()
    const { id } = asset
    const task = new AbortController()
    const lifetime = AbortSignal.any([signal, task.signal])
    this.tasks.set(id, task)
    lifetime.addEventListener(
      'abort',
      () => {
        this.tasks.delete(id)
        this.assets.delete(id)
        this.paths.delete(id)
        this.paths.delete('still-' + id)
        this.paths.delete('gif-' + id)
        this.paths.delete('smooth-' + id)
        this.smooth.get(id)?.ctrl.abort()
      },
      { once: true },
    )

    // The proxy and poster suffice for first playback. Continue scanning audio
    // after that point, keeping its completion tracked until process shutdown.
    const preview = await new Promise<{ path: string; poster?: string }>((ready, reject) => {
      this.track(
        prepare(asset, this.cacheDir, lifetime, ready).then(({ peaks }) => {
          if (peaks)
            notify(() => {
              if (lifetime.aborted) return
              asset.peaks = peaks
              this.send('peaks', { id, peaks })
            })
        }, reject),
      )
    })
    lifetime.throwIfAborted()
    asset.poster = preview.poster
    asset.visual = this.analyzePoster?.(preview.poster)
    lifetime.throwIfAborted()
    this.paths.set(id, preview.path)
    asset.url = 'cutmedia://local/' + id
    if (asset.gif) this.paths.set('gif-' + id, asset.path)
    if (asset.still) {
      this.paths.set('still-' + id, asset.path)
      asset.imageUrl = 'cutmedia://local/still-' + id
    }
    this.assets.set(id, asset)
    if (asset.kind === 'video') {
      // Keep a single thumbnail decoder running across imports.
      this.thumbnails = this.thumbnails
        .then(async () => {
          const strip = await filmstrip(preview.path, asset.duration, this.cacheDir, lifetime)
          if (strip)
            notify(() => {
              if (!lifetime.aborted) this.send('strip', { id, strip })
            })
        })
        .catch(() => {})
    }
  }

  async smoothPreview(id: string, cancel = false): Promise<string | null> {
    const ready = this.smooth.get(id)
    if (cancel) {
      ready?.ctrl.abort()
      this.smooth.delete(id)
      return null
    }
    const asset = this.assets.get(id)
    const source = this.paths.get(id)
    const lifetime = this.tasks.get(id)
    if (!asset || !source || !lifetime) throw Error('找不到已导入的视频')
    if (
      asset.still ||
      asset.kind !== 'video' ||
      (Math.max(asset.width, asset.height) <= 640 && Math.min(asset.width, asset.height) <= 360)
    )
      return null
    if (ready) return ready.task
    const key = 'smooth-' + id
    const url = 'cutmedia://local/' + key
    if (this.paths.has(key)) return url
    const ctrl = new AbortController()
    const signal = AbortSignal.any([ctrl.signal, lifetime.signal, this.closing.signal])
    const task = this.smoothTail
      .then(async () => {
        signal.throwIfAborted()
        if (asset.fingerprint && (await mediaFingerprint(asset.path)) !== asset.fingerprint)
          throw Error('原片发生变化，请重新导入')
        const file = await smoothProxy(asset, source, this.cacheDir, signal)
        signal.throwIfAborted()
        this.paths.set(key, file)
        return url
      })
      .finally(() => {
        if (this.smooth.get(id)?.ctrl === ctrl) this.smooth.delete(id)
      })
    this.smoothTail = task.then(
      () => {},
      () => {},
    )
    this.smooth.set(id, { ctrl, task })
    return this.track(task)
  }

  // A failed project validation can discard only its own newly imported IDs.
  discard(imported: readonly Pick<Asset, 'id'>[]) {
    for (const { id } of imported) this.tasks.get(id)?.abort()
  }

  retain(ids: string[]) {
    const keep = new Set(ids)
    for (const [id, task] of this.tasks) if (!keep.has(id)) task.abort()
  }

  // A missing reference is never a file capability. Keep it out of both
  // assets (media jobs) and paths (the renderer's local media protocol).
  registerOffline(asset: Asset, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!asset.offline || this.tasks.has(asset.id)) throw Error('无效的离线素材')
    const lifetime = new AbortController()
    this.tasks.set(asset.id, lifetime)
    this.placeholders.set(asset.id, asset)
    AbortSignal.any([lifetime.signal, this.closing.signal, signal]).addEventListener(
      'abort',
      () => {
        this.tasks.delete(asset.id)
        this.placeholders.delete(asset.id)
      },
      { once: true },
    )
  }

  offlineAsset(id: string) {
    const asset = this.placeholders.get(id)
    if (!asset) throw Error('该离线素材已失效，请刷新工程')
    return asset
  }

  hydrate(p: Project, allowOffline = false): Timeline {
    p.assets = p.assets.map((a) => {
      const asset = this.assets.get(a.id) ?? this.placeholders.get(a.id)
      if (asset?.offline && !allowOffline) throw Error('素材离线，请先重新连接 · ' + asset.name)
      if (!asset) throw Error('请重新导入素材')
      return asset
    })
    return checkProject(p)
  }

  async shutdown(): Promise<void> {
    this.closing.abort()
    await Promise.allSettled([...this.pending, this.thumbnails])
  }
}
