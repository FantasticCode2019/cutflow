import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, open, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { HZ } from './media/format'
import { InvalidMovie, verifyTracks, type EncodedStream, type Output } from './media/output'
import { input, lines, run } from './media/runtime'

// The caller may retry incompatible streams using the continuous renderer.
// Cancellation, disk and publication errors must propagate as-is.
export class IncompatibleSegments extends Error {}

type Track = EncodedStream & { codec_tag_string: string; extradata_hash: string }

async function tracks(file: string, signal: AbortSignal): Promise<Track[]> {
  const info = await run(
    'ffprobe',
    [
      '-show_entries',
      'stream=codec_type,codec_name,codec_tag_string,width,height,extradata_hash,has_b_frames,time_base,avg_frame_rate,nb_frames,duration,duration_ts,start_pts,channels,sample_rate',
      '-show_data_hash',
      'sha256',
      '-of',
      'json',
      '-f',
      'mov',
      ...input(file),
    ],
    { signal, background: true },
  )
  return JSON.parse(info.toString()).streams
}

function checkTrack(stream: Track, output: Output) {
  try {
    verifyTracks([stream], output)
  } catch (err) {
    if (err instanceof InvalidMovie) throw new IncompatibleSegments(err.message)
    throw err
  }
}

export async function joinSegments(
  files: string[],
  audio: string,
  destination: string,
  output: Output,
  signal: AbortSignal,
  progress?: (value: number) => void,
): Promise<void> {
  signal.throwIfAborted()
  if (!files.length) throw Error('缺少导出分段')
  const { encoding, clock, expectedFrames, audioWindow } = output
  const [ticks, timescale] = clock.timeBase.split('/').map(Number)
  const sources = files.map((f) => resolve(f))
  const root = dirname(sources[0])
  const target = resolve(destination)
  const previous = await lstat(target, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
  })
  const verifyInput = async (path: string) => {
    const info = await lstat(path, { bigint: true })
    if (!info.isFile() || (info.dev === previous?.dev && info.ino === previous.ino))
      throw Error('分段合并文件无效')
  }
  await verifyInput(audio)
  // MP4 uses one decoder configuration per track. Switching parameter sets
  // mid-stream (including an encoder fallback) could corrupt later pictures.
  let config: string | undefined
  function checkVideo(stream: Track) {
    const frames = Number(stream?.nb_frames)
    if (
      stream.codec_tag_string !== (encoding.codec === 'hevc' ? 'hvc1' : 'avc1') ||
      !stream.extradata_hash ||
      (config && config !== stream.extradata_hash) ||
      !Number.isSafeInteger(frames) ||
      frames <= 0
    )
      throw new IncompatibleSegments('视频分段编码、尺寸或时钟不一致')
    checkTrack(stream, { ...output, track: 'video', expectedFrames: frames })
    config = stream.extradata_hash
    return frames
  }
  const counts = new Map<string, number>()
  for (const file of new Set(sources)) {
    signal.throwIfAborted()
    if (dirname(file) !== root || !/^[0-9a-f]{64}\.mp4$/.test(basename(file)))
      throw Error('导出分段文件名无效')
    await verifyInput(file)
    const streams = await tracks(file, signal)
    if (streams.length !== 1) throw new IncompatibleSegments('导出分段必须仅含一条视频轨道')
    counts.set(file, checkVideo(streams[0]))
  }
  if (sources.reduce((sum, file) => sum + counts.get(file)!, 0) !== expectedFrames)
    throw new IncompatibleSegments('导出分段帧数校验失败')

  const manifest = join(root, randomUUID() + '.ffconcat')
  const staging = await mkdtemp(join(dirname(target), '.cutflow-mux-'))
  const temp = join(staging, 'movie.mp4')
  let created = false
  try {
    // Only generated basenames enter the manifest, never the user's paths.
    const handle = await open(manifest, 'wx')
    created = true
    try {
      const list = sources.map((file) => 'file ' + basename(file))
      await handle.writeFile(['ffconcat version 1.0', ...list, ''].join('\n'), { signal })
    } finally {
      await handle.close()
    }
    // Concatenation can round each input's duration independently. With
    // no B-frames, packet number is presentation order. Rebuild both clocks
    // directly, leaving the continuous AAC track and priming edit untouched.
    let last = 0
    await run(
      'ffmpeg',
      [
        '-xerror',
        '-progress',
        'pipe:1',
        '-protocol_whitelist',
        'file',
        '-f',
        'concat',
        '-safe',
        '1',
        '-auto_convert',
        '0',
        '-i',
        basename(manifest),
        '-f',
        'mov',
        ...input(audio),
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-c',
        'copy',
        '-bsf:v',
        `setts=ts=N*${ticks}:duration=${ticks}:time_base=1/${timescale}`,
        '-movie_timescale',
        String(HZ),
        '-video_track_timescale',
        String(timescale),
        '-movflags',
        '+faststart',
        temp,
      ],
      {
        signal,
        cwd: root,
        background: true,
        data: lines((line) => {
          if (!line.startsWith('frame=')) return
          const ratio = Math.min(0.99, Number(line.slice(6)) / expectedFrames)
          if (ratio > last) progress?.((last = ratio))
        }),
      },
    )
    const streams = await tracks(temp, signal)
    const samples = audioWindow ? audioWindow.after - audioWindow.first : Math.round(output.duration * HZ)
    if (
      streams.length !== 2 ||
      checkVideo(streams[0]) !== expectedFrames ||
      Math.abs((streams[1].duration_ts ?? 0) - samples) > (audioWindow ? 0 : HZ / 1000)
    )
      throw new IncompatibleSegments('合并后的音视频轨道校验失败')
    checkTrack(streams[1], { ...output, track: 'audio' })
    signal.throwIfAborted()
    await rename(temp, target)
    progress?.(1)
  } finally {
    await Promise.all([
      created && rm(manifest, { force: true, maxRetries: 3 }),
      rm(staging, { recursive: true, force: true, maxRetries: 3 }),
    ])
  }
}
