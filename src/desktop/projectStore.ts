import type { SavedStep } from '../core/history'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { mkdir, readFile, rename, unlink, writeFile, readdir, stat } from 'node:fs/promises'
import { basename, dirname, join, extname, isAbsolute } from 'node:path'
import { editVersion, serialize } from '../core/document'
import type { Project } from '../core/types'
import type { ProjectOrigin, RecentFile } from '../core/bridge'
import { fileVersion, maxFileBytes, publishProject } from './projectWrites'

export { maxFileBytes }

function summary(p: Project) {
  const name = p.name.replace(/[\r\n]/g, ' ').slice(0, 60)
  const cues = p.transcript?.length ?? 0
  return (
    name +
    ' · 版本 ' +
    p.revision +
    ' · ' +
    (p.fps ?? 30) +
    ' fps · ' +
    p.ratio +
    ' · ' +
    p.assets.length +
    ' 份素材 · ' +
    p.operations.length +
    ' 条指令 · ' +
    cues +
    ' 句台词' +
    ' · 锁定 ' +
    (p.trackLocks?.length ?? 0) +
    ' 轨'
  )
}

function comparedOperations(p: Project) {
  // Asset IDs change when the desktop opens a project. Compare references
  // by the source fingerprint instead of counting every layer as modified.
  const assets = new Map(p.assets.map((a) => [a.id, a.fingerprint ?? a.path]))
  return new Map(
    p.operations.map((op) => [
      op.id,
      {
        ...op,
        assetId: op.assetId ? assets.get(op.assetId) : undefined,
      },
    ]),
  )
}

// Read a bounded summary only. Do not access any media referenced by an
// unknown destination until the user explicitly asks to load the file.
export async function compareProjectFile(file: string, local: Project, base?: ProjectOrigin) {
  const detail = [
    base?.file === file ? '上次读取 · 版本 ' + base.revision : '此文件尚未在当前窗口打开。',
    '当前窗口 · ' + summary(local),
  ]
  try {
    const version = await fileVersion(file)
    if (!version) return { detail: [...detail, '磁盘文件已移动或删除。'].join('\n') }
    if ((await stat(file)).size > maxFileBytes) throw Error()
    const disk: Project = JSON.parse(await readFile(file, 'utf8'))
    if (
      !Number.isSafeInteger(disk.revision) ||
      !Array.isArray(disk.operations) ||
      !['16:9', '9:16', '1:1', 'original'].includes(disk.ratio) ||
      !Number.isFinite(disk.fps ?? 30) ||
      !Array.isArray(disk.assets) ||
      version !== (await fileVersion(file))
    )
      throw Error()
    detail.push('磁盘文件 · ' + summary(disk))
    const left = comparedOperations(local)
    const right = comparedOperations(disk)
    const shared = [...left.keys()].filter((id) => right.has(id))
    const changed = shared.filter((id) => !isDeepStrictEqual(left.get(id), right.get(id)))
    detail.push(
      '仅当前窗口有 ' +
        (left.size - shared.length) +
        ' 条指令，磁盘独有 ' +
        (right.size - shared.length) +
        ' 条，另有 ' +
        changed.length +
        ' 条同编号指令内容不同。',
    )
    return { detail: detail.join('\n'), version }
  } catch {
    return { detail: [...detail, '无法安全读取磁盘文件，请检查文件或另存副本。'].join('\n') }
  }
}

export async function saveProjectFile(
  file: string,
  project: Project,
  steps: SavedStep[],
  origin?: ProjectOrigin,
): Promise<ProjectOrigin> {
  // Undo, locks and assistant changes need not increase the in-memory edit
  // number. Never reuse the disk revision when replacing an existing file.
  const base = origin?.file === file ? origin : undefined
  const revision = base ? Math.max(project.revision, base.revision + 1) : project.revision
  if (!Number.isSafeInteger(revision)) throw Error('工程版本号无效，请另存新文件')
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, projectText({ ...project, revision }, steps), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    })
    const version = await publishProject(tmp, file, base?.version)
    return { file, version, revision }
  } finally {
    await unlink(tmp).catch(() => {})
  }
}
export async function atomicWrite(path: string, data: string) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, data, { flag: 'wx', mode: 0o600, flush: true })
    await rename(tmp, path)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

export function projectText(p: Project, steps: SavedStep[] = []) {
  const data = serialize(p)
  if (Buffer.byteLength(data) > maxFileBytes) throw Error('工程文件超过 16 MB，请精简保存的方案再试')
  const rows: SavedStep[] = []
  let room = maxFileBytes - Buffer.byteLength(data) - 32
  for (const entry of steps.slice(-10).reverse()) {
    const row = JSON.stringify(entry)
    room -= Buffer.byteLength(row) + 1
    if (room < 0) break
    rows.unshift(entry)
  }
  if (!rows.length) return data
  const doc = JSON.parse(data)
  doc.version = Math.max(doc.version, ...rows.map(({ edit }) => editVersion(edit)))
  return JSON.stringify({ ...doc, undo: rows })
}

const draftPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const draftLimit = 10
export class ProjectStore {
  private readonly drafts: string
  private readonly recent: string
  private tail: Promise<unknown> = Promise.resolve()
  constructor(dir: string) {
    this.drafts = join(dir, 'drafts')
    this.recent = join(dir, 'recent-projects.json')
  }

  // A late autosave must not recreate the draft after an explicit save.
  private queue<T>(work: () => Promise<T>) {
    const next = this.tail.then(work, work)
    this.tail = next.catch(() => {})
    return next
  }

  private async recentFiles(): Promise<string[]> {
    try {
      const paths: unknown = JSON.parse(await readFile(this.recent, 'utf8'))
      if (Array.isArray(paths))
        return paths
          .filter(
            (f) =>
              typeof f === 'string' &&
              isAbsolute(f) &&
              !/^[\\/]{2}/.test(f) &&
              ['.cutflow', '.json'].includes(extname(f).toLowerCase()),
          )
          .slice(0, 12)
    } catch {}
    return []
  }

  remember(file: string) {
    return this.queue(async () => {
      const paths = await this.recentFiles()
      await mkdir(dirname(this.recent), { recursive: true })
      await atomicWrite(this.recent, JSON.stringify([file, ...paths.filter((f) => f !== file)].slice(0, 12)))
    })
  }

  private draftPath(key: string) {
    if (typeof key !== 'string' || !draftPattern.test(key)) throw Error('自动保存编号无效')
    return join(this.drafts, key + '.cutflow')
  }
  private async listDrafts() {
    await mkdir(this.drafts, { recursive: true })
    const files = (await readdir(this.drafts)).filter(
      (f) => f.endsWith('.cutflow') && draftPattern.test(f.slice(0, -8)),
    )
    const drafts = await Promise.all(
      files.map(async (f) => {
        const path = join(this.drafts, f)
        const info = await stat(path)
        return { key: f.slice(0, -8), path, modified: info.mtimeMs, size: info.size }
      }),
    )
    return drafts.sort((a, b) => b.modified - a.modified)
  }

  backup(key: string, p: Project, steps?: SavedStep[]) {
    return this.queue(async () => {
      const file = this.draftPath(key)
      await mkdir(this.drafts, { recursive: true })
      await atomicWrite(file, projectText(p, steps))
      const old = (await this.listDrafts()).filter((d) => d.path !== file).slice(draftLimit - 1)
      await Promise.all(old.map((d) => unlink(d.path).catch(() => {})))
    })
  }
  forget(key: string) {
    return this.queue(async () => {
      if (draftPattern.test(key)) {
        await unlink(this.draftPath(key)).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
      } else {
        const paths = await this.recentFiles()
        await atomicWrite(this.recent, JSON.stringify(paths.filter((f) => f !== key)))
      }
    })
  }
  async resolve(key: string) {
    await this.tail
    if (draftPattern.test(key)) return { file: this.draftPath(key), draft: true }
    if (!(await this.recentFiles()).includes(key)) throw Error('工程不在最近使用列表中，请重新打开')
    return { file: key, draft: false }
  }
  list() {
    return this.queue(async () => {
      const entries: RecentFile[] = []
      for (const d of (await this.listDrafts()).slice(0, draftLimit)) {
        let name = '无法读取的草稿'
        if (d.size <= maxFileBytes) {
          try {
            const doc = JSON.parse(await readFile(d.path, 'utf8'))
            if (typeof doc?.name === 'string') name = doc.name
          } catch {}
        }
        entries.push({ key: d.key, draft: true, name, modified: d.modified })
      }
      for (const file of await this.recentFiles())
        entries.push({ key: file, name: basename(file), draft: false })
      return entries
    })
  }
}
