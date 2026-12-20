import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import type { Asset } from '../../core/types'
import { checkStillHeader, checkStillSize, holdStill, stillDuration, stillFormat, stillFps } from '../stills'
import { macPreview } from '../macPreview'
import { checkGifHeader, gifProbeLimit, gifTiming, type GifPacket } from './gif'
import { cachedPoster } from '../proxyCache'
import { appleSilicon, input, run } from './runtime'
import { even, opaqueStill, ratio, seconds, type Stream } from './format'

const compatible = new WeakMap<Asset, boolean>()

export async function probe(path: string, signal?: AbortSignal): Promise<Asset> {
  signal?.throwIfAborted()
  path = resolve(path)
  const info = await stat(path)
  if (!info.isFile()) throw new Error('请选择本地视频、音频或图片文件')
  const ext = extname(path).toLowerCase()
  const gif = ext === '.gif'
  if (gif) await checkGifHeader(path, info.size)
  const still = !!stillFormat(path)
  if (still) await checkStillHeader(path, info.size)
  const result = await run(
    'ffprobe',
    [
      ...(still ? ['-count_frames', '-read_intervals', '%+#2'] : []),
      ...(gif ? ['-read_intervals', gifProbeLimit] : []),
      '-show_entries',
      'format=duration:stream=codec_type,codec_name,pix_fmt,duration,width,height,sample_aspect_ratio,avg_frame_rate,r_frame_rate,nb_frames,nb_read_frames:stream_disposition=attached_pic:stream_side_data=rotation:stream_tags=rotate' +
        (still ? ':frame_side_data=rotation' : gif ? ':packet=pts_time,duration_time' : ''),
      '-of',
      'json',
      ...input(path),
    ],
    { signal },
  )
  const {
    streams,
    format,
    frames,
    packets,
  }: { streams: Stream[]; format: { duration?: string }; frames?: Stream[]; packets?: GifPacket[] } =
    JSON.parse(result.toString())
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find((s) => s.codec_type === 'audio')
  if (still) {
    checkStillSize(video?.width ?? 0, video?.height ?? 0)
    if (audio || video?.nb_read_frames !== '1') throw Error('图片解码失败，请使用单帧静态图片')
  } else if (!gif && video?.codec_name === 'gif') {
    throw Error('GIF 格式与文件扩展名不符，请使用 .gif 后缀')
  } else if (video && ['apng', 'webp_anim'].includes(video.codec_name)) {
    throw Error('暂不支持动画图片，请先转换为视频或静态图片')
  }
  const animation = gif ? gifTiming(video, packets) : undefined
  const duration =
    animation?.duration ??
    (still ? stillDuration : Number((video || audio)?.duration) || Number(format.duration))
  if ((!video && !audio) || !(Number.isFinite(duration) && duration > 0))
    throw new Error(`无法读取素材时长：${basename(path)}`)
  const rotation = Number(
    video?.side_data_list?.find((s) => s.rotation != null)?.rotation ??
      frames?.[0]?.side_data_list?.find((s) => s.rotation != null)?.rotation ??
      video?.tags?.rotate ??
      0,
  )
  const width = Math.round((video?.width ?? 0) * (still ? 1 : ratio(video?.sample_aspect_ratio) || 1))
  const height = video?.height ?? 0
  const rotated = Math.abs(rotation) % 180 === 90
  const asset: Asset = {
    id: randomUUID(),
    path,
    url: '',
    name: basename(path),
    duration,
    ...animation,
    ...(still ? { still: true } : {}),
    kind: video ? 'video' : 'audio',
    width: rotated ? height : width,
    height: rotated ? width : height,
    hasAudio: !!audio,
    fps: still
      ? stillFps
      : animation
        ? animation.gifFrameTimes.length / duration
        : ratio(video?.avg_frame_rate) || ratio(video?.r_frame_rate),
  }
  const mp4 =
    ['.mp4', '.m4v', '.m4a'].includes(ext) &&
    (!video || video.codec_name === 'h264') &&
    (!audio || ['aac', 'mp3'].includes(audio.codec_name))
  const webm =
    ext === '.webm' &&
    (!video || ['vp8', 'vp9'].includes(video.codec_name)) &&
    (!audio || ['opus', 'vorbis'].includes(audio.codec_name))
  const sound =
    !video &&
    ['.mp3', '.flac', '.ogg', '.wav'].includes(ext) &&
    ['mp3', 'flac', 'opus', 'vorbis', 'pcm_s16le', 'pcm_u8'].includes(audio!.codec_name)
  compatible.set(
    asset,
    (mp4 || webm || sound) &&
      (!video || (video.pix_fmt === 'yuv420p' && width * height <= 1920 * 1080 && asset.fps <= 60.1)),
  )
  return asset
}

async function makeProxy(asset: Asset, path: string, signal?: AbortSignal, smooth = false) {
  if (existsSync(path)) return
  const budget = smooth ? 2 : asset.kind === 'video' && !asset.still ? macPreview?.threads : undefined
  const large = asset.width * asset.height > 1920 * 1080
  const decode = budget && large ? budget : Math.min(budget ?? 2, 2)
  const args = ['-threads', String(decode), ...input(asset.path)]
  if (budget) args.push('-filter_threads', String(budget))
  if (asset.kind === 'video') {
    const scale = Math.min(
      1,
      (smooth ? 640 : 1280) / Math.max(asset.width, asset.height),
      (smooth ? 360 : 720) / Math.min(asset.width, asset.height),
    )
    const filter = `scale=${even(asset.width * scale)}:${even(asset.height * scale)},setsar=1`
    args.push(
      '-map',
      '0:V:0',
      '-vf',
      asset.still
        ? holdStill(filter + ',' + opaqueStill, stillDuration * stillFps)
        : asset.gif && !smooth
          ? `tpad=stop_mode=clone:stop=-1,fps=30:start_time=0:round=up,trim=end_frame=${Math.ceil(asset.duration * 30)},${filter},${opaqueStill}`
          : (asset.fps > 30 ? 'fps=30,' : '') + filter,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-crf',
      smooth ? '28' : '25',
      ...(smooth ? ['-maxrate:v', '850k', '-bufsize:v', '1700k'] : []),
      '-g',
      '15',
      '-threads:v',
      String(Math.min(budget ?? 3, 3)),
    )
  }
  if (asset.hasAudio) args.push('-map', '0:a:0', '-c:a', 'aac', '-ac', '2', '-b:a', '128k')
  const temp = `${path}.${randomUUID()}${extname(path)}`
  try {
    await run('ffmpeg', [...args, '-movflags', '+faststart', temp], { signal, background: smooth })
    signal?.throwIfAborted()
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

// Only the preview URL changes. The asset's original path stays in the
// registry so exports and analysis never consume this lower resolution file.
export async function smoothProxy(asset: Asset, source: string, dir: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const key = await cacheKey(asset.path)
  const file = join(dir, key + '.smooth.mp4')
  const cached = await lstat(file).catch(() => undefined)
  if (cached && (!cached.isFile() || cached.nlink !== 1 || !cached.size)) throw Error('无效的流畅预览缓存')
  if (!cached) {
    // Leave room for other activity. Bound the video bitrate and process one
    // asset at a time even when all five tracks request proxies together.
    const disk = await statfs(dir)
    if (disk.bavail * disk.bsize < asset.duration * 150000 + 128 * 1024 ** 2)
      throw Error('缓存空间不足，继续使用清晰预览')
    await makeProxy({ ...asset, path: source }, file, signal, true)
    if ((await cacheKey(asset.path)) !== key) throw Error('生成代理时原片发生变化')
  }
  signal.throwIfAborted()
  return file
}

// Bounded memory even for hours of PCM. Use max absolute amplitude per bucket
// so that short bursts are visible at the project overview zoom level.
async function waveform(path: string, duration: number, signal?: AbortSignal) {
  const peaks = new Array<number>(1024).fill(0)
  const samplesPerBin = (8000 * duration) / peaks.length
  let count = 0
  await run('ffmpeg', [...input(path), '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'u8', 'pipe:1'], {
    signal,
    // On Apple Silicon, let interactive seeks run ahead of this optional scan.
    background: appleSilicon,
    data(chunk) {
      for (let i = 0; i < chunk.length; i++) {
        const bin = Math.min(peaks.length - 1, Math.floor(count++ / samplesPerBin))
        peaks[bin] = Math.max(peaks[bin], Math.abs(chunk[i] - 128))
      }
    },
  })
  const max = Math.max(1, ...peaks)
  return peaks.map((v) => Math.round((v / max) * 1000) / 1000)
}

// Read complete audio tracks serially. Publication of each playable URL and
// the independent thumbnail queue are not blocked by these scans.
let audioQueue = Promise.resolve()
function queueWaveform(path: string, duration: number, signal?: AbortSignal) {
  const task = audioQueue.then(() => waveform(path, duration, signal))
  audioQueue = task.then(
    () => {},
    () => {},
  )
  return task
}

// Publish completed auxiliary files atomically, including when the user
// cancels an import while writing the waveform.
async function writeCache(path: string, data: Buffer | string, signal?: AbortSignal) {
  const temp = path + '.' + randomUUID()
  try {
    await writeFile(temp, data, { signal })
    signal?.throwIfAborted()
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

type Preview = { path: string; poster?: string; peaks?: number[] }

export async function cacheKey(path: string) {
  const { size, mtimeMs } = await stat(path)
  return createHash('sha256')
    .update(JSON.stringify([stillFormat(path) ? 2 : 1, path, size, mtimeMs]))
    .digest('hex')
}

export async function prepare(
  asset: Asset,
  cacheDir: string,
  signal?: AbortSignal,
  onReady?: (preview: Preview) => void,
): Promise<Preview> {
  signal?.throwIfAborted()
  const key = await cacheKey(asset.path)
  await mkdir(cacheDir, { recursive: true })
  const preview: Preview = { path: asset.path }
  const direct = compatible.get(asset) ?? compatible.get(await probe(asset.path, signal))
  if (!direct) {
    preview.path = join(cacheDir, key + (asset.kind === 'video' ? '.mp4' : '.m4a'))
    await makeProxy(asset, preview.path, signal)
  }
  if (asset.kind === 'video') {
    preview.poster = await cachedPoster(
      cacheDir,
      key,
      () =>
        run(
          'ffmpeg',
          [
            '-ss',
            seconds(Math.min(1, asset.duration * 0.1)),
            '-threads',
            '2',
            ...input(preview.path),
            '-map',
            '0:V:0',
            '-frames:v',
            '1',
            '-vf',
            'scale=320:200:force_original_aspect_ratio=decrease',
            '-f',
            'image2pipe',
            '-c:v',
            'mjpeg',
            'pipe:1',
          ],
          { signal },
        ).catch(() => undefined),
      signal,
    )
  }
  signal?.throwIfAborted()
  onReady?.({ ...preview })
  if (asset.hasAudio) {
    // Missing or damaged auxiliary data must not prevent playback.
    const cache = join(cacheDir, key + '.peaks')
    try {
      const values = JSON.parse(await readFile(cache, 'utf8'))
      if (values.length === 1024 && values.every(Number.isFinite)) preview.peaks = values
    } catch {
      /* cache miss */
    }
    if (!preview.peaks) {
      preview.peaks = await queueWaveform(preview.path, asset.duration, signal).catch(() => undefined)
      if (preview.peaks) await writeCache(cache, JSON.stringify(preview.peaks), signal).catch(() => {})
    }
  }
  signal?.throwIfAborted()
  return preview
}

export async function filmstrip(
  path: string,
  duration: number,
  cacheDir: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  signal.throwIfAborted()
  if (!Number.isFinite(duration) || duration <= 0) return
  try {
    const cache = join(cacheDir, (await cacheKey(path)) + '.8x128x72.jpg')
    const cached = await readFile(cache).catch(() => undefined)
    signal.throwIfAborted()
    if (cached?.length) return 'data:image/jpeg;base64,' + cached.toString('base64')

    // Input-side seeks decode only from the nearest keyframe, regardless of
    // recording length. Keep one decoder alive at a time even for 4K sources.
    const frames: Buffer[] = []
    for (let i = 0; i < 8; i++) {
      const frame = await run(
        'ffmpeg',
        [
          '-ss',
          seconds((duration * i) / 8),
          '-threads',
          '1',
          ...input(path),
          '-map',
          '0:V:0',
          '-frames:v',
          '1',
          '-filter_threads',
          '1',
          '-threads:v',
          '1',
          '-vf',
          'scale=128:72:force_original_aspect_ratio=increase,crop=128:72,setsar=1',
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { signal, background: appleSilicon },
      )
      // On very short clips the last seek can land after the last frame's PTS.
      if (!frame.length && !frames.length) return
      frames.push(frame.length ? frame : frames[i - 1])
    }
    const jpeg = await run(
      'ffmpeg',
      [
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-video_size',
        '128x72',
        '-i',
        'pipe:0',
        '-vf',
        'tile=8x1',
        '-frames:v',
        '1',
        '-filter_threads',
        '1',
        '-threads:v',
        '1',
        '-c:v',
        'mjpeg',
        '-q:v',
        '4',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      { signal, background: appleSilicon, stdin: Buffer.concat(frames) },
    )
    if (!jpeg.length) return
    await mkdir(cacheDir, { recursive: true })
    await writeCache(cache, jpeg, signal)
    return 'data:image/jpeg;base64,' + jpeg.toString('base64')
  } catch {
    signal.throwIfAborted()
    return undefined
  }
}
