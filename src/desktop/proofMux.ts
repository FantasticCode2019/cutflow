import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { run } from './media/runtime'

const hz = 48_000
const ticks = hz / 30

export async function joinProofs(
  files: string[],
  destination: string,
  frames: number,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted()
  if (!files.length || !Number.isSafeInteger(frames * ticks) || !Number.isInteger(frames) || frames <= 0)
    throw Error('预览分段或帧数无效')
  const sources = files.map((file) => resolve(file))
  const root = dirname(sources[0])
  const output = resolve(destination)
  // Only generated basenames reach the concat parser. The parent directory
  // may include non-ASCII characters, quotes or a Windows drive letter.
  for (const file of new Set(sources)) {
    signal.throwIfAborted()
    if (
      dirname(file) !== root ||
      !/^[0-9a-f]{64}\.mp4$/.test(basename(file)) ||
      file.toLowerCase() === output.toLowerCase() ||
      !(await lstat(file)).isFile()
    )
      throw Error('预览分段文件无效')
  }
  const manifest = join(root, randomUUID() + '.ffconcat')
  const staging = await mkdtemp(join(dirname(output), '.cutflow-proof-'))
  try {
    const lines = sources.map((file) => 'file ' + basename(file))
    await writeFile(manifest, ['ffconcat version 1.0', ...lines, ''].join('\n'), { signal, flag: 'wx' })
    const temp = join(staging, 'joined.mp4')
    // The first one or two frames of a short cache entry can have no B-frame
    // delay. Keep x264's two-frame decode lead across boundaries, while
    // retaining presentation order. Both intermediate tracks use 48kHz ticks.
    const clock = `setts=dts=(N-2)*${ticks}:pts=round(PTS/${ticks})*${ticks}:duration=${ticks}`
    await run(
      'ffmpeg',
      [
        '-xerror',
        '-protocol_whitelist',
        'file',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        basename(manifest),
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-c:v',
        'copy',
        '-bsf:v',
        clock,
        '-af',
        'asetpts=N/SR/TB',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movie_timescale',
        String(hz),
        '-video_track_timescale',
        String(hz),
        '-movflags',
        '+faststart',
        temp,
      ],
      { cwd: root, signal },
    )
    const info = await run(
      'ffprobe',
      [
        '-protocol_whitelist',
        'file',
        '-show_entries',
        'stream=codec_name,time_base,start_pts,duration_ts,nb_frames',
        '-of',
        'json',
        '-i',
        temp,
      ],
      { signal },
    )
    const [video, audio] = JSON.parse(info.toString()).streams
    if (
      video?.codec_name !== 'h264' ||
      audio?.codec_name !== 'aac' ||
      Number(video.nb_frames) !== frames ||
      ![video, audio].every(
        (stream) =>
          stream.time_base === '1/' + hz && stream.start_pts === 0 && stream.duration_ts === frames * ticks,
      )
    )
      throw Error('合成预览时长或音画校验失败，请重新渲染')
    signal.throwIfAborted()
    await rename(temp, output)
  } finally {
    await Promise.all([
      rm(manifest, { force: true, maxRetries: 3 }),
      rm(staging, { recursive: true, force: true, maxRetries: 3 }),
    ])
  }
}
