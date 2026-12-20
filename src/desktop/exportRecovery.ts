import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { QueueRequest } from '../core/exportQueue'
import { validSegmentProgress, type SegmentProgress } from '../core/segments'
import { atomicWrite } from './projectStore'

export const maxJobs = 32
export const maxBytes = 128 * 1024 * 1024
const jobName = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.job$/

export type StoredExport = {
  created: number
  revision: string
  canonical: string
  path: string
  request: QueueRequest
}

export type BatchCheckpoint = {
  folder: string
  stamp: string
  files: string[]
  pending?: string
}

const checksum = (text: string) => createHash('sha256').update(text).digest('hex')

// The checksum detects interrupted or corrupted records. Validate the decoded
// settings, paths and media independently before accepting a restored job.
async function readRecord(path: string, limit: number) {
  const info = await lstat(path)
  if (!info.isFile() || info.size > limit) throw Error('导出记录大小或类型异常')
  const raw = await readFile(path, 'utf8')
  const body = raw.slice(65)
  if (raw[64] !== '\n' || raw.slice(0, 64) !== checksum(body)) throw Error('导出记录校验失败')
  return JSON.parse(body)
}
async function writeRecord(path: string, value: unknown, limit: number) {
  const body = JSON.stringify(value)
  if (Buffer.byteLength(body) + 65 > limit) throw Error('导出记录过大，无法保存')
  await atomicWrite(path, checksum(body) + '\n' + body)
}

const snapshotLimit = maxBytes + 1024 * 1024
const progressLimit = 256 * 1024
function ignoreMissing(e: NodeJS.ErrnoException) {
  if (e.code !== 'ENOENT') throw e
}

// The large immutable snapshot is written only on enqueue. Batch updates
// replace a tiny sidecar, never all projects or the encoded captions.
export class ExportRecovery {
  constructor(readonly directory: string) {}
  async ids() {
    try {
      const files = await readdir(this.directory)
      return files.flatMap((f) => jobName.exec(f)?.slice(1) ?? []).slice(0, maxJobs)
    } catch (e) {
      ignoreMissing(e as NodeJS.ErrnoException)
      return []
    }
  }

  async read(id: string): Promise<StoredExport> {
    return readRecord(join(this.directory, id + '.job'), snapshotLimit)
  }

  async save(id: string, entry: StoredExport) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await writeRecord(join(this.directory, id + '.job'), entry, snapshotLimit)
  }

  async progress(id: string, total: number): Promise<BatchCheckpoint | undefined> {
    const data: BatchCheckpoint | undefined = await readRecord(
      join(this.directory, id + '.batch'),
      progressLimit,
    ).catch(ignoreMissing)
    if (data === undefined) return
    const digest = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
    if (
      !data ||
      typeof data.folder !== 'string' ||
      !/^Cutflow-[A-Za-z0-9]{6}$/.test(data.folder) ||
      typeof data.stamp !== 'string' ||
      !/^-?\d+:-?\d+$/.test(data.stamp) ||
      !Array.isArray(data.files) ||
      data.files.length > total ||
      !data.files.every(digest) ||
      (data.pending !== undefined && (!digest(data.pending) || data.files.length >= total))
    )
      throw Error('批量导出进度无效')
    return data
  }

  async checkpoint(id: string, state: BatchCheckpoint) {
    await writeRecord(join(this.directory, id + '.batch'), state, progressLimit)
  }

  async segments(id: string) {
    const value = await readRecord(join(this.directory, id + '.segments'), 4096).catch(() => undefined)
    // Optional UI hint. Reuse is decided only after checking the media bytes.
    return validSegmentProgress(value) ? value : undefined
  }

  async saveSegments(id: string, state: SegmentProgress) {
    await writeRecord(join(this.directory, id + '.segments'), state, 4096)
  }

  async discard(id: string) {
    await unlink(join(this.directory, id + '.job')).catch(ignoreMissing)
    await unlink(join(this.directory, id + '.batch')).catch(ignoreMissing)
    await unlink(join(this.directory, id + '.segments')).catch(ignoreMissing)
  }
}
