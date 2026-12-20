import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  brandTags,
  isBrandCommand,
  isBrandItem,
  type BrandCommand,
  type BrandItem,
} from '../core/brandLibrary'
import { checkAssetCount } from '../core/document'
import { checkRole } from '../core/mediaRoles'
import type { Asset } from '../core/types'
import { type AssetRegistry, validMedia } from './assetRegistry'
import { probe } from './media/assets'
import { input, run } from './media/runtime'
import { mediaFingerprint } from './projectMedia'
import { fileVersion, ProjectConflict, publishProject } from './projectWrites'

type Registry = Pick<AssetRegistry, 'assets' | 'ingest' | 'discard'>
type Picker = (action: 'add' | 'relink', stickers: boolean) => Promise<string[]>
type Entry = {
  item: Omit<BrandItem, 'offline'>
  // An absolute reference or a private library directory, never a renderer argument.
  source: string
  revision: string
  recording?: boolean
}
const maxIndexBytes = 64 * 1024 * 1024
const mismatch = () => Error('品牌素材与原件不匹配，请重新关联原始文件')
const sameMedia = (asset: Asset, item: Entry['item']) =>
  asset.kind === item.kind &&
  Math.abs(asset.duration - item.duration) <= 0.001 &&
  !!asset.still === !!item.still &&
  !!asset.gif === !!item.gif

async function revision(path: string) {
  if (!validMedia(path)) throw Error('请选择本地媒体文件')
  const s = await lstat(path, { bigint: true })
  if (!s.isFile() || !s.size) throw Error('请选择有效的本地媒体文件')
  return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':')
}

// Project fingerprints sample long files. Distinct recordings can share all
// sampled regions, so only a complete digest identifies a library item.
async function digest(path: string, signal: AbortSignal) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path, { signal })) hash.update(bytes)
  return hash.digest('hex')
}

async function thumbnail(asset: Asset, signal: AbortSignal) {
  if (asset.kind !== 'video') return
  if (asset.poster && asset.poster.length <= 128 * 1024) return asset.poster
  const jpg = await run(
    'ffmpeg',
    [
      ...input(asset.path),
      '-map',
      '0:V:0',
      '-frames:v',
      '1',
      '-vf',
      'scale=192:128:force_original_aspect_ratio=decrease',
      '-f',
      'image2pipe',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ],
    { signal },
  ).catch(() => undefined)
  if (jpg?.length && jpg.length < 96 * 1024) return 'data:image/jpeg;base64,' + jpg.toString('base64')
}

export class BrandLibrary {
  private readonly root: string
  private readonly index: string
  private readonly verified = new Map<string, { path: string; revision: string; matches: boolean }>()
  private tail = Promise.resolve()

  constructor(
    profile: string,
    private registry: Registry,
    private pick: Picker,
  ) {
    this.root = join(profile, 'brand-library-v1')
    this.index = join(this.root, 'index.json')
  }

  private path(entry: Entry) {
    return entry.item.mode === 'copy' ? join(this.root, entry.source, entry.item.name) : entry.source
  }

  private async read() {
    const entries = new Map<string, Entry>()
    const invalid = Error('品牌素材库索引损坏，已保留原文件')
    const stat = await lstat(this.index).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!stat) return entries
    if (!stat.isFile() || stat.size > maxIndexBytes) throw invalid
    const raw = await readFile(this.index, 'utf8')
    let rows: unknown
    try {
      rows = JSON.parse(raw)
    } catch {
      throw invalid
    }
    if (!Array.isArray(rows)) throw invalid
    for (const row of rows) {
      if (
        !row ||
        typeof row.revision !== 'string' ||
        typeof row.source !== 'string' ||
        !isBrandItem({ ...row.item, offline: false }) ||
        entries.has(row.item.id) ||
        (row.item.mode === 'copy' && !/^file-[\w-]{6}$/.test(row.source)) ||
        !validMedia(this.path(row))
      )
        throw invalid
      entries.set(row.item.id, row)
    }
    return entries
  }

  private async publish(data: string, expected: string | undefined, signal: AbortSignal) {
    const temp = this.index + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, data, { flag: 'wx', mode: 0o600, flush: true, signal })
      await publishProject(temp, this.index, expected, signal)
    } finally {
      await unlink(temp).catch(() => {})
    }
  }

  private async verifiedRevision(entry: Entry, signal: AbortSignal) {
    const path = this.path(entry)
    const { id } = entry.item
    try {
      const before = await revision(path)
      if (before === entry.revision) return before
      // Keep only the latest result per item. A relocated original and a
      // same-name substitute both need at most one full read per revision.
      const hit = this.verified.get(id)
      if (hit?.path === path && hit.revision === before) return hit.matches ? before : undefined
      const matches = (await digest(path, signal).catch(() => undefined)) === id
      signal.throwIfAborted()
      if ((await revision(path)) !== before) return
      this.verified.set(id, { path, revision: before, matches })
      if (matches) return before
    } catch {
      signal.throwIfAborted()
      this.verified.delete(id)
    }
  }

  // Build the complete replacement index before publishing. A private copy
  // may back other saved projects, even after its library entry is removed.
  private async store(
    entries: Map<string, Entry>,
    source: string | Asset,
    command: Extract<BrandCommand, { action: 'add' }>,
    created: string[],
    signal: AbortSignal,
    original?: Entry,
  ) {
    const path = typeof source === 'string' ? source : source.path
    const before = await revision(path)
    const fingerprint = await mediaFingerprint(path)
    if (typeof source !== 'string' && source.fingerprint !== fingerprint) throw mismatch()
    const id = await digest(path, signal)
    if (original && id !== original.item.id) throw mismatch()
    const previous = entries.get(id)
    const asset = typeof source === 'string' ? await probe(path, signal) : source
    if (original && !sameMedia(asset, original.item)) throw mismatch()
    const role = command.role ?? previous?.item.role
    if (role) checkRole(asset, role)
    const item: Entry['item'] = {
      id,
      fingerprint,
      name: previous?.item.name ?? basename(path),
      mode: command.mode,
      tags: brandTags([...(previous?.item.tags ?? []), ...(command.tags ?? [])]),
      kind: asset.kind,
      duration: asset.duration,
      ...(asset.still && { still: true }),
      ...(asset.gif && { gif: true }),
      ...(role && { role }),
      poster: previous?.item.poster ?? (await thumbnail(asset, signal)),
    }
    if (!isBrandItem({ ...item, offline: false })) throw Error('品牌素材信息无效')
    const entry: Entry = { item, source: path, revision: before }
    if (asset.recording || previous?.recording) entry.recording = true
    if (previous?.item.mode === 'copy' && (await this.verifiedRevision(previous, signal))) {
      // A duplicate can add tags but must not turn a durable copy into a reference.
      entry.source = previous.source
      entry.revision = previous.revision
      item.mode = 'copy'
    } else if (item.mode === 'copy') {
      const dir = await mkdtemp(join(this.root, 'file-'))
      created.push(dir)
      entry.source = basename(dir)
      const target = this.path(entry)
      await pipeline(createReadStream(path), createWriteStream(target, { flags: 'wx', mode: 0o600 }), {
        signal,
      })
      if ((await digest(target, signal)) !== id) throw mismatch()
      entry.revision = await revision(target)
    }
    if ((await revision(path)) !== before) throw mismatch()
    entries.set(id, entry)
  }

  command(command: BrandCommand, signal = new AbortController().signal): Promise<BrandItem[] | null> {
    const next = this.tail.then(() => this.execute(command, signal))
    this.tail = next.then(
      () => {},
      () => {},
    )
    return next
  }

  private async execute(command: BrandCommand, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!isBrandCommand(command)) throw Error('无效的品牌素材库操作')
    const created: string[] = []
    try {
      // Other windows can write while a native picker is open or media is
      // being copied. Hold the interprocess lock only for final publication.
      const version = command.action === 'list' ? undefined : await fileVersion(this.index)
      const entries = await this.read()
      if (command.action === 'add') {
        let sources: (string | Asset)[]
        if (command.assetId) {
          const asset = this.registry.assets.get(command.assetId)
          if (!asset) throw Error('请先导入素材')
          sources = [asset]
        } else sources = await this.pick('add', command.role === 'sticker')
        if (!sources.length) return null
        await mkdir(this.root, { recursive: true })
        for (const source of sources) {
          signal.throwIfAborted()
          await this.store(entries, source, command, created, signal)
        }
      } else if (command.action !== 'list') {
        const entry = entries.get(command.id)
        if (!entry) throw Error('找不到此品牌素材')
        if (command.action === 'remove') entries.delete(command.id)
        else if (command.action === 'edit') {
          entry.item.tags = brandTags(command.tags)
          if (command.role) entry.item.role = command.role
          else delete entry.item.role
          if (!isBrandItem({ ...entry.item, offline: false })) throw Error('此素材不支持所选用途')
        } else {
          const [path] = await this.pick('relink', entry.item.role === 'sticker')
          if (!path) return null
          await this.store(entries, path, { action: 'add', mode: entry.item.mode }, created, signal, entry)
        }
      }
      const items: BrandItem[] = []
      for (const entry of entries.values()) {
        signal.throwIfAborted()
        items.push({ ...entry.item, offline: !(await this.verifiedRevision(entry, signal)) })
      }
      if (command.action !== 'list') {
        const data = JSON.stringify([...entries.values()])
        if (Buffer.byteLength(data) > maxIndexBytes) throw Error('品牌素材库索引过大，请先移出不再使用的素材')
        signal.throwIfAborted()
        await this.publish(data, version, signal)
      }
      for (const id of this.verified.keys()) if (!entries.has(id)) this.verified.delete(id)
      return items
    } catch (error) {
      await Promise.allSettled(created.map((dir) => rm(dir, { recursive: true, force: true })))
      if (error instanceof ProjectConflict) throw Error('品牌素材库正在更新或已改变，请刷新品牌库后重试')
      throw error
    }
  }

  // Only the requested file gets a registry ID, playable URL and preview jobs.
  async load(id: string, currentCount: number, signal: AbortSignal, candidates: string[] = []) {
    await this.tail
    signal.throwIfAborted()
    const entry = (await this.read()).get(id)
    if (!entry) throw Error('找不到此品牌素材')
    const before = await this.verifiedRevision(entry, signal)
    if (!before) throw Error('品牌素材已离线，请重新关联原件')
    const path = this.path(entry)
    // A sampled project fingerprint is a candidate, never proof that this
    // project already contains the selected recording.
    for (const key of new Set(candidates)) {
      signal.throwIfAborted()
      const asset = this.registry.assets.get(key)
      if (
        !asset ||
        asset.fingerprint !== entry.item.fingerprint ||
        !sameMedia(asset, entry.item) ||
        (entry.recording && !asset.recording)
      )
        continue
      try {
        const stamp = await revision(asset.path)
        const matches = path === asset.path ? stamp === before : (await digest(asset.path, signal)) === id
        if (matches && (await revision(asset.path)) === stamp && this.registry.assets.get(key) === asset)
          return asset
      } catch {
        // A moved candidate does not invalidate a separate, working library copy.
        signal.throwIfAborted()
      }
    }
    checkAssetCount(currentCount + 1)
    const assets = await this.registry.ingest([path], signal)
    try {
      const [asset] = assets
      if (
        asset.fingerprint !== entry.item.fingerprint ||
        !sameMedia(asset, entry.item) ||
        (await revision(path)) !== before
      )
        throw mismatch()
      signal.throwIfAborted()
      if (entry.recording) asset.recording = true
      return asset
    } catch (error) {
      this.registry.discard(assets)
      throw error
    }
  }
}
