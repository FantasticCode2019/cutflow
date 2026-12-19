import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { constants, setPriority } from 'node:os'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { Asset, Cue, Project, Timeline } from '../core/types'
import { frameClock, validateEncoding, type FrameClock, type Encoding } from '../core/encoding'
import { recordingsByClip } from '../core/detach'
import { validateLayer } from '../core/layers'
import { layerPlacement, layerTransform } from './layers'
import { joinClips } from './transitions'
import { appleVideoArgs, createAppleProbe, encodeMovie, InvalidMovie, type Encoder } from './macEncoding'
import { videoArgs } from './videoArgs'
import { overlaySource } from './overlaySource'
import { composeEffects } from './effects'
import { graphicTrack } from './graphics'
import {
  checkStillHeader,
  checkStillSize,
  holdStill,
  stillDuration,
  stillFormat,
  stillFps,
  stillOptions,
} from './stills'
type Tool = 'ffmpeg' | 'ffprobe'

import { resolveMediaBinary } from './binaries'
import { cachedPoster } from './proxyCache'
export function binary(name: Tool): string {
  const runtime = process as NodeJS.Process & { resourcesPath?: string; defaultApp?: boolean }
  const root = runtime.resourcesPath && !runtime.defaultApp ? runtime.resourcesPath : process.cwd()
  return resolveMediaBinary(name, root)
}

interface IO {
  cwd?: string
  background?: boolean
  signal?: AbortSignal
  stdin?: Buffer
  data?: (chunk: Buffer) => void
  log?: (line: string) => void
}

function lines(receive: (line: string) => void) {
  let tail = ''
  return (data: Buffer) => {
    const parts = (tail + data.toString('utf8')).split(/\r?\n/)
    tail = parts.pop()!.slice(-4096)
    parts.forEach(receive)
  }
}

// Never use a shell or accept command lines from the renderer. Drain both pipes
// while encoding and wait for close before cleaning up files (including on Windows).
export async function run(tool: Tool, args: string[], io: IO = {}): Promise<Buffer> {
  const { signal, data, log } = io
  signal?.throwIfAborted()
  const common = ['-hide_banner', '-loglevel', log ? 'info' : 'error']
  if (tool === 'ffmpeg') common.push('-nostdin', '-nostats')
  return new Promise((accept, reject) => {
    const child = spawn(binary(tool), [...common, ...args], { windowsHide: true, cwd: io.cwd })
    if (io.background && child.pid) {
      // Give interactive playback priority over the queue on busy machines.
      try {
        setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        // Some managed hosts disallow priority changes. Encoding can continue.
      }
    }
    child.stdin.on('error', () => {
      /* FFmpeg can close its input early on failure or cancellation. */
    })
    child.stdin.end(io.stdin)
    const stop = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', stop, { once: true })
    let err = ''
    const out: Buffer[] = []
    child.stdout.on('data', data ?? ((chunk: Buffer) => out.push(chunk)))
    child.stderr.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-2048)
    })
    if (log) child.stderr.on('data', lines(log))
    child.once('error', (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', stop)
      reject(
        error.code === 'ENOENT'
          ? new Error(`找不到 ${tool}，请安装 FFmpeg 或指定 CUTFLOW_${tool.toUpperCase()}`)
          : error,
      )
    })
    child.once('close', (code) => {
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) reject(signal.reason)
      else if (code !== 0) reject(new Error(`${tool} 处理失败（${code}）\n${err.trim()}`))
      else accept(Buffer.concat(out))
    })
  })
}

const input = (path: string, rate?: string) => [
  ...stillOptions(path, rate),
  '-protocol_whitelist',
  'file',
  '-i',
  resolve(path),
]
const seconds = (value: number) => value.toFixed(7)
const even = (value: number) => Math.max(2, 2 * Math.round(value / 2))
// Opaque tracks and MP4 previews composite photos on black. Discarding alpha
// directly can reveal hidden RGB pixels. PiP instead keeps the original alpha.
const opaqueStill = 'format=gbrap,premultiply=inplace=1,format=yuv420p'

interface Stream {
  codec_type: string
  codec_name: string
  pix_fmt?: string
  width?: number
  height?: number
  sample_aspect_ratio?: string
  avg_frame_rate?: string
  r_frame_rate?: string
  duration?: string
  nb_read_frames?: string
  disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number }[]
  tags?: { rotate?: string }
}

function ratio(value?: string) {
  const [a, b] = (value ?? '').split(/[:/]/).map(Number)
  return a > 0 && b > 0 ? a / b : 0
}

const compatible = new WeakMap<Asset, boolean>()

export async function probe(path: string): Promise<Asset> {
  path = resolve(path)
  const info = await stat(path)
  if (!info.isFile()) throw new Error('请选择本地视频、音频或图片文件')
  const still = !!stillFormat(path)
  if (still) await checkStillHeader(path, info.size)
  const result = await run('ffprobe', [
    ...(still ? ['-count_frames', '-read_intervals', '%+#2'] : []),
    '-show_entries',
    'format=duration:stream=codec_type,codec_name,pix_fmt,duration,width,height,sample_aspect_ratio,avg_frame_rate,r_frame_rate,nb_read_frames:stream_disposition=attached_pic:stream_side_data=rotation:stream_tags=rotate' +
      (still ? ':frame_side_data=rotation' : ''),
    '-of',
    'json',
    ...input(path),
  ])
  const { streams, format, frames }: { streams: Stream[]; format: { duration?: string }; frames?: Stream[] } =
    JSON.parse(result.toString())
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find((s) => s.codec_type === 'audio')
  if (still) {
    checkStillSize(video?.width ?? 0, video?.height ?? 0)
    if (audio || video?.nb_read_frames !== '1') throw Error('图片解码失败，请使用单帧静态图片')
  } else if (video && ['apng', 'webp_anim', 'gif'].includes(video.codec_name)) {
    throw Error('暂不支持动画图片，请先转换为视频或静态图片')
  }
  const duration = still ? stillDuration : Number((video || audio)?.duration) || Number(format.duration)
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
    ...(still ? { still: true } : {}),
    kind: video ? 'video' : 'audio',
    width: rotated ? height : width,
    height: rotated ? width : height,
    hasAudio: !!audio,
    fps: still ? stillFps : ratio(video?.avg_frame_rate) || ratio(video?.r_frame_rate),
  }
  const ext = extname(path).toLowerCase()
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

const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64'
const appleEncoders = createAppleProbe((codec, signal) =>
  run(
    'ffmpeg',
    [
      '-f',
      'lavfi',
      '-i',
      'color=s=640x360:r=30:d=0.1',
      '-frames:v',
      '2',
      '-c:v',
      codec + '_videotoolbox',
      '-allow_sw',
      '0',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      '1000k',
      '-f',
      'null',
      '-',
    ],
    { signal },
  ),
)

async function makeProxy(asset: Asset, path: string, signal?: AbortSignal) {
  if (existsSync(path)) return
  // On Apple Silicon, giving one UHD source four decode threads was faster
  // than copying hardware frames back to CPU memory for the proxy scaler.
  const large = appleSilicon && !asset.still && asset.width * asset.height > 1920 * 1080
  const args = ['-threads', large ? '4' : '2', ...input(asset.path)]
  if (large) args.push('-filter_threads', '4')
  if (asset.kind === 'video') {
    const scale = Math.min(
      1,
      1280 / Math.max(asset.width, asset.height),
      720 / Math.min(asset.width, asset.height),
    )
    const filter = `scale=${even(asset.width * scale)}:${even(asset.height * scale)},setsar=1`
    args.push(
      '-map',
      '0:V:0',
      '-vf',
      asset.still
        ? holdStill(filter + ',' + opaqueStill, stillDuration * stillFps)
        : (asset.fps > 30 ? 'fps=30,' : '') + filter,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-crf',
      '25',
      '-g',
      '15',
      '-threads:v',
      '3',
    )
  }
  if (asset.hasAudio) args.push('-map', '0:a:0', '-c:a', 'aac', '-ac', '2', '-b:a', '128k')
  const temp = `${path}.${randomUUID()}${extname(path)}`
  try {
    await run('ffmpeg', [...args, '-movflags', '+faststart', temp], { signal })
    signal?.throwIfAborted()
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

// Bounded memory even for hours of PCM. Use max absolute amplitude per bucket
// so that short bursts are visible at the project overview zoom level.
async function waveform(path: string, duration: number, signal?: AbortSignal) {
  const peaks = new Array<number>(1024).fill(0)
  const samplesPerBin = (8000 * duration) / peaks.length
  let count = 0
  await run('ffmpeg', [...input(path), '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'u8', 'pipe:1'], {
    signal,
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

type Preview = { path: string; poster?: string; peaks?: number[] }

async function cacheKey(path: string) {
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
  const direct = compatible.get(asset) ?? compatible.get(await probe(asset.path))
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
      if (preview.peaks) await writeFile(cache, JSON.stringify(preview.peaks)).catch(() => {})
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
        { signal },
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
      { signal, stdin: Buffer.concat(frames) },
    )
    if (!jpeg.length) return
    await mkdir(cacheDir, { recursive: true })
    const temp = cache + '.' + randomUUID()
    try {
      await writeFile(temp, jpeg)
      signal.throwIfAborted()
      await rename(temp, cache)
    } finally {
      await rm(temp, { force: true })
    }
    return 'data:image/jpeg;base64,' + jpeg.toString('base64')
  } catch {
    signal.throwIfAborted()
    return undefined
  }
}

export async function detectSilence(
  asset: Asset,
  signal?: AbortSignal,
): Promise<Array<{ start: number; end: number }>> {
  if (!asset.hasAudio) return []
  const cuts: Array<{ start: number; end: number }> = []
  let start: number | undefined
  await run(
    'ffmpeg',
    [...input(asset.path), '-map', '0:a:0', '-af', 'silencedetect=n=-35dB:d=0.55', '-f', 'null', '-'],
    {
      signal,
      log(line) {
        const match = /\[(?:Parsed_)?silencedetect[^\]]*\]\s*silence_(start|end):\s*([\d.eE+-]+)/.exec(line)
        if (!match) return
        const value = Number(match[2])
        // Leave 100 ms of room tone at each edge, protecting syllable onsets.
        if (match[1] === 'start') start = Math.max(0, value) + 0.1
        else if (start != null) {
          const end = Math.min(asset.duration, value) - 0.1
          if (end > start) cuts.push({ start, end })
          start = undefined
        }
      },
    },
  )
  return cuts
}

const HZ = 48_000
const stereo = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'

function fit(asset: Asset, width: number, height: number, zoom = 1, crop = false) {
  // Crop very wide or tall photos before scaling. Otherwise a long screenshot
  // filling a vertical delivery template could allocate an enormous intermediate.
  if (asset.still && crop) {
    const w = Math.min(asset.width, Math.max(1, Math.round((asset.height * width) / height)))
    const h = Math.min(asset.height, Math.max(1, Math.round((asset.width * height) / width)))
    return `crop=${w}:${h}:exact=1,scale=${even(width * zoom)}:${even(height * zoom)},setsar=1,crop=${width}:${height},${opaqueStill}`
  }
  const scale = (crop ? Math.max : Math.min)(width / asset.width, height / asset.height) * zoom
  const w = even(asset.width * scale)
  const h = even(asset.height * scale)
  return (
    `scale=${w}:${h},setsar=1,crop=${Math.min(width, w)}:${Math.min(height, h)},` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,${asset.still ? opaqueStill : 'format=yuv420p'}`
  )
}

function motion(multiplier: number, duration: number, offset: number, fps: number) {
  if (multiplier === 1) return ''
  // Move all four corners out by equal amounts. Subpixel interpolation avoids
  // the whole-pixel jumps of a slowly changing crop. 'in' is one-based here.
  const amount = `(in-1+${offset})*${(multiplier - 1) / (2 * fps * duration)}`
  const x = `W*${amount}`
  const y = `H*${amount}`
  return (
    ',perspective=sense=destination:eval=frame' +
    `:x0=-${x}:y0=-${y}:x1=W+${x}:y1=-${y}` +
    `:x2=-${x}:y2=H+${y}:x3=W+${x}:y3=H+${y}`
  )
}

function tempo(speed: number) {
  // Avoid atempo's sample skipping above 2x and its lower limit of 0.5x.
  if (speed === 1) return ''
  if (speed < 0.5) return `,atempo=0.5,atempo=${speed * 2}`
  if (speed > 2) return `,atempo=2,atempo=${speed / 2}`
  return `,atempo=${speed}`
}

function check(value: number, min: number, max: number) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error('时间线参数异常，请检查剪辑指令')
}

async function protectSources(assets: Asset[], destination: string) {
  const output = await stat(destination).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
  })
  if (!output) return
  for (const asset of assets) {
    const source = await stat(asset.path)
    if (output.dev === source.dev && output.ino === source.ino)
      throw new Error('导出路径与原始素材相同，请选择其他位置')
  }
}

// One sparse image stream, regardless of caption count. The topmost active
// cue replaces earlier cues (as in Preview), which resume when it ends.
async function captionTrack(
  cues: Cue[],
  captions: Record<string, string>,
  dir: string,
  width: number,
  height: number,
  signal: AbortSignal,
  clock: FrameClock,
) {
  const { fps, first: frameAtOrAfter, rate } = clock
  // Intro poses are authored at 30 fps. Sample those poses at output time.
  const introFrames = 9
  const changes = new Map<number, Array<{ index: number; on: boolean }>>()
  const at = (frame: number) => {
    if (!changes.has(frame)) changes.set(frame, [])
    return changes.get(frame)!
  }
  at(0)
  cues.forEach((cue, i) => {
    const first = frameAtOrAfter(cue.start)
    const after = frameAtOrAfter(cue.end)
    if (after <= first) return
    at(first).push({ index: i, on: true })
    at(after).push({ index: i, on: false })
    if (cue.emphasis) {
      // Re-evaluate the topmost cue for each animated frame and the first
      // still frame, without expanding the rest of the timeline.
      for (let n = 1; n <= Math.ceil((introFrames * fps) / 30) && first + n < after; n++) at(first + n)
    }
  })
  const active = new Set<number>()
  const written = new Set<string>()
  const list: string[] = []
  let previous: string | undefined
  let lastTimeUs = 0
  for (const [frame, events] of [...changes].sort(([a], [b]) => a - b)) {
    signal.throwIfAborted()
    for (const event of events) {
      if (event.on) active.add(event.index)
      else active.delete(event.index)
    }
    let index = -1
    for (const i of active) if (i > index) index = i
    // A cue hidden by a later caption resumes at its own elapsed frame.
    const cue = cues[index]
    const n = cue?.emphasis
      ? Math.floor(((frame - frameAtOrAfter(cue.start)) * 30) / fps + 1e-7)
      : introFrames
    const file = index === -1 ? 'blank.png' : n < introFrames ? `${index}-${n}.png` : `${index}.png`
    if (previous === file) continue
    if (!written.has(file)) {
      if (index === -1) {
        await run(
          'ffmpeg',
          [
            '-f',
            'lavfi',
            '-i',
            `color=black@0:s=${width}x${height},format=rgba`,
            '-frames:v',
            '1',
            '-threads:v',
            '1',
            join(dir, file),
          ],
          { signal },
        )
      } else {
        const png = captions[n < introFrames ? `${cue.id}@${n}` : cue.id]
        if (typeof png !== 'string' || !png.startsWith('data:image/png;base64,'))
          throw new Error('缺少字幕图像')
        const bytes = Buffer.from(png.slice('data:image/png;base64,'.length), 'base64')
        if (
          bytes.length < 26 ||
          bytes.readUInt32BE(0) !== 0x89504e47 ||
          bytes.readUInt32BE(16) !== width ||
          bytes.readUInt32BE(20) !== height
        )
          throw new Error('字幕图像尺寸或格式不正确')
        // Keep the entire sequence RGBA. A pixel format switch resets FFmpeg's
        // filter graph mid-render and can discard already buffered frames.
        if (bytes[24] === 8 && bytes[25] === 6) await writeFile(join(dir, file), bytes, { signal })
        else
          await run(
            'ffmpeg',
            [
              '-f',
              'image2pipe',
              '-c:v',
              'png',
              '-i',
              'pipe:0',
              '-vf',
              'format=rgba',
              '-frames:v',
              '1',
              '-threads:v',
              '1',
              join(dir, file),
            ],
            { signal, stdin: bytes },
          )
      }
      written.add(file)
    }
    // FFconcat stores durations as integer microseconds. Round boundaries
    // before subtracting so a long series of single frames cannot drift.
    const timeUs = Math.round((frame * 1e6) / fps)
    if (previous != null) list.push(`duration ${timeUs - lastTimeUs}us`)
    list.push('file ' + file, 'option framerate ' + rate)
    previous = file
    lastTimeUs = timeUs
  }
  const manifest = join(dir, 'captions.ffconcat')
  await writeFile(manifest, list.join('\n') + '\n', { signal })
  return manifest
}

// Skip long unused introductions on indexed movie inputs. A seek into a
// variable-rate gap can land on a keyframe whose DTS precedes the cut but
// whose picture belongs *after* it. Keep full decoding in ambiguous cases.
async function seekStart(asset: Asset, from: number, signal: AbortSignal) {
  if (from < 30 || !/\.(mp4|m4v|mov)$/i.test(asset.path)) return 0
  const start = Math.floor(from) - 2
  try {
    const result = await run(
      'ffprobe',
      [
        '-select_streams',
        'V:0',
        '-read_intervals',
        start + '%+#1',
        '-show_entries',
        'packet=pts_time,flags:format=start_time,format_name',
        '-of',
        'json',
        ...input(asset.path),
      ],
      { signal },
    )
    const { packets, format } = JSON.parse(result.toString())
    const first = packets?.[0]
    if (
      format?.format_name?.startsWith('mov,') &&
      Number(format.start_time) === 0 &&
      first?.flags?.startsWith('K') &&
      !first.flags.includes('D') &&
      Number(first.pts_time) > 0 &&
      Number(first.pts_time) <= start
    )
      return start
  } catch {
    signal.throwIfAborted()
  }
  return 0
}

export async function render(
  project: Project,
  timeline: Timeline,
  destination: string,
  size: { width: number; height: number },
  captions: Record<string, string>,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
  options: {
    encoding?: Encoding
    lufs?: number
    background?: boolean
    wave?: boolean
    crop?: boolean
    preview?: {
      scale: number
      window?: { fromFrame: number; toFrame: number }
      intermediate?: boolean
      beforePublish?: () => Promise<void>
    }
  } = {},
): Promise<Encoder> {
  signal.throwIfAborted()
  const { width, height } = size
  if (![width, height].every((dim) => Number.isInteger(dim) && dim >= 2 && dim <= 8192 && dim % 2 === 0)) {
    throw new Error('导出宽高需要为 2 到 8192 之间的偶数')
  }
  if (!timeline.clips.length || !Number.isFinite(timeline.duration) || timeline.duration <= 0)
    throw new Error('没有可导出的视频')
  const encoding = validateEncoding(options.preview ? undefined : options.encoding)
  if (encoding.codec === 'hevc' && Math.min(width, height) < 16)
    throw Error('HEVC 导出宽高至少为 16 像素，请切换画幅或使用 H.264')
  const clock = frameClock(encoding.fps)
  const { fps: FPS, hz: VIDEO_HZ, ticks: videoTicks, first: frameAtOrAfter, rate, timeBase } = clock
  const intermediate = options.preview?.intermediate
  const totalFrames = clock.frame(timeline.duration)
  if (!totalFrames) throw Error('视频时长不足一帧，请延长片段或提高导出帧率')
  const window =
    options.preview?.window ?? (intermediate ? { fromFrame: 0, toFrame: totalFrames } : undefined)
  if (
    window &&
    (!Number.isSafeInteger(window.fromFrame) ||
      !Number.isSafeInteger(window.toFrame) ||
      window.fromFrame < 0 ||
      window.toFrame <= window.fromFrame ||
      window.toFrame > totalFrames)
  )
    throw Error('预览帧范围无效')
  const duration = window ? (window.toFrame - window.fromFrame) / FPS : timeline.duration
  await protectSources(project.assets, destination)
  const assets = new Map(project.assets.map((a) => [a.id, a]))
  const inputs: string[] = []
  const graph: string[] = []
  const video: string[] = []
  const audio: string[] = []
  let index = -1
  const addInput = (path: string, loop = false) => {
    if (loop) inputs.push('-stream_loop', '-1')
    inputs.push('-threads', '2', ...input(path, rate))
    return ++index
  }
  const span = (start: number, end: number) => {
    check(start, 0, timeline.duration)
    check(end, start, timeline.duration + 1e-6)
  }

  // Detached source audio belongs to the shot. Use a single non-looping
  // decoder per recording, even after a reorder or many short silence cuts.
  const recordings = recordingsByClip(timeline)
  const recordingInputs = new Map<string, number>()
  for (const track of timeline.music) {
    if (!track.detached) continue
    const asset = assets.get(track.assetId)
    if (!asset?.hasAudio) throw new Error('分离音频缺少音轨')
    span(track.start, track.end)
    check(track.speed ?? 1, 0.25, 4)
    check(track.volume, 0, 1)
    check(track.mediaOffset ?? 0, 0, asset.duration)
    const path = resolve(asset.path)
    if (!recordingInputs.has(path)) recordingInputs.set(path, addInput(path))
  }
  const sourceAudio = (slot: number, from: number, to: number, speed: number, volume: number) =>
    `[${slot}:a:0]atrim=start=${seconds(from)}:end=${seconds(to)},asetpts=PTS-${seconds(from)}/TB,` +
    `aresample=${HZ}:first_pts=0,${stereo}${tempo(speed)},volume=${volume},apad`

  for (const [i, clip] of timeline.clips.entries()) {
    const asset = assets.get(clip.assetId)
    if (asset?.kind !== 'video') throw new Error('未找到视频素材')
    span(clip.start, clip.end)
    check(clip.in, 0, asset.duration)
    check(clip.out, clip.in, asset.duration + 1e-6)
    check(clip.speed, 0.25, 4)
    check(clip.volume, 0, 1)
    check(clip.zoom, 1, 3)
    check(clip.motion ?? 1, 1, 1.5)
    const previous = timeline.clips[i - 1]
    // One decoder for adjacent edits of the same source, including silence cuts.
    if (!previous || previous.assetId !== clip.assetId || clip.in < previous.out - 1e-6) {
      const seek = await seekStart(asset, clip.in, signal)
      // Keep the preceding GOP and restore the original video/audio timebase
      // for every clip sharing this decoder, including off-grid split points.
      if (seek) inputs.push('-ss', String(seek), '-noaccurate_seek', '-itsoffset', String(seek))
      addInput(asset.path)
    }
    // Round absolute boundaries on each stream's grid, not individual clip lengths.
    const frames = clock.frame(clip.end) - clock.frame(clip.start)
    const samples = Math.round(clip.end * HZ) - Math.round(clip.start * HZ)
    if (frames > 0) {
      const transform = fit(asset, width, height, clip.zoom, options.crop)
      // Let fps discard negative timestamps while keeping the last frame
      // before the cut. A VFR screen recording may hold that frame for
      // several seconds, even if its average frame rate is high.
      const source = asset.still
        ? holdStill(transform, frames, timeBase)
        : `settb=1/${VIDEO_HZ},trim=end_pts=${videoTicks(clip.out)},setpts=(PTS-${videoTicks(clip.videoIn ?? clip.in)})/${clip.speed},` +
          `tpad=stop_mode=clone:stop=-1,fps=${rate}:start_time=0:round=up,trim=end_frame=${frames},${transform}`
      graph.push(
        `[${index}:V:0]${source}` +
          motion(
            clip.motion ?? 1,
            clip.motionRange ? clip.motionRange.end - clip.motionRange.start : clip.end - clip.start,
            clock.frame(clip.start) - clock.frame(clip.motionRange?.start ?? clip.start),
            FPS,
          ) +
          `[v${i}]`,
      )
      video.push(`[v${i}]`)
    }
    if (samples > 0) {
      const tracks: string[] = []
      if (asset.hasAudio && clip.volume > 0)
        tracks.push(sourceAudio(index, clip.in, clip.out, clip.speed, clip.volume))
      for (const take of recordings.get(i) ?? []) {
        const count = Math.round(take.end * HZ) - Math.round(take.start * HZ)
        if (count <= 0 || take.volume === 0) continue
        const delay = Math.round(take.start * HZ) - Math.round(clip.start * HZ)
        const slot = recordingInputs.get(resolve(assets.get(take.assetId)!.path))!
        const offset = take.mediaOffset ?? 0
        const speed = take.speed ?? 1
        // Trim before atempo. Padding a short source must never fetch samples
        // from the following deletion or loop the beginning of the recording.
        const source = sourceAudio(slot, offset, offset + (take.end - take.start) * speed, speed, take.volume)
        tracks.push(
          count === samples ? source : `${source},atrim=end_sample=${count},adelay=${delay}S:all=1,apad`,
        )
      }
      if (!tracks.length) tracks.push(`anullsrc=r=${HZ}:cl=stereo,${stereo}`)
      const labels = tracks.map((track, j) => {
        const label = tracks.length === 1 ? `[a${i}]` : `[a${i}_${j}]`
        graph.push(`${track},atrim=end_sample=${samples},asetpts=N/SR/TB${label}`)
        return label
      })
      if (labels.length > 1) graph.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0[a${i}]`)
      audio.push(`[a${i}]`)
    }
  }
  if (!video.length || !audio.length) throw new Error('片段不足一帧，请增加视频长度')
  joinClips(graph, video, audio, timeline, clock)

  // The main sequence remains the clock and the only source of original
  // audio. Later overlays take priority until their half-open interval ends.
  let picture = '[picture]'
  for (const overlay of timeline.overlays ?? []) {
    const asset = assets.get(overlay.assetId)
    if (asset?.kind !== 'video') throw new Error('未找到补充画面素材')
    span(overlay.start, overlay.end)
    const duration = overlay.end - overlay.start
    check(duration, 0, asset.duration - (overlay.mediaOffset ?? 0) + 1e-6)
    const first = frameAtOrAfter(overlay.start)
    const after = frameAtOrAfter(overlay.end)
    if (after <= first) continue
    const { layer, mediaOffset = 0 } = overlay
    check(mediaOffset, 0, asset.duration)
    if (layer) {
      validateLayer(layer, asset.duration)
      if (layer.keys ? layer.keys.every((k) => !(k.opacity ?? layer.opacity)) : !layer.opacity) continue
    }
    const slot = addInput(asset.path)
    const sourceStart = mediaOffset + first / FPS - overlay.start
    const { transform, animation } = layer
      ? layerTransform(asset, size, layer, sourceStart, slot, FPS)
      : { transform: fit(asset, width, height), animation: '' }
    const source = overlaySource(clock, asset, sourceStart, after - first, transform)
    const enable = `enable='between(n,${first},${after - 1})'`
    const placement = layer ? layerPlacement(layer, overlay.start, mediaOffset) + ':' : 'overlay='
    // Match exact output ticks on both inputs, including clips starting between frames.
    graph.push(`${picture}settb=${timeBase},setpts=N[clock${slot}]`)
    graph.push(`[${slot}:V:0]${source}${animation},settb=${timeBase},setpts=N+${first}[b${slot}]`)
    graph.push(`[clock${slot}][b${slot}]${placement}${enable}[layer${slot}]`)
    picture = `[layer${slot}]`
  }

  for (const [i, fade] of (timeline.fades ?? []).entries()) {
    span(fade.start, fade.end)
    const half = (fade.end - fade.start) / 2
    if (half < 1e-6) continue
    const mid = fade.start + half
    const first = frameAtOrAfter(fade.start)
    const center = frameAtOrAfter(mid)
    const after = frameAtOrAfter(fade.end)
    graph.push(
      `${picture}fade=t=out:st=${seconds(fade.start)}:d=${seconds(half)}:enable='between(n,${first},${center - 1})',` +
        `fade=t=in:st=${seconds(mid)}:d=${seconds(half)}:enable='between(n,${center},${after - 1})'[fade${i}]`,
    )
    picture = `[fade${i}]`
  }

  const mix: string[] = []
  for (const track of [...timeline.music].sort((a, b) => a.start - b.start)) {
    if (track.detached) continue
    const asset = assets.get(track.assetId)
    if (!asset?.hasAudio) throw new Error('背景音乐缺少音轨')
    span(track.start, track.end)
    check(track.volume, 0, 1)
    const slot = addInput(asset.path, true)
    graph.push(
      `[${slot}:a:0]atrim=start=${seconds(track.mediaOffset ?? 0)}:duration=${seconds(track.end - track.start)},asetpts=PTS-STARTPTS,${stereo},` +
        `volume=${track.volume},adelay=${Math.round(track.start * HZ)}S:all=1[m${slot}]`,
    )
    mix.push(`[m${slot}]`)
  }

  // Keep the staging file on the same volume as the destination. A cancelled
  // or failed export must never replace a previous successful export.
  const staging = await mkdtemp(join(dirname(resolve(destination)), '.cutflow-'))
  try {
    const layers = await composeEffects(
      timeline,
      assets,
      graph,
      addInput,
      picture,
      mix,
      width,
      height,
      staging,
      signal,
      clock,
      options,
    )
    picture = layers.picture
    if (timeline.captions.length) {
      for (const cue of timeline.captions) span(cue.start, cue.end)
      const path = await captionTrack(timeline.captions, captions, staging, width, height, signal, clock)
      // FFconcat needs this flag for per-image framerate. Its manifest contains
      // only internally generated numeric file names, never user-provided paths.
      inputs.push('-f', 'concat', '-safe', '0')
      const slot = addInput(path)
      // Frame sync must compare equal ticks. The concatenated video uses
      // microseconds, where 2/30 s can be truncated a microsecond before the
      // matching caption, dropping one pose and repeating the previous one.
      graph.push(`${picture}settb=${timeBase},setpts=N[captionClock]`)
      graph.push(`[captionClock][${slot}:v:0]overlay[subtitled]`)
      picture = '[subtitled]'
    }

    const graphics = await graphicTrack(timeline, captions, staging, width, height, signal, (...args) =>
      captionTrack(...args, clock),
    )
    if (graphics) {
      inputs.push('-f', 'concat', '-safe', '0')
      const slot = addInput(graphics)
      graph.push(`${picture}settb=${timeBase},setpts=N[graphicClock]`)
      graph.push(`[graphicClock][${slot}:v:0]overlay[drawn]`)
      picture = '[drawn]'
    }
    let sound = layers.sound
    if (window) {
      // Slice only the final composite. Transitions, animated captions, audio
      // filters and music must see the same history as a full project export.
      const { fromFrame, toFrame } = window
      const first = fromFrame * (HZ / FPS)
      const after = toFrame * (HZ / FPS)
      graph.push(
        `${picture}trim=start_frame=${fromFrame}:end_frame=${toFrame},settb=${timeBase},setpts=N[windowVideo]`,
        `${sound}${stereo},apad=whole_len=${after},atrim=start_sample=${first}:end_sample=${after},asetpts=N/SR/TB[windowAudio]`,
      )
      picture = '[windowVideo]'
      sound = '[windowAudio]'
    }
    // Large silence-cut plans exceed Windows' command-line length limit.
    const script = join(staging, 'edit.ffgraph')
    await writeFile(script, graph.join(';\n'))
    let progress = 0
    onProgress(0)
    const preferHardware =
      appleSilicon &&
      !!encoding.macHardware &&
      !options.preview &&
      (await appleEncoders.available(encoding.codec, signal))
    const encoder = await encodeMovie(preferHardware, signal, async (engine, attemptSignal, frame) => {
      // Each attempt owns its staging output. No overwrite flag is needed.
      const temp = join(staging, engine + '.mp4')
      await run(
        'ffmpeg',
        [
          '-progress',
          'pipe:1',
          ...inputs,
          '-filter_complex_threads',
          '2',
          '-/filter_complex',
          script,
          '-map',
          picture,
          '-map',
          sound,
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          ...(engine === 'videotoolbox'
            ? appleVideoArgs(encoding, clock)
            : videoArgs(encoding, clock, !!options.preview)),
          ...(intermediate ? ['-c:a', 'alac'] : ['-c:a', 'aac', '-b:a', '192k']),
          ...(window ? ['-movie_timescale', String(HZ), '-video_track_timescale', String(HZ)] : []),
          '-movflags',
          '+faststart',
          ...(window ? [] : ['-t', seconds(duration)]),
          temp,
        ],
        {
          signal: attemptSignal,
          cwd: staging,
          background: options.background,
          data: lines((line) => {
            if (line.startsWith('frame=')) frame(Number(line.slice(6)))
            if (!line.startsWith('out_time_us=')) return
            const fraction = Math.min(0.99, Number(line.slice(12)) / 1e6 / duration)
            if (fraction > progress) onProgress((progress = fraction))
          }),
        },
      )
      attemptSignal.throwIfAborted()
      // Verify the muxed tracks before replacing an existing destination.
      const metadata = await run(
        'ffprobe',
        [
          '-show_entries',
          'stream=codec_type,codec_name,width,height,avg_frame_rate,nb_frames,duration',
          '-of',
          'json',
          ...input(temp),
        ],
        { signal: attemptSignal },
      )
      const { streams }: { streams: (Stream & { nb_frames?: string })[] } = JSON.parse(metadata.toString())
      const videoStream = streams.find((s) => s.codec_type === 'video')
      const audioStream = streams.find((s) => s.codec_type === 'audio')
      const expectedFrames = window ? window.toFrame - window.fromFrame : totalFrames
      if (
        !videoStream ||
        !audioStream ||
        videoStream.codec_name !== encoding.codec ||
        videoStream.width !== width ||
        videoStream.height !== height ||
        Math.abs(ratio(videoStream.avg_frame_rate) - FPS) > 1e-6 ||
        Number(videoStream.nb_frames) !== expectedFrames ||
        audioStream.codec_name !== (intermediate ? 'alac' : 'aac') ||
        !(Math.abs(Number(audioStream.duration) - duration) <= (window ? 1e-6 : 0.1))
      )
        throw new InvalidMovie('导出文件校验失败，请检查编码、帧数与音视频轨道')
    })
    if (preferHardware && encoder === 'software') appleEncoders.unavailable(encoding.codec)
    await options.preview?.beforePublish?.()
    signal.throwIfAborted()
    await rename(join(staging, encoder + '.mp4'), destination)
    onProgress(1)
    return encoder
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 })
  }
}
