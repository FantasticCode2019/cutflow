import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appleVideoArgs, createAppleProbe, encodeMovie, type Encoder } from '../macEncoding'
import { videoArgs } from '../videoArgs'
import { appleSilicon, input, lines, run } from './runtime'
import { HZ, seconds, stereo } from './format'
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

// Keep MOV/PCM parameters separate from AAC delivery settings. The
// software video path alone supports mandatory frame-accurate split points.
function muxArgs(output: Output, engine: Encoder, keys: string) {
  const { encoding, clock, duration, intermediate, window, preview, track, handoff } = output
  const rate = clock.rate.split('/')[0]
  if (handoff === 'wav') return ['-c:a', 'pcm_s24le', '-rf64', 'auto']
  if (handoff)
    return [
      '-c:v',
      'prores_ks',
      '-profile:v',
      handoff === 'hq' ? '3' : '2',
      '-pix_fmt',
      'yuv422p10le',
      '-threads:v',
      '4',
      '-r',
      clock.rate,
      '-c:a',
      'pcm_s24le',
      '-movie_timescale',
      String(HZ),
      '-video_track_timescale',
      rate,
    ]

  const args: string[] = []
  if (track !== 'audio') {
    const video =
      engine === 'videotoolbox' ? appleVideoArgs(encoding, clock) : videoArgs(encoding, clock, preview)
    args.push(...video)
    // No decode lead at a checkpoint, even for a one-frame tail.
    if (track === 'video') args.push('-bf', '0')
    if (output.keyframes) args.push('-/force_key_frames', keys)
  }
  if (track !== 'video') args.push(...(intermediate ? ['-c:a', 'alac'] : ['-c:a', 'aac', '-b:a', '192k']))
  if (window || track) {
    args.push('-movie_timescale', String(HZ))
    if (track !== 'audio')
      args.push('-video_track_timescale', preview && clock.fps === 30 ? String(HZ) : rate)
  }
  args.push('-movflags', '+faststart')
  if (!window) args.push('-t', seconds(duration))
  return args
}

// This module can only produce a checked staging file. Publishing and
// cleanup belong to render(), including when beforePublish rejects.
export async function encodeComposition(
  { staging, graph, inputs, picture, sound }: Composition,
  output: Output,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
) {
  const { encoding, clock, duration, preview, background, track, handoff } = output
  const video = track !== 'audio'
  const audio = track !== 'video'
  if (handoff) {
    // An effect such as loudnorm can finish a few samples early or late.
    // Both the MOV and every stem have the same exact PCM duration.
    const count = Math.round(duration * HZ)
    graph.push(
      `${sound}${stereo},apad=whole_len=${count},atrim=end_sample=${count},asettb=1/${HZ},asetpts=N[pcm]`,
    )
    sound = '[pcm]'
    if (video) {
      graph.push(`${picture}trim=end_frame=${output.expectedFrames},settb=${clock.timeBase},setpts=N[master]`)
      picture = '[master]'
    }
  }
  // Large silence-cut plans exceed Windows' command-line length limit.
  const script = join(staging, 'edit.ffgraph')
  await writeFile(script, graph.join(';\n'))
  const keys = join(staging, 'keyframes.txt')
  if (output.keyframes) {
    const positions = output.keyframes.map((frame) => seconds(frame / clock.fps))
    await writeFile(keys, positions.join(','), { signal })
  }
  let progress = 0
  onProgress(0)
  const preferHardware =
    video &&
    !handoff &&
    appleSilicon &&
    !!encoding.macHardware &&
    !preview &&
    (await appleEncoders.available(encoding.codec, signal))
  const extension = handoff ? (video ? '.mov' : '.wav') : video ? '.mp4' : '.m4a'
  const stagedPath = (name: string) => join(staging, name + extension)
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
        ...muxArgs(output, engine, keys),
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
        'stream=codec_type,codec_name,codec_tag_string,pix_fmt,width,height,avg_frame_rate,nb_frames,duration,start_pts,time_base,duration_ts,has_b_frames,sample_rate,channels',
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
