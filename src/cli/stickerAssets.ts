import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { stickerEntry, stickerFile } from '../core/stickerCatalog'
import { ingest } from './projects'

// Resolve from the installed CLI (or this source tree under tsx), never from
// the caller's working directory or from paths embedded in a proposal.
export function bundledStickers(signal: AbortSignal) {
  const root = resolve(import.meta.dirname, typeof __dirname === 'string' ? '..' : '../..')
  const stock = join(root, 'stickers')
  const directory = existsSync(stock) ? stock : join(root, 'resources', 'stickers')
  return async (key: string) => {
    const entry = stickerEntry(key)
    const [asset] = await ingest([join(directory, stickerFile(entry))], signal)
    return asset
  }
}
