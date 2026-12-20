import { open, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { Asset } from '../core/types'
import { stickerEntry, stickerFile } from '../core/stickerCatalog'
import { maxGifBytes } from '../core/stickers'
import { mediaFingerprint } from './projectMedia'

// Keep a content-addressed copy in the profile so moving/upgrading the app
// does not invalidate a saved project, and never overwrite a user's file.
export async function builtinStickerPath(key: string, root: string, profile: string) {
  const entry = stickerEntry(key)
  const bytes = await readFile(join(root, stickerFile(entry)))
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 20)
  const directory = join(profile, 'cutflow-stickers', hash)
  await mkdir(directory, { recursive: true })
  const path = join(directory, entry.name + (entry.gif ? '.gif' : '.png'))
  try {
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    if (!(await readFile(path)).equals(bytes)) throw Error('本机内置贴纸已被修改，请核对文件 · ' + path)
  }
  return path
}

// Only the registered GIF backing an active asset can be read across IPC.
export async function readGif(asset: Asset | undefined) {
  if (!asset?.gif || !asset.fingerprint) throw Error('请先导入 GIF 贴纸')
  const file = await open(asset.path, 'r')
  try {
    const { size } = await file.stat()
    if (size < 1 || size > maxGifBytes || (await mediaFingerprint(asset.path)) !== asset.fingerprint)
      throw Error('GIF 文件已变化，请重新导入')
    const bytes = new Uint8Array(size)
    let offset = 0
    while (offset < size) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset)
      if (!bytesRead) throw Error('读取 GIF 时文件发生变化')
      offset += bytesRead
    }
    if (String.fromCharCode(...bytes.slice(0, 3)) !== 'GIF') throw Error('GIF 文件格式无效')
    return bytes
  } finally {
    await file.close()
  }
}
