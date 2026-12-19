import { resolve } from 'node:path'
import {
  sceneBoundaries,
  sceneRate,
  scenePartSeconds,
  sceneSize,
  type SceneAnalysis,
  type SceneFrame,
} from '../core/scenes'
import type { Asset } from '../core/types'
import { describePoster } from '../core/visual'
import { run } from './media/runtime'

// Decode a user-selected window from the existing preview file. The frame
// limit bounds stdout to 1,200 tiny BGRA frames, including on malformed media.
export async function analyzeScenes(
  asset: Asset,
  path: string,
  signal: AbortSignal,
  part = 0,
): Promise<SceneAnalysis> {
  signal.throwIfAborted()
  const start = part * scenePartSeconds
  if (
    asset.kind !== 'video' ||
    asset.still ||
    !Number.isFinite(asset.duration) ||
    !Number.isSafeInteger(part) ||
    part < 0 ||
    start >= asset.duration
  )
    throw Error('请选择视频和有效的分析范围')
  const end = Math.min(asset.duration, start + scenePartSeconds)
  const limit = Math.ceil((end - start) * sceneRate)
  const { width, height } = sceneSize
  const stride = width * height * 4
  const timeout = AbortSignal.timeout(90000)
  const bytes = await run(
    'ffmpeg',
    [
      '-ss',
      String(start),
      '-threads',
      '2',
      '-protocol_whitelist',
      'file',
      '-i',
      resolve(path),
      '-map',
      '0:V:0',
      '-frames:v',
      String(limit),
      '-filter_threads',
      '1',
      '-vf',
      `fps=${sceneRate}:start_time=0:round=up:eof_action=pass,scale=${width}:${height}:flags=area,setsar=1`,
      '-threads:v',
      '1',
      '-pix_fmt',
      'bgra',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { signal: AbortSignal.any([signal, timeout]), background: true },
  ).catch((e) => {
    if (timeout.aborted) throw Error('场景分析超时，请稍后重试')
    throw e
  })
  if (!bytes.length || bytes.length % stride) throw Error('未能读取视频帧，请检查素材')
  const frames: SceneFrame[] = []
  for (let i = 0; i < bytes.length; i += stride) {
    if (i % (stride * 80) === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      signal.throwIfAborted()
    }
    const pixels = new Uint8Array(bytes.subarray(i, i + stride))
    const visual = describePoster(pixels, sceneSize)!
    frames.push({ time: start + i / stride / sceneRate, visual, pixels })
  }
  return { assetId: asset.id, start, end, scenes: sceneBoundaries(frames, end) }
}
