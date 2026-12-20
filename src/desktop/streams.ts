import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { macPreview } from './macPreview'

const formats: Record<string, string> = {
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
}

// Only opaque, main-process-issued ids are resolvable. A seek never reads the full file.
export async function mediaResponse(
  request: Request,
  map: Map<string, string>,
  review?: (id: string) => Promise<string | undefined>,
) {
  const url = new URL(request.url)
  const id = url.pathname.slice(1)
  const file = id.startsWith('qc-') && review ? await review(id.slice(3)) : map.get(id)
  if (!file || url.hostname !== 'local' || !['GET', 'HEAD'].includes(request.method))
    return new Response(null, { status: 404 })
  const size = await stat(file).then(
    (s) => s.size,
    () => 0,
  )
  if (!size) return new Response(null, { status: 404 })
  const range = request.headers.get('Range')
  let start = 0,
    end = size - 1
  const headers: Record<string, string> = {
    'Accept-Ranges': 'bytes',
    'Content-Type': formats[extname(file).toLowerCase()] ?? 'application/octet-stream',
  }
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
      if (match[1] && match[2]) end = Math.min(Number(match[2]), end)
    }
    if (!match || start > end)
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  }
  headers['Content-Length'] = String(end - start + 1)
  const body =
    request.method === 'HEAD'
      ? null
      : (Readable.toWeb(createReadStream(file, { start, end, signal: request.signal }), {
          // The default adapter counts chunks. Bound queued *bytes* per
          // decoder so jumping across independent videos never reads ahead
          // by thousands of unused chunks.
          strategy: {
            highWaterMark: macPreview?.readAhead ?? 256 * 1024,
            size: (chunk: Uint8Array) => chunk.byteLength,
          },
        }) as ReadableStream)
  return new Response(body, { status: range ? 206 : 200, headers })
}
