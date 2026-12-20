import { createHash, randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { access, lstat, mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises'
import { delimiter, extname, join, resolve } from 'node:path'
import { validTiming } from '../core/wordTiming'
import { speakerName } from '../core/transcript'

type Span = { start: number; end: number }
type Result = {
  whisper: Span & { text: string; speaker?: string }
  silence: Span
  scenes: Span & { text: string }
  speech: Span & { text: string; speaker?: string }
}
type Kind = keyof Result
const maxAge = 7 * 24 * 60 * 60 * 1000
const maxFile = 512 * 1024
const maxBytes = 16 * 1024 * 1024
const maxEntries = 512
const owned = /^cutflow-(whisper|silence|scenes|speech)-v1-[a-f0-9]{64}\.json(?:\.[a-f0-9-]{36}\.tmp)?$/
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const regular = (info: Stats) => info.isFile() && info.nlink === 1

// Exclude the session-local asset ID. Only the digest of this identity is persisted.
export async function fileSignature(file: string) {
  const path = resolve(file)
  const info = await stat(path, { bigint: true }).catch(() => undefined)
  return info?.isFile()
    ? [path, ...[info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String)]
    : null
}

export async function executableSignature(name: string) {
  const windows = process.platform === 'win32'
  const direct = name.includes('/') || (windows && name.includes('\\'))
  const search = direct ? [''] : (process.env.PATH ?? '').split(delimiter)
  if (windows && !direct) search.unshift('')
  for (const dir of search) {
    const path = resolve(dir, windows && !extname(name) ? name + '.exe' : name)
    if (
      !(await access(path, constants.X_OK).then(
        () => true,
        () => false,
      ))
    )
      continue
    const identity = await fileSignature(path)
    if (identity) return identity
  }
  return null
}

// Serialize only small cache operations, never audio extraction or recognition.
// An analysis started before a clear must not repopulate the cleared directory.
let generation = 0
let tail = Promise.resolve()
function serial<T>(work: () => Promise<T>) {
  const ticket = tail.then(work)
  tail = ticket.then(
    () => {},
    () => {},
  )
  return ticket
}

async function directory(dir: string, create: boolean) {
  if (!dir) return false
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
  })
  return !!info?.isDirectory() && (!process.getuid || (info.uid === process.getuid() && !(info.mode & 0o022)))
}

async function prune(dir: string, clear = false) {
  const entries: { path: string; size: number; recent: number }[] = []
  const now = Date.now()
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !owned.test(entry.name)) continue
    const path = join(dir, entry.name)
    const info = await lstat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!info || !regular(info)) continue
    const temp = entry.name.endsWith('.tmp')
    const expired = now - info.mtimeMs > (temp ? 3600000 : maxAge)
    if (clear || expired || info.size > maxFile) await unlink(path)
    else if (!temp) entries.push({ path, size: info.size, recent: Math.max(info.atimeMs, info.mtimeMs) })
  }
  let bytes = 0
  entries.sort((a, b) => b.recent - a.recent)
  for (const [i, entry] of entries.entries()) {
    bytes += entry.size
    if (bytes > maxBytes || i >= maxEntries) await unlink(entry.path)
  }
}

export function clearAnalysisCache(dir: string) {
  generation++
  return serial(async () => {
    if (await directory(dir, false)) await prune(dir, true)
  })
}

export function pruneAnalysisCache(dir: string): Promise<void> {
  return serial(async () => {
    if (await directory(dir, false)) await prune(dir)
  }).catch(() => {})
}

function valid(kind: Kind, entries: unknown, start: number, end: number) {
  if (
    !Array.isArray(entries) ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end <= start
  )
    return false
  let last = start
  for (const entry of entries) {
    if (
      !entry ||
      !Number.isFinite(entry.start) ||
      !Number.isFinite(entry.end) ||
      entry.start < last ||
      entry.end - entry.start <= 1e-8 ||
      entry.end > end + 1e-8
    )
      return false
    const fields = Object.keys(entry).length
    if (kind === 'scenes') {
      if (
        fields !== 3 ||
        typeof entry.text !== 'string' ||
        !entry.text.trim() ||
        entry.text.length > 500 ||
        entry.text.includes('\0')
      )
        return false
    } else if (kind === 'whisper' || kind === 'speech') {
      const labelled = Object.hasOwn(entry, 'speaker')
      const timed = kind === 'whisper' && Object.hasOwn(entry, 'words')
      if (fields !== 3 + Number(labelled) + Number(timed)) return false
      if (
        timed &&
        (typeof entry.text !== 'string' || !validTiming(entry.words, entry.text, entry.end - entry.start))
      )
        return false
      if (typeof entry.text !== 'string' || !entry.text.trim() || entry.text.includes('\0')) return false
      if (labelled && (!entry.speaker || speakerName(entry.speaker) !== entry.speaker)) return false
    } else if (fields !== 2) return false
    last = entry.start
  }
  return true
}

async function read(path: string) {
  const info = await lstat(path)
  if (!regular(info) || info.size > maxFile || Date.now() - info.mtimeMs > maxAge) return
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await file.stat()
    if (!regular(actual) || actual.dev !== info.dev || actual.ino !== info.ino || actual.size !== info.size)
      return
    const bytes = Buffer.alloc(info.size)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead === bytes.length) return JSON.parse(bytes.toString('utf8'))
  } finally {
    await file.close()
  }
}

export class AnalysisCache<K extends Kind> {
  private readonly generation = generation
  private initialized = false

  constructor(
    private readonly dir: string,
    private readonly kind: K,
  ) {}

  get current() {
    return this.generation === generation
  }

  private async prepare() {
    if (this.generation !== generation || !(await directory(this.dir, true))) return false
    if (!this.initialized) {
      await prune(this.dir)
      this.initialized = true
    }
    return true
  }

  async requireWritable() {
    await serial(async () => {
      if (!(await this.prepare())) throw Error()
      await access(this.dir, constants.W_OK)
    }).catch(() => {
      throw Error('分析缓存目录不可写，请检查目录权限')
    })
  }

  private filename(identity: unknown, start: number, end: number) {
    return 'cutflow-' + this.kind + '-v1-' + digest([identity, start, end]) + '.json'
  }

  get(identity: unknown, start: number, end: number, mode?: 'read-only'): Promise<Result[K][] | undefined> {
    return serial(async () => {
      // Library searches can span hundreds of assets. Do not create a
      // cache or rescan every unrelated file for each source on lookup.
      if (mode === 'read-only') {
        if (!this.current || !(await directory(this.dir, false))) return
      } else if (!(await this.prepare())) return
      const name = this.filename(identity, start, end)
      const value = await read(join(this.dir, name))
      const now = Date.now()
      if (
        this.generation === generation &&
        Number.isSafeInteger(value?.created) &&
        value.created <= now &&
        now - value.created <= maxAge &&
        valid(this.kind, value.entries, start, end) &&
        value.checksum === digest([name, value.created, value.entries])
      )
        return value.entries as Result[K][]
    }).catch(() => undefined)
  }

  set(identity: unknown, start: number, end: number, entries: Result[K][]): Promise<void> {
    return serial(async () => {
      if (!valid(this.kind, entries, start, end) || !(await this.prepare())) return
      const name = this.filename(identity, start, end)
      const created = Date.now()
      const data = JSON.stringify({ created, entries, checksum: digest([name, created, entries]) })
      if (Buffer.byteLength(data) > maxFile) return
      const path = join(this.dir, name)
      const existing = await lstat(path).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (existing && !regular(existing)) return
      const temp = path + '.' + randomUUID() + '.tmp'
      const file = await open(temp, 'wx', 0o600)
      try {
        try {
          await file.writeFile(data)
        } finally {
          await file.close()
        }
        if (this.generation === generation) await rename(temp, path)
      } finally {
        await unlink(temp).catch(() => {})
      }
      await prune(this.dir)
    }).catch(() => {})
  }
}
