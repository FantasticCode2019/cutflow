import { constants } from 'node:fs'
import { copyFile, link, lstat, mkdtemp, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { batchProjects, delivery } from '../core/delivery'
import { checkProject } from '../core/document'
import type { QueueItem } from '../core/exportQueue'
import { frameSize } from '../core/frameSize'
import type { Project } from '../core/types'
import { batchFile } from './delivery'
import type { BatchCheckpoint } from './exportRecovery'
import { render } from './media/render'
import { requireOnline } from './media/renderInputs'
import { checkSources, mediaFingerprint } from './projectMedia'

// A hard link publishes a complete file only if the destination is still free.
// Removable volumes such as exFAT may only support an exclusive copy.
export async function publishNew(source: string, target: string) {
  try {
    await link(source, target)
  } catch (e) {
    if (!['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV'].includes((e as NodeJS.ErrnoException).code!)) throw e
    await copyFile(source, target, constants.COPYFILE_EXCL)
  }
}

async function folderStamp(path: string) {
  const info = await lstat(path, { bigint: true })
  if (!info.isDirectory()) throw Error('批量输出目录已被替换，未写入任何文件')
  return [info.dev, info.ino].join(':')
}

async function exists(file: string) {
  const info = await lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (info && !info.isFile()) throw Error('输出位置不是普通文件，请检查 ' + file)
  return !!info
}

export async function queuedBatch(
  project: Project,
  item: QueueItem,
  state: BatchCheckpoint | undefined,
  save: (s: BatchCheckpoint) => Promise<void>,
  verify: () => void,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  inputs?: string[],
  onMovie?: (path: string) => Promise<void>,
) {
  const docs = batchProjects(project, inputs)
  requireOnline(
    docs.flatMap((doc) => doc.assets),
    '批量导出',
  )
  verify()
  if (!state) {
    const dir = await mkdtemp(join(item.path, 'Cutflow-'))
    state = { folder: basename(dir), stamp: await folderStamp(dir), files: [] }
    await save(state)
  }
  const batch = state
  const dir = join(item.path, batch.folder)
  async function guard() {
    signal.throwIfAborted()
    verify()
    if ((await folderStamp(dir)) !== batch.stamp) throw Error('批量输出目录已变化，未覆盖已有文件')
  }
  await guard()
  const file = (i: number) => batchFile(dir, i, docs[i].name)
  // A kill can land between publishing the MP4 and committing its progress.
  // Only adopt that file if it matches the staged media from this job.
  if (batch.pending) {
    const output = file(batch.files.length)
    if (await exists(output)) {
      if ((await mediaFingerprint(output)) !== batch.pending) throw Error('批量目标已变化，未覆盖 ' + output)
      batch.files.push(batch.pending)
    }
    delete batch.pending
    await save(batch)
  }
  for (let i = 0; i < docs.length; i++) {
    signal.throwIfAborted()
    const path = file(i)
    if (i < batch.files.length) {
      if (!(await exists(path)) || (await mediaFingerprint(path)) !== batch.files[i])
        throw Error('已完成文件缺失或变化，请还原后重试。未覆盖 ' + path)
      await onMovie?.(path)
    } else {
      if (await exists(path)) throw Error('批量目标已被占用，未覆盖 ' + path)
      await checkSources(docs[i], true, signal)
    }
  }
  for (let i = batch.files.length; i < docs.length; i++) {
    await guard()
    const doc = docs[i]
    const stage = await mkdtemp(join(dir, '.cutflow-queue-'))
    const movie = join(stage, 'movie.mp4')
    try {
      await render(
        doc,
        checkProject(doc),
        movie,
        frameSize(doc, item.quality),
        {},
        (v) => progress((i + v) / docs.length),
        signal,
        { ...delivery(doc, item.platform).template, background: true, encoding: item.encoding },
      )
      await checkSources(doc, true, signal)
      batch.pending = await mediaFingerprint(movie)
      await save(batch)
      await guard()
      signal.throwIfAborted()
      await publishNew(movie, file(i))
      batch.files.push(batch.pending)
      delete batch.pending
      await save(batch)
      await onMovie?.(file(i))
    } catch (e) {
      signal.throwIfAborted()
      throw Error(
        `第 ${i + 1} 个素材 ${doc.name} 失败。已完成 ${batch.files.length} 个，保存在 ${dir}。${(e as Error).message}`,
      )
    } finally {
      await rm(stage, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  return dir
}
