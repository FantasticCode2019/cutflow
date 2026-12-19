import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { frameClock, isFrameRate } from '../../core/encoding'
import type { SkillFinding, SkillTask } from '../../core/skills/schema'
import type { Asset } from '../../core/types'
import { even, HZ, opaqueStill, seconds, stereo } from '../media/format'
import { input, run } from '../media/runtime'
import { seekStart } from '../media/seek'
import { holdStill } from '../stills'

// Keep the common NTSC clocks exact. Unusual/VFR sources are sampled on
// a uniform grid, limited to 60 fps. Insertions move both streams together.
function timing(label: number) {
  const { fps, rate } = isFrameRate(label) ? frameClock(label) : { fps: label, rate: String(label) }
  return {
    fps,
    rate,
    frames: (duration: number) => (duration ? Math.max(1, Math.round(duration * fps)) : 0),
    samples: (frames: number) => Math.round((frames * HZ) / fps),
  }
}

function geometry(width: number, height: number) {
  if (
    ![width, height].every((n) => Number.isInteger(n) && n >= 2 && n <= 4096 && n % 2 === 0) ||
    width * height > 4096 * 2160
  )
    throw Error('输出宽高需为偶数，长边不超过 4096，总像素不超过 4096 × 2160')
}

const movie = [
  '-c:v',
  'libx264',
  '-threads:v',
  '3',
  '-preset',
  'veryfast',
  '-crf',
  '18',
  '-pix_fmt',
  'yuv420p',
]
const sound = ['-c:a', 'aac', '-b:a', '192k']
const publish = ['-map_chapters', '-1', '-movflags', '+faststart']
const source = (asset: Asset) => ['-threads', '2', ...input(asset.path)]
const audio = (index: number, samples: number, first = 0) =>
  `[${index}:a:0]aresample=${HZ}:first_pts=${first},${stereo},apad,atrim=end_sample=${samples},asetpts=N/SR/TB`

function encode(task: SkillTask, sources: string[], graph: string[], rate: string, chunk?: string) {
  // Intermediate reversals are joined before compressing audio once, so
  // AAC priming samples and B-frame preroll never accumulate at the joins.
  const maps = graph.some((part) => part.endsWith('[a]'))
    ? ['-map', '[a]', ...(chunk ? ['-c:a', 'pcm_s16le'] : sound)]
    : ['-an']
  return run(
    'ffmpeg',
    [
      '-xerror',
      '-n',
      ...sources,
      '-filter_complex_threads',
      '2',
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[v]',
      ...maps,
      ...movie,
      '-r',
      rate,
      ...(chunk ? ['-bf', '0', chunk] : [...publish, task.output]),
    ],
    { signal: task.signal },
  )
}

function video(asset: Asset, rate: string, end: number, first = 0) {
  const width = even(asset.width),
    height = even(asset.height)
  geometry(width, height)
  return (
    `[0:V:0]tpad=stop_mode=clone:stop=-1,fps=${rate}:start_time=0:round=up,` +
    `trim=start_frame=${first}:end_frame=${end},scale=${width}:${height},setsar=1,format=yuv420p`
  )
}

function extend(task: SkillTask, clock: ReturnType<typeof timing>) {
  const {
    inputs: [asset],
    params: p,
    tool,
  } = task
  const { rate, fps, frames, samples } = clock
  const length = frames(asset.duration)
  const picture = video(asset, rate, length)
  const original = audio(0, samples(length))
  const graph: string[] = []
  if (tool === 'freeze') {
    const at = p.mode === 'extend' ? asset.duration : Number(p.at)
    if (at > asset.duration + 0.0005) throw Error('定格位置不能超过素材时长')
    const cut = Math.min(length, Math.round(at * fps))
    const extra = frames(Number(p.hold))
    graph.push(`${picture},loop=loop=${extra}:size=1:start=${Math.min(cut, length - 1)},setpts=N[v]`)
    if (asset.hasAudio) {
      const silence = samples(length + extra) - samples(length)
      if (!cut) graph.push(`${original},adelay=${silence}S:all=1[a]`)
      else if (cut === length) graph.push(`${original},apad=pad_len=${silence}[a]`)
      else {
        graph.push(
          original + ',asplit[before][after]',
          `[before]atrim=end_sample=${samples(cut)},apad=pad_len=${silence}[first]`,
          `[after]atrim=start_sample=${samples(cut)},asetpts=N/SR/TB[last]`,
          '[first][last]concat=n=2:v=0:a=1,asetpts=N/SR/TB[a]',
        )
      }
    }
  } else {
    const head = frames(Number(p.start)),
      tail = frames(Number(p.end))
    if (!head && !tail) throw Error('片头与片尾中至少一段时长需大于零')
    graph.push(`${picture},tpad=start=${head}:stop=${tail}:color=${p.color},setpts=N[v]`)
    if (asset.hasAudio) {
      const end = samples(length + head + tail)
      graph.push(`${original},adelay=${samples(head)}S:all=1,apad,atrim=end_sample=${end}[a]`)
    }
  }
  return encode(task, source(asset), graph, rate)
}

async function reverse(task: SkillTask, clock: ReturnType<typeof timing>) {
  const {
    inputs: [asset],
    params: p,
    output,
    signal,
  } = task
  if (asset.duration > 120) throw Error('请先将需倒放的视频裁至 120 秒以内')
  const { fps, rate, samples, frames } = clock
  const length = frames(asset.duration)
  const includeAudio = asset.hasAudio && p.audio === 'reverse'
  // reverse/areverse retain every decoded frame until EOF. Limit the
  // reverse filter to ~320 MiB of YUV 4:2:0 and five seconds of sound.
  const chunkSize = Math.max(
    1,
    Math.min(frames(5), Math.floor((320 * 1024 ** 2) / (even(asset.width) * even(asset.height) * 1.5))),
  )
  const segment = async (from: number, to: number, chunk?: string) => {
    const start = from / fps
    // A VFR recording may hold the frame before the next keyframe for
    // several seconds. Only skip the lead-in at a verified seek point.
    const seek = await seekStart(asset, start, signal)
    const args = seek ? ['-ss', String(seek), '-noaccurate_seek', '-itsoffset', String(seek)] : []
    const graph = [video(asset, rate, to, from) + ',reverse,setpts=N[v]']
    if (includeAudio)
      graph.push(audio(0, samples(to) - samples(from), samples(from)) + ',areverse,asetpts=N/SR/TB[a]')
    await encode(task, [...args, ...source(asset)], graph, rate, chunk)
  }
  if (length <= chunkSize) return segment(0, length)
  const dir = await mkdtemp(join(dirname(output), 'reverse-'))
  try {
    const parts: string[] = []
    for (let end = length; end > 0; end -= chunkSize) {
      const start = Math.max(0, end - chunkSize)
      const name = `part-${end}.mov`
      await segment(start, end, join(dir, name))
      parts.push('file ' + name, 'duration ' + seconds((end - start) / fps))
    }
    const list = join(dir, 'parts.ffconcat')
    await writeFile(list, parts.join('\n') + '\n')
    await run(
      'ffmpeg',
      [
        '-xerror',
        '-n',
        '-f',
        'concat',
        '-safe',
        '1',
        ...input(list),
        '-map',
        '0:V:0',
        '-c:v',
        'copy',
        ...(includeAudio ? ['-map', '0:a:0', '-af', 'asetpts=N/SR/TB', ...sound] : ['-an']),
        ...publish,
        output,
      ],
      { signal },
    )
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

function background(task: SkillTask) {
  const { params: p } = task
  const width = Number(p.width),
    height = Number(p.height)
  geometry(width, height)
  const { rate, frames } = timing(Number(p.fps))
  let src = `color=c=${p.color}:s=${width}x${height}:r=${rate}`
  if (p.mode === 'gradient') {
    // Project the corners onto the requested axis. A centred square
    // keeps both control points in bounds at every angle and aspect ratio.
    const radians = (Number(p.angle) * Math.PI) / 180
    const x = Math.cos(radians),
      y = Math.sin(radians)
    const extent = ((width - 1) * Math.abs(x) + (height - 1) * Math.abs(y)) / 2
    const mid = Math.ceil(Math.hypot(width, height) / 2) + 1
    const edge = 2 * mid
    const dx = Math.round(extent * x),
      dy = Math.round(extent * y)
    src =
      `gradients=s=${edge}x${edge}:r=${rate}:c0=${p.color}:c1=${p.color2}:seed=0` +
      `:x0=${mid - dx}:y0=${mid - dy}:x1=${mid + dx}:y1=${mid + dy},crop=${width}:${height}`
  }
  // Draw one deterministic frame and hold it. Never animate the gradient.
  const image = holdStill('format=yuv420p', frames(Number(p.duration)), `1/(${rate})`)
  return encode(task, [], [`${src},${image}[v]`], rate)
}

function grid(task: SkillTask) {
  const { inputs, params: p } = task
  const cols = Number(p.cols),
    rows = Number(p.rows)
  const width = Number(p.cellWidth),
    height = Number(p.cellHeight),
    gap = Number(p.gap)
  if (inputs.length !== cols * rows) throw Error(`${cols} 列 × ${rows} 行需选择 ${cols * rows} 个素材`)
  geometry(width * cols + gap * (cols - 1), height * rows + gap * (rows - 1))
  const durations = inputs.filter((a) => !a.still).map((a) => a.duration)
  if (!durations.length) throw Error('网格至少需要一个视频来确定时长')
  if (inputs.reduce((sum, a) => sum + a.width * a.height, 0) > 4096 * 2160 * 4)
    throw Error('网格素材总像素过大，请先缩小尺寸或减少视频数量')
  const track = Number(p.audioFrom) - 1
  if (track >= 0 && !inputs[track]?.hasAudio) throw Error('请选择带原声的素材序号，或填 0 静音')
  const { rate, frames, samples } = timing(Number(p.fps))
  const count = frames((p.duration === 'longest' ? Math.max : Math.min)(...durations))
  const graph = inputs.map((asset, i) => {
    const scale = Math.min(width / asset.width, height / asset.height)
    const size = `scale=${even(asset.width * scale)}:${even(asset.height * scale)},setsar=1`
    const pad = `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${p.color}`
    const chain = asset.still
      ? holdStill(`${size},${opaqueStill},${pad}`, count, `1/(${rate})`)
      : `${size},format=yuv420p,${pad},tpad=stop_mode=clone:stop=-1,fps=${rate}:start_time=0:round=up,trim=end_frame=${count}`
    return `[${i}:V:0]${chain}[cell${i}]`
  })
  const layout = inputs
    .map((_, i) => `${(i % cols) * (width + gap)}_${Math.floor(i / cols) * (height + gap)}`)
    .join('|')
  graph.push(
    inputs.map((_, i) => `[cell${i}]`).join('') +
      `xstack=inputs=${inputs.length}:layout=${layout}:fill=${p.color}[v]`,
  )
  if (track >= 0) graph.push(audio(track, samples(count)) + '[a]')
  return encode(task, inputs.flatMap(source), graph, rate)
}

export async function runMotion(task: SkillTask): Promise<SkillFinding> {
  const { tool, inputs, signal } = task
  signal.throwIfAborted()
  if (tool === 'background') await background(task)
  else if (tool === 'grid') await grid(task)
  else {
    const asset = inputs[0]
    const rate = Math.round(asset.fps * 1000) / 1000
    const clock = timing(rate >= 1 ? Math.min(60, rate) : 30)
    if (tool === 'reverse') await reverse(task, clock)
    else if (tool === 'pad' || tool === 'freeze') await extend(task, clock)
    else throw Error('未知的画面处理工具')
  }
  return { message: '已生成新视频，原素材未修改。' }
}
