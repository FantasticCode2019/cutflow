import { createHash } from 'node:crypto'
import { constants, copyFile, link, lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import { extname } from 'node:path'

export const maxFileBytes = 16 * 1024 * 1024

export class ProjectConflict extends Error {
  constructor(
    public reason: 'changed' | 'busy' | 'unsafe',
    file: string,
  ) {
    const detail = {
      changed: '目标已存在或已被其他程序修改',
      busy: '工程正在被写入或仍有写入锁',
      unsafe: '目标不能是链接或目录',
    }
    super(detail[reason] + ' · ' + file)
  }
}

async function metadata(file: string) {
  const s = await lstat(file, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (!s) return
  if (!s.isFile() || s.nlink !== 1n) throw new ProjectConflict('unsafe', file)
  return { id: [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join('/'), size: s.size }
}

// Include the bytes on project files. A different writer may retain the
// revision, file size and modification time, especially on coarse clocks.
export async function fileVersion(file: string) {
  const before = await metadata(file)
  if (!before || extname(file).toLowerCase() !== '.cutflow' || before.size > maxFileBytes) return before?.id
  const data = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new ProjectConflict('changed', file)
    throw error
  })
  if ((await metadata(file))?.id !== before.id) throw new ProjectConflict('changed', file)
  return before.id + '/' + createHash('sha256').update(data).digest('hex')
}

export async function publishNew(temp: string, file: string) {
  try {
    await link(temp, file)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EEXIST') throw new ProjectConflict('changed', file)
    if (!['ENOTSUP', 'EPERM', 'ENOSYS', 'EXDEV'].includes(code ?? '')) throw e
    await copyFile(temp, file, constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new ProjectConflict('changed', file)
      throw error
    })
    return
  }
  await unlink(temp)
}

// Keep the old CLI name so both older CLI processes and the desktop contend
// for the same lock. Never hold it while showing dialogs or probing media.
async function withProjectLock<T>(file: string, work: () => Promise<T>) {
  const lock = file + '.cli.lock'
  const guard = await open(lock, 'wx', 0o600).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EEXIST') throw new ProjectConflict('busy', lock)
    throw e
  })
  try {
    return await work()
  } finally {
    await guard.close()
    await unlink(lock).catch(() => {})
  }
}

export function publishProject(temp: string, file: string, expected?: string, signal?: AbortSignal) {
  return withProjectLock(file, async () => {
    if (expected !== (await fileVersion(file))) throw new ProjectConflict('changed', file)
    signal?.throwIfAborted()
    if (expected) await rename(temp, file)
    else await publishNew(temp, file)
    const version = await fileVersion(file)
    if (!version) throw new ProjectConflict('changed', file)
    return version
  })
}

// A sibling output failed. Do not remove a project that another editor has
// already changed or is currently replacing.
export function rollbackOutput(file: string, version: string) {
  const removeUnchanged = async () => {
    if (version === (await fileVersion(file))) await unlink(file)
  }
  return extname(file).toLowerCase() === '.cutflow'
    ? withProjectLock(file, removeUnchanged)
    : removeUnchanged()
}
