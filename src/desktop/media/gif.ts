import { open } from 'node:fs/promises'
import { maxGifBytes } from '../../core/stickers'
import type { Stream } from './format'

const maxPixels = 4096 * 1024
const maxFrames = 1200
const maxCyclePixels = 128 * 1024 * 1024
export const gifOptions = ['-f', 'gif', '-ignore_loop', '1', '-max_pixels', String(maxPixels)]
export const gifProbeLimit = '%+#' + (maxFrames + 1)

function checkCanvas(width: number, height: number) {
  if (!width || !height || width > 4096 || height > 4096 || width * height > maxPixels)
    throw Error('GIF 尺寸过大或无效，请使用长边不超过 4096、每帧不超过 4194304 像素的动图')
}

// Check the logical canvas before starting a decoder. Individual GIF images
// may be much smaller rectangles but a displayed frame occupies the canvas.
export async function checkGifHeader(path: string, size: number) {
  if (size > maxGifBytes) throw Error('请使用不超过 32 MiB 的 GIF')
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(10)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    if (bytesRead !== header.length || !['GIF87a', 'GIF89a'].includes(header.toString('latin1', 0, 6)))
      throw Error('GIF 损坏或格式与扩展名不符')
    checkCanvas(header.readUInt16LE(6), header.readUInt16LE(8))
  } finally {
    await file.close()
  }
}

export interface GifPacket {
  pts_time: string
  duration_time: string
}

// Each GIF packet is a display frame. Use the same demuxer settings for
// preview and export so variable delays (including the last frame) agree.
export function gifTiming(stream?: Stream, packets?: GifPacket[]) {
  if (stream?.codec_name !== 'gif' || !packets?.length) throw Error('无法读取 GIF 图像')
  const { width = 0, height = 0 } = stream
  checkCanvas(width, height)
  if (packets.length > maxFrames || packets.length * width * height > maxCyclePixels)
    throw Error('GIF 帧数或总像素过多，请缩小尺寸或缩短动图')
  const gifFrameTimes = packets.map((p) => Number(p.pts_time))
  const duration = Number((gifFrameTimes.at(-1)! + Number(packets.at(-1)!.duration_time)).toFixed(6))
  if (
    !Number.isFinite(duration) ||
    (stream.nb_frames && Number(stream.nb_frames) !== packets.length) ||
    gifFrameTimes[0] !== 0 ||
    gifFrameTimes.some((t, i) => !(t < (gifFrameTimes[i + 1] ?? duration)))
  )
    throw Error('GIF 帧时间无效或文件不完整')
  if (duration > 120) throw Error('请使用单轮不超过 120 秒的 GIF')
  return { gif: true, gifFrameTimes, duration }
}
