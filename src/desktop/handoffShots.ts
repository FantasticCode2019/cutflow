import { copyFile, mkdir } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { input, run } from './media/runtime'

// Encode picture.mp4 once, placing IDR frames at all edit points. Copy the
// resulting packets exactly, including both sides of a baked-in transition.
export async function splitShots(
  root: string,
  boundaries: number[],
  signal: AbortSignal,
  progress: (v: number) => void,
) {
  const dir = join(root, 'shots')
  await mkdir(dir)
  const cuts = boundaries.slice(1, -1)
  const picture = join(root, 'picture.mp4')
  const paths = boundaries.slice(1).map((_, i) => 'shots/' + String(i + 1).padStart(4, '0') + '.mp4')
  if (!cuts.length) await copyFile(picture, join(root, paths[0]), constants.COPYFILE_EXCL)
  else
    await run(
      'ffmpeg',
      [
        '-n',
        '-xerror',
        ...input(picture),
        '-map',
        '0:v:0',
        '-c:v',
        'copy',
        '-f',
        'segment',
        '-segment_frames',
        cuts.join(','),
        '-segment_start_number',
        '1',
        '-reset_timestamps',
        '1',
        '-segment_format',
        'mp4',
        '%04d.mp4',
      ],
      { cwd: dir, signal },
    )
  for (const [n, file] of paths.entries()) {
    signal.throwIfAborted()
    const data = await run(
      'ffprobe',
      ['-show_entries', 'stream=nb_frames,codec_name,start_pts', '-of', 'json', ...input(join(root, file))],
      { signal },
    )
    const { streams } = JSON.parse(data.toString())
    if (
      streams?.length !== 1 ||
      streams[0].codec_name !== 'h264' ||
      streams[0].start_pts !== 0 ||
      Number(streams[0].nb_frames) !== boundaries[n + 1] - boundaries[n]
    )
      throw Error('分镜文件帧数或起点与时间线不符 · ' + file)
    progress((n + 1) / paths.length)
  }
  return paths
}
