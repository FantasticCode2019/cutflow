import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import {
  needsReview,
  setIntentional,
  type QualityAction,
  type QualityDetail,
  type QualityIssue,
  type QualityReport,
  type QualityRow,
} from '../core/quality'
import { atomicWrite } from './projectStore'
import { qualityVersion, scanQuality } from './qualityScan'

type Entry = {
  row: QualityRow
  original: Promise<string | undefined>
  report?: QualityReport
  controller?: AbortController
}
const active = (e: Entry) => e.row.status === 'waiting' || e.row.status === 'running'
const markKey = (issue: QualityIssue) => [issue.kind, issue.start, issue.end].join('/')
const changed = '文件已移动或内容已变更，请重新选择成片'
// The main process is the only source of paths. Reloading the editor cannot
// turn a report ID into a request to play an arbitrary file.
export class QualityDesk {
  private entries = new Map<string, Entry>()
  private worker?: Promise<void>
  private closed = false
  private writing = Promise.resolve()

  constructor(
    private directory: string,
    private scan = scanQuality,
  ) {}

  add(paths: string[]) {
    if (this.closed) return
    const ids: string[] = []
    for (const path of new Set(paths)) {
      if (!isAbsolute(path) || extname(path).toLowerCase() !== '.mp4' || path.includes('\0')) continue
      // Re-exporting to the same destination supersedes its old review.
      for (const entry of this.entries.values())
        if (entry.row.path === path) {
          entry.controller?.abort()
          this.entries.delete(entry.row.id)
        }
      const id = randomUUID()
      this.entries.set(id, {
        row: { id, name: basename(path), path, status: 'waiting', progress: 0, review: false, pending: 0 },
        original: qualityVersion(path),
      })
      ids.push(id)
    }
    this.worker ??= Promise.resolve().then(() => this.drain())
    return ids
  }

  list() {
    return Array.from(this.entries.values(), (e) => ({ ...e.row })).reverse()
  }

  private get(id: string) {
    const entry = this.entries.get(id)
    if (!entry) throw Error('找不到这项质检记录')
    return entry
  }
  private async verify(entry: Entry) {
    const stamp = await entry.original
    if (!stamp || stamp !== (await qualityVersion(entry.row.path))) {
      if (entry.report) {
        entry.row.status = 'failed'
        entry.row.review = true
        entry.row.error = changed
        entry.row.pending = 0
      }
      throw Error(changed)
    }
    return stamp
  }
  async preview(id: string) {
    const entry = this.entries.get(id)
    if (!entry?.report) return
    try {
      await this.verify(entry)
      if (this.entries.get(id) === entry) return entry.row.path
    } catch {
      return
    }
  }

  async detail(id: string): Promise<QualityDetail> {
    const entry = this.get(id)
    if (!entry.report) throw Error('请等待质检完成')
    await this.verify(entry)
    return { report: entry.report, url: 'cutmedia://local/qc-' + id }
  }

  private update(entry: Entry, report: QualityReport) {
    entry.report = report
    entry.row.pending = report.issues.filter((i) => !i.intentional).length
    entry.row.review = needsReview(report)
  }

  // Persist only confirmed intervals, never a media path or a reusable access token.
  mark(id: string, index: number, intentional: boolean) {
    const write = this.writing.then(async () => {
      const entry = this.get(id)
      const key = await this.verify(entry)
      if (!entry.report) throw Error('请等待质检完成')
      const report = setIntentional(entry.report, index, intentional)
      await mkdir(this.directory, { recursive: true })
      await atomicWrite(
        join(this.directory, key + '.json'),
        JSON.stringify(report.issues.filter((i) => i.intentional).map(markKey)),
      )
      this.update(entry, report)
      return report
    })
    this.writing = write.then(
      () => {},
      () => {},
    )
    return write
  }

  action(action: QualityAction, id?: string) {
    if (action === 'clear') {
      for (const [key, e] of this.entries) if (!active(e)) this.entries.delete(key)
      return
    }
    const entry = this.get(id ?? '')
    if (action === 'cancel' && active(entry)) {
      if (entry.controller) entry.controller.abort()
      else entry.row.status = 'cancelled'
    } else if (action === 'retry' && ['failed', 'cancelled'].includes(entry.row.status)) {
      this.add([entry.row.path])
    } else if (action === 'remove' && !active(entry)) this.entries.delete(entry.row.id)
    else throw Error('质检状态已变化，请刷新后重试')
  }

  private async restore(key: string, report: QualityReport) {
    const file = join(this.directory, key + '.json')
    const info = await lstat(file).catch(() => undefined)
    if (!info?.isFile() || info.size > 512 * 1024) return report
    const saved: unknown = await readFile(file, 'utf8')
      .then((s) => JSON.parse(s))
      .catch(() => undefined)
    if (!Array.isArray(saved)) return report
    const marks = new Set(saved)
    return {
      ...report,
      issues: report.issues.map((i) =>
        (i.kind === 'black' || i.kind === 'silence') && marks.has(markKey(i))
          ? { ...i, intentional: true }
          : i,
      ),
    }
  }

  private async drain() {
    while (!this.closed) {
      const entry = Array.from(this.entries.values()).find((e) => e.row.status === 'waiting')
      if (!entry) break
      const { row } = entry
      const controller = new AbortController()
      entry.controller = controller
      row.status = 'running'
      try {
        await this.verify(entry)
        controller.signal.throwIfAborted()
        const report = await this.scan(row.path, controller.signal, (p) => {
          if (Number.isFinite(p)) row.progress = Math.max(row.progress, Math.min(0.99, p))
        })
        const key = await this.verify(entry)
        const restored = await this.restore(key, report)
        controller.signal.throwIfAborted()
        this.update(entry, restored)
        row.progress = 1
        row.status = 'done'
      } catch (error) {
        if (controller.signal.aborted) row.status = 'cancelled'
        else {
          row.status = 'failed'
          row.review = true
          row.error = (error instanceof Error ? error.message : '质检失败').slice(0, 512)
        }
      } finally {
        delete entry.controller
      }
    }
    this.worker = undefined
  }

  async shutdown() {
    this.closed = true
    for (const entry of this.entries.values()) entry.controller?.abort()
    await Promise.all([this.worker, this.writing])
  }
}
