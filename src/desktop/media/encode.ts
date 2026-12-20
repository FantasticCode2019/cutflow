import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appleVideoArgs, createAppleProbe, encodeMovie } from '../macEncoding'
import { videoArgs } from '../videoArgs'
import { appleSilicon, input, lines, run } from './runtime'
import { HZ, seconds } from './format'
import { verifyTracks, type Output } from './output'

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

interface Composition {
  staging: string
  graph: string[]
  inputs: string[]
  picture: string
  sound: string
}

// This module can only produce a checked staging file. Publishing and
// cleanup belong to render(), including when beforePublish rejects.
export async function encodeComposition(
  { staging, graph, inputs, picture, sound }: Composition,
  output: Output,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
) {
  const { encoding, clock, duration, intermediate, window, preview, background, track } = output
  const video = track !== 'audio'
  const audio = track !== 'video'
  // Large silence-cut plans exceed Windows' command-line length limit.
  const script = join(staging, 'edit.ffgraph')
  await writeFile(script, graph.join(';\n'))
  let progress = 0
  onProgress(0)
  const preferHardware =
    video &&
    appleSilicon &&
    !!encoding.macHardware &&
    !preview &&
    (await appleEncoders.available(encoding.codec, signal))
  const stagedPath = (name: string) => join(staging, name + (video ? '.mp4' : '.m4a'))
  const encoder = await encodeMovie(preferHardware, signal, async (engine, attemptSignal, frame) => {
    // Each attempt owns its staging output. No overwrite flag is needed.
    const temp = stagedPath(engine)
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
        ...(video ? ['-map', picture] : []),
        ...(audio ? ['-map', sound] : []),
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        ...(!video
          ? []
          : engine === 'videotoolbox'
            ? appleVideoArgs(encoding, clock)
            : videoArgs(encoding, clock, preview)),
        // No decode lead at a checkpoint, even for a one-frame tail.
        ...(track === 'video' ? ['-bf', '0'] : []),
        ...(!audio ? [] : intermediate ? ['-c:a', 'alac'] : ['-c:a', 'aac', '-b:a', '192k']),
        ...(window || track ? ['-movie_timescale', String(HZ)] : []),
        ...(video && (window || track)
          ? ['-video_track_timescale', preview && clock.fps === 30 ? String(HZ) : clock.rate.split('/')[0]]
          : []),
        '-movflags',
        '+faststart',
        ...(window ? [] : ['-t', seconds(duration)]),
        temp,
      ],
      {
        signal: attemptSignal,
        cwd: staging,
        background,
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
        'stream=codec_type,codec_name,width,height,avg_frame_rate,nb_frames,duration,start_pts,time_base,duration_ts,has_b_frames,sample_rate,channels',
        '-of',
        'json',
        ...input(temp),
      ],
      { signal: attemptSignal },
    )
    verifyTracks(JSON.parse(metadata.toString()).streams, output)
  })
  if (preferHardware && encoder === 'software') appleEncoders.unavailable(encoding.codec)
  return { encoder, path: stagedPath(encoder) }
}
