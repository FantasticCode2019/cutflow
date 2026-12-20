import { extname, parse, resolve } from 'node:path'
import { readdir } from 'node:fs/promises'
import { maxFileBytes } from './projectWrites'

// The desktop review and CLI snapshot must agree on file order, indexes and
// token expansion. Only visit regular files immediately inside the folder.
export async function folderVideos(dir: string) {
  return (await readdir(dir, { withFileTypes: true }))
    .filter(
      (f) =>
        f.isFile() &&
        ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mts', '.m2ts'].includes(
          extname(f.name).toLowerCase(),
        ),
    )
    .map((f) => f.name)
    .sort()
}

function substitute(data: unknown, tokens: Record<string, string>): unknown {
  if (typeof data === 'string') return data.replace(/\{(file|name|index)\}/g, (_, key: string) => tokens[key])
  if (Array.isArray(data)) return data.map((v) => substitute(v, tokens))
  if (data && typeof data === 'object')
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, substitute(v, tokens)]))
  return data
}

export function expandJob<T>(template: T, dir: string, name: string, index: number): T {
  return substitute(template, {
    file: resolve(dir, name),
    name: parse(name).name,
    index: String(index + 1).padStart(3, '0'),
  }) as T
}

// Count the JSON array brackets, separators and UTF-8 bytes as we go. Avoid
// allocating hundreds of expanded copies of a large template before checking.
export function expandJobs<T>(template: T, dir: string, files: string[]): T[] {
  let bytes = 2
  return files.map((name, i) => {
    const job = expandJob(template, dir, name, i)
    bytes += Buffer.byteLength(JSON.stringify(job)) + (i ? 1 : 0)
    if (bytes > maxFileBytes)
      throw Error('第 ' + (i + 1) + ' 项 · ' + name + ' · 展开后的工作流超过 16 MB，请减少素材或步骤')
    return job
  })
}
