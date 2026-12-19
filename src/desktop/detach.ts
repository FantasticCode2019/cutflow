import { randomUUID } from 'node:crypto'
import { mkdtemp, open, rename, rm, unlink } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import type { Asset } from '../core/types'
import { run } from './media/runtime'

export async function extractAudio(asset: Asset, dir: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  if (
    asset.kind !== 'video' ||
    asset.still ||
    !asset.hasAudio ||
    !Number.isFinite(asset.duration) ||
    asset.duration <= 0
  )
    throw Error('请选择含原声的视频素材')
  const root = resolve(dir)
  const stem = basename(asset.path, extname(asset.path))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 48)
  const path = join(root, `${stem}-原声-${randomUUID().slice(0, 8)}.flac`)
  const temp = await mkdtemp(join(root, '.cutflow-audio-'))
  const staged = join(temp, 'audio.flac')
  try {
    // Use the same zero point as the primary clip. Fill a delayed start
    // or short tail with silence so a file-local in-point stays in sync.
    await run(
      'ffmpeg',
      [
        '-protocol_whitelist',
        'file',
        '-i',
        resolve(asset.path),
        '-map',
        '0:a:0',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-af',
        `aresample=async=1:first_pts=0,apad,atrim=duration=${asset.duration.toFixed(7)},asetpts=N/SR/TB`,
        '-c:a',
        'flac',
        '-sample_fmt',
        's32',
        '-bits_per_raw_sample',
        '24',
        staged,
      ],
      { signal },
    )
    const info = await run(
      'ffprobe',
      [
        '-protocol_whitelist',
        'file',
        '-show_entries',
        'stream=codec_name,duration',
        '-of',
        'json',
        '-i',
        staged,
      ],
      { signal },
    )
    const stream = JSON.parse(info.toString()).streams?.[0]
    if (stream?.codec_name !== 'flac' || !(Math.abs(Number(stream.duration) - asset.duration) <= 0.001))
      throw Error('提取的原声时长异常，请检查素材')
    signal.throwIfAborted()
    // Reserve our name exclusively before the same-volume rename.
    const reservation = await open(path, 'wx')
    try {
      await reservation.close()
      signal.throwIfAborted()
      await rename(staged, path)
      signal.throwIfAborted()
      return path
    } catch (error) {
      await unlink(path).catch(() => {})
      throw error
    }
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}
