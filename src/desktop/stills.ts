import { open } from 'node:fs/promises'
import { extname } from 'node:path'

export const stillDuration = 5
export const stillFps = 30
const maxPixels = 40_000_000
const maxSide = 16_384

export function stillFormat(path: string) {
  switch (extname(path).toLowerCase()) {
    case '.png':
      return 'png'
    case '.jpg':
    case '.jpeg':
      return 'jpeg'
    case '.webp':
      return 'webp'
  }
}

// Use a single-file demuxer even for names containing a printf-style sequence pattern.
export function stillOptions(path: string, rate = String(stillFps)) {
  const format = stillFormat(path)
  return format ? ['-f', format + '_pipe', '-framerate', rate, '-max_pixels', String(maxPixels)] : []
}

export function checkStillSize(w: number, h: number) {
  if (!(w > 0 && h > 0 && w <= maxSide && h <= maxSide && w * h <= maxPixels)) {
    throw Error('图片无效或尺寸过大，请使用长边不超过 16384 像素、总像素不超过 4000 万的图片')
  }
}

// Some FFmpeg builds silently decode only the cover frame of APNG or animated WebP.
// Check animation flags before decoding. Skip PNG metadata rather than loading it into memory.
export async function checkStillHeader(path: string, size: number) {
  if (size > 64 * 1024 * 1024) throw Error('请使用不超过 64 MiB 的静态图片')
  const invalid = new Error('图片损坏或格式与扩展名不符，请选择静态 PNG、JPEG 或 WebP')
  const animated = new Error('暂不支持动画图片，请先转换为视频或静态图片')
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(32)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    if (bytesRead < 16) throw invalid
    switch (stillFormat(path)) {
      case 'jpeg':
        if (header.readUIntBE(0, 3) !== 0xffd8ff) throw invalid
        break
      case 'webp':
        if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WEBP')
          throw invalid
        if (header.toString('ascii', 12, 16) === 'VP8X') {
          if (header[20] & 2) throw animated
          checkStillSize(header.readUIntLE(24, 3) + 1, header.readUIntLE(27, 3) + 1)
        }
        break
      case 'png': {
        if (
          header.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
          header.toString('ascii', 12, 16) !== 'IHDR'
        )
          throw invalid
        checkStillSize(header.readUInt32BE(16), header.readUInt32BE(20))
        let offset = 33 // signature + IHDR
        for (let n = 0; n < 1024 && offset + 12 <= size; n++) {
          if ((await file.read(header, 0, 8, offset)).bytesRead !== 8) throw invalid
          const type = header.toString('ascii', 4, 8)
          if (type === 'acTL') throw animated
          if (type === 'IDAT') return
          offset += 12 + header.readUInt32BE(0)
        }
        throw invalid
      }
    }
  } finally {
    await file.close()
  }
}

// Scale once before duplicating frames. The caller has already mapped in/out and speed
// to the exact number of frames on the output clock.
export function holdStill(transform: string, frames: number, timeBase = '1/' + stillFps) {
  if (!Number.isSafeInteger(frames) || frames <= 0) throw Error('图片显示时长无效')
  return `trim=end_frame=1,${transform},tpad=stop_mode=clone:stop=${frames - 1},settb=${timeBase},setpts=N`
}
