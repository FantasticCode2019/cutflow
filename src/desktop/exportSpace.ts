import { stat, statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import { validateEncoding, type Encoding } from '../core/encoding'
import type { Project } from '../core/types'
import { batchAssets } from '../core/mediaRoles'
import { compile } from '../core/timeline'
const MiB = 1024 ** 2

// A delivery is rendered in a staging directory on the target volume.
// Allow for mux overhead and one extra copy of the largest batch member
// when the destination does not support hard links.
export function estimateSpace(durations: number[], quality: number, encoding?: Encoding, batch = false) {
  const e = validateEncoding(encoding)
  const base = quality === 2160 ? 42 : quality === 1080 ? 12 : 6
  const rate =
    e.bitrate ?? base * { high: 1.5, standard: 1, compact: 0.7 }[e.quality] * Math.max(1, e.fps / 30)
  const factor = (((rate + 0.256) * 1e6) / 8) * 1.12
  const output = durations.reduce((sum, d) => sum + d, 0) * factor
  const temporary = 32 * MiB + (batch ? Math.max(0, ...durations) * factor : 0)
  return {
    output: Math.ceil(output),
    temporary: Math.ceil(temporary),
    required: Math.ceil(output + temporary),
  }
}
export function spaceLabel(bytes: number) {
  return bytes >= 1024 * MiB ? (bytes / MiB / 1024).toFixed(2) + ' GiB' : Math.ceil(bytes / MiB) + ' MiB'
}
export async function exportWarning(
  path: string,
  batch: boolean,
  p: Project,
  quality: number,
  encoding?: Encoding,
  selection?: [number, number],
  inputs?: string[],
  segmentDir?: string,
) {
  const times = batch
    ? batchAssets(p, inputs).map((a) => a.duration)
    : [selection ? selection[1] - selection[0] : compile(p).duration]
  const { output, temporary, required } = estimateSpace(times, quality, encoding, batch)
  const dir = batch ? path : dirname(path)
  const disk = await statfs(dir).catch(() => null)
  if (!disk || !disk.blocks) return '无法读取目标卷的可用空间。预计至少需要 ' + spaceLabel(required) + '。'
  const available = disk.bavail * disk.bsize
  // Segments stay in the application profile, which can be on another
  // volume. Estimate a cold run, since verified segments cost no new space.
  if (segmentDir) {
    let parent = segmentDir
    while (
      dirname(parent) !== parent &&
      !(await stat(parent).then(
        () => true,
        () => false,
      ))
    )
      parent = dirname(parent)
    const segmentDisk = await statfs(parent).catch(() => undefined)
    if (!segmentDisk?.blocks)
      return '无法读取分段缓存磁盘的可用空间。首次渲染预计需要额外 ' + spaceLabel(output) + '。'
    const same = (await stat(parent)).dev === (await stat(dir)).dev
    const free = segmentDisk.bavail * segmentDisk.bsize
    if (free < output + (same ? required : 0))
      return (
        '分段缓存盘可用 ' +
        spaceLabel(free) +
        '。首次缓存预计占用 ' +
        spaceLabel(output) +
        (same ? '，同盘成片及临时文件还需 ' + spaceLabel(required) : '') +
        '。可复用的分段会减少占用。'
      )
  }
  if (available >= required) return
  return (
    dir +
    '\n可用 ' +
    spaceLabel(available) +
    '，预计成品 ' +
    spaceLabel(output) +
    '，临时空间 ' +
    spaceLabel(temporary) +
    '。实际大小取决于画面复杂度。'
  )
}
