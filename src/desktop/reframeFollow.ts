import { maxFollowFrames, reframeRequest } from '../core/reframeFollow'
import type { Asset } from '../core/types'
import { even, opaqueStill, seconds } from './media/format'
import { input, run } from './media/runtime'
import { mediaFingerprint } from './projectMedia'

export async function reframeImages(
  asset: Asset,
  times: number[],
  signal: AbortSignal,
  until = asset.duration,
): Promise<string[]> {
  signal.throwIfAborted()
  if (
    asset.kind !== 'video' ||
    asset.offline ||
    ![asset.width, asset.height, asset.duration, until].every((n) => Number.isFinite(n) && n > 0) ||
    until > asset.duration + 1e-8 ||
    !times.length ||
    times.length > maxFollowFrames ||
    times.some((t, i) => !Number.isFinite(t) || t < 0 || t >= until || (i && t <= times[i - 1]))
  )
    throw Error('智能构图片段无效，请重新选择')
  async function checkSource() {
    if (!asset.fingerprint || (await mediaFingerprint(asset.path)) !== asset.fingerprint)
      throw Error('素材已变化，请重新导入后再试')
    signal.throwIfAborted()
  }
  await checkSource()
  const controller = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
  const factor = Math.min(1, 384 / Math.max(asset.width, asset.height))
  const size =
    'scale=' + even(asset.width * factor) + ':' + even(asset.height * factor) + ':flags=area,setsar=1'
  const images: string[] = []
  for (const time of times) {
    controller.throwIfAborted()
    const seek: string[] = []
    const filters: string[] = []
    if (asset.gif) {
      // GIF frames can have arbitrary delays. The held frame is the visible one.
      const index = asset.gifFrameTimes?.findLastIndex((at) => at <= time + 1e-8) ?? -1
      if (index < 0) throw Error('动图时间无效，请重新导入')
      filters.push('select=eq(n\\,' + index + ')')
    } else if (!asset.still) {
      seek.push('-ss', seconds(Math.max(0, time - 0.001)), '-copyts', '-start_at_zero')
      // Seek just before the sample, then compare both boundaries on the
      // same rounded tick grid. A one-frame shot at 24 fps must retain its
      // first frame but never disclose the following frame on sparse footage.
      const hz = 240_000_000
      filters.push(
        'settb=1/' + hz,
        'trim=start_pts=' + Math.round(time * hz) + ':end_pts=' + Math.round(until * hz),
      )
    }
    if (asset.still || asset.gif) filters.push(opaqueStill)
    filters.push(size)
    const bytes = await run(
      'ffmpeg',
      [
        ...seek,
        '-threads',
        '2',
        ...input(asset.path),
        '-map',
        '0:V:0',
        '-an',
        '-map_metadata',
        '-1',
        '-filter_threads',
        '1',
        '-vf',
        filters.join(','),
        '-frames:v',
        '1',
        '-fps_mode',
        'passthrough',
        '-c:v',
        'mjpeg',
        '-pix_fmt',
        'yuvj420p',
        '-color_range',
        'pc',
        '-q:v',
        '5',
        '-threads:v',
        '1',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      { signal: controller, background: true },
    )
    if (!bytes.length) throw Error('片段中缺少可用画面，请调整片段范围或手动构图')
    images.push('data:image/jpeg;base64,' + bytes.toString('base64'))
  }
  await checkSource()
  return images
}

// IPC supplies an opaque asset id, never a path or bytes from the renderer.
// Rebuild the model input from the trusted asset and bounded source interval.
export async function reframePayload(
  assets: ReadonlyMap<string, Asset>,
  input: Record<string, unknown>,
  signal: AbortSignal,
) {
  const { assetId, from, until, subject } = input
  if (
    Object.keys(input).some((key) => !['assetId', 'from', 'until', 'subject'].includes(key)) ||
    typeof assetId !== 'string' ||
    typeof from !== 'number' ||
    typeof until !== 'number' ||
    typeof subject !== 'string'
  )
    throw Error('智能构图参数无效')
  const asset = assets.get(assetId)
  if (!asset) throw Error('请重新导入素材')
  const { times, payload } = reframeRequest(asset, { assetId, in: from, out: until }, undefined, subject)
  const images = await reframeImages(asset, times, signal, until)
  if (asset !== assets.get(assetId)) throw Error('素材已更改，请重新选择片段')
  return { ...payload, images }
}
