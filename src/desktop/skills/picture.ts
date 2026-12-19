import { copyFile, link, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Asset } from '../../core/types'
import { previewTools } from '../../core/skills/picture'
import type { SkillFinding, SkillTask, SkillResult } from '../../core/skills/schema'
import { input, run } from '../media/runtime'
import { opaqueStill, seconds } from '../media/format'
import { stillFormat } from '../stills'

const evenDown = (v: number) => Math.max(2, Math.floor(v / 2) * 2)
const encoder = [
  '-c:v',
  'libx264',
  '-threads:v',
  '3',
  '-preset',
  'veryfast',
  '-pix_fmt',
  'yuv420p',
  '-movflags',
  '+faststart',
]
const start = ['-xerror', '-filter_threads', '2', '-threads', '3']
function normalize(asset: Asset) {
  // Coordinates in the inspector are display pixels, not anamorphic samples.
  const { width: w, height: h } = asset
  if (!(w >= 2 && h >= 2 && w <= 16384 && h <= 16384 && w * h <= 40_000_000))
    throw Error('原片尺寸超出工具支持范围')
  return `scale=${w}:${h},setsar=1`
}

async function detect({ inputs: [asset], params: p, signal }: SkillTask): Promise<SkillFinding> {
  const span = Math.min(asset.duration, Number(p.seconds))
  const count = Math.max(1, Math.min(Number(p.samples), Math.floor((span * (asset.fps || 24)) / 6)))
  const len = span / count
  let x = Infinity,
    y = Infinity,
    right = 0,
    bottom = 0,
    found = 0
  for (let i = 0; i < count; i++) {
    const from = count === 1 ? (asset.duration - len) / 2 : ((asset.duration - len) * i) / (count - 1)
    const stats = await run(
      'ffmpeg',
      [
        ...start,
        '-ss',
        seconds(from),
        ...input(asset.path),
        '-t',
        seconds(len),
        '-map',
        '0:V:0',
        '-an',
        '-vf',
        `${normalize(asset)},cropdetect=limit=${(Number(p.limit) / 255).toFixed(7)}:round=2:skip=0,metadata=mode=print:file=-`,
        '-f',
        'null',
        '-',
      ],
      { signal },
    )
    for (const block of stats.toString().split('frame:')) {
      const value = (key: string) =>
        Number(block.match(new RegExp('lavfi\\.cropdetect\\.' + key + '=(-?\\d+)'))?.[1])
      const l = value('x'),
        t = value('y'),
        w = value('w'),
        h = value('h')
      if (!(l >= 0 && t >= 0 && w >= 2 && h >= 2 && l + w <= asset.width && t + h <= asset.height)) continue
      x = Math.min(x, l)
      y = Math.min(y, t)
      right = Math.max(right, l + w)
      bottom = Math.max(bottom, t + h)
      found++
    }
  }
  if (!found) return { message: '没有检测到稳定的有效画面。请降低黑色阈值或更换素材。' }
  const width = evenDown(right - x),
    height = evenDown(bottom - y)
  const rect = { x, y, width, height }
  return {
    rect,
    message:
      (width === evenDown(asset.width) && height === evenDown(asset.height)
        ? '未发现需要去除的黑边。'
        : '建议裁切区域') +
      ` ${width} × ${height}，起点 (${x}, ${y})。共 ${found} 个有效样本，请核对画面边缘。`,
  }
}

async function sequence({ inputs, params: p, output, signal }: SkillTask) {
  if (!inputs.length) throw Error('请选择至少一张图片')
  const first = inputs[0],
    fmt = stillFormat(first.path)
  if (
    !fmt ||
    inputs.some(
      (a) => !a.still || stillFormat(a.path) !== fmt || a.width !== first.width || a.height !== first.height,
    )
  )
    throw Error('请选择相同格式及尺寸的静态图片')
  const frames =
    p.order === 'name'
      ? inputs.toSorted((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
      : inputs
  const dir = await mkdtemp(join(dirname(output), 'frames-'))
  try {
    // Only explicit inputs can appear in this numbered pattern, even if
    // neighbouring files have matching names or contain format specifiers.
    for (const [i, a] of frames.entries()) {
      signal.throwIfAborted()
      const target = join(dir, 'frame-' + String(i).padStart(5, '0') + '.' + fmt)
      await link(a.path, target).catch(() => copyFile(a.path, target))
    }
    await run(
      'ffmpeg',
      [
        ...start,
        '-protocol_whitelist',
        'file',
        '-f',
        'image2',
        '-framerate',
        String(p.fps),
        '-start_number',
        '0',
        '-i',
        'frame-%05d.' + fmt,
        '-vf',
        normalize(first) + ',pad=ceil(iw/2)*2:ceil(ih/2)*2,' + opaqueStill,
        '-frames:v',
        String(frames.length),
        '-an',
        ...encoder,
        output,
      ],
      { cwd: dir, signal },
    )
    return { message: `已合成 ${frames.length} 张图片，帧率 ${p.fps} fps。` }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

function chain(task: SkillTask) {
  const {
    tool,
    inputs: [a],
    params: p,
  } = task
  const w = Number(p.width),
    h = Number(p.height)
  const square = normalize(a)
  const even = 'pad=ceil(iw/2)*2:ceil(ih/2)*2'
  switch (tool) {
    case 'crop': {
      if (Number(p.x) + w > a.width || Number(p.y) + h > a.height) throw Error('裁切矩形超出原片画面')
      return `${square},crop=${w}:${h}:${p.x}:${p.y}:exact=1`
    }
    case 'straighten': {
      const angle = (Number(p.degrees) * Math.PI) / 180
      const zoom =
        Math.abs(Math.cos(angle)) +
        Math.max(a.width / a.height, a.height / a.width) * Math.abs(Math.sin(angle))
      const rotate = `rotate=${angle.toFixed(12)}:fillcolor=black`
      if (p.fit === 'black') return `${square},${rotate},${even}`
      const cw = evenDown(a.width / zoom),
        ch = evenDown(a.height / zoom)
      return `${square},${rotate},crop=${cw}:${ch},scale=${evenDown(a.width)}:${evenDown(a.height)},setsar=1`
    }
    case 'deinterlace':
      return `yadif=mode=${p.mode}:parity=${p.parity}:deint=${p.interlaced},${square},${even}`
    case 'sphere':
      return `${square},v360=input=equirect:output=flat:yaw=${p.yaw}:pitch=${p.pitch}:roll=${p.roll}:h_fov=${p.fov}:w=${w}:h=${h},setsar=1`
    case 'fit': {
      const contain = `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`
      const cover = `scale=${w}:${h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop=${w}:${h},setsar=1`
      if (p.mode === 'contain') return `${square},${contain},pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`
      if (Math.max((a.width * h) / a.height, (a.height * w) / a.width) > 16384)
        throw Error('原片与目标画幅相差过大，请选择留黑模式')
      if (p.mode === 'cover') return `${square},${cover}`
      return `${square},split[base][fg];[base]${cover},gblur=sigma=20[bg];[fg]${contain}[front];[bg][front]overlay=(W-w)/2:(H-h)/2`
    }
    case 'proxy': {
      const scale = Math.min(1, w / Math.max(a.width, a.height))
      return `scale=${evenDown(a.width * scale)}:${evenDown(a.height * scale)},setsar=1,fps=${Math.min(a.fps || 30, Number(p.fps))}`
    }
    case 'loop':
      if (a.duration * Number(p.times) > 86400) throw Error('循环后的时长不能超过 24 小时')
      return square + ',' + even
    case 'look': {
      const n = Number(p.cols) * Number(p.rows)
      const interval = seconds(a.duration / n)
      return `${square},fps=1/${interval}:round=up,scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,tile=${p.cols}x${p.rows}`
    }
    default:
      throw Error('未知的画面工具')
  }
}

export async function previewPicture(task: SkillTask, at: number): Promise<SkillResult> {
  const {
    tool,
    inputs: [asset],
    signal,
  } = task
  if (!previewTools.has(tool) || !Number.isFinite(at) || at < 0 || at >= asset.duration)
    throw Error('不支持该预览位置或工具')
  const vf = chain(task) + ',scale=640:360:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1'
  const frame = await run(
    'ffmpeg',
    [
      ...start,
      '-ss',
      seconds(at),
      ...input(asset.path),
      '-map',
      '0:V:0',
      '-vf',
      vf,
      '-frames:v',
      '1',
      '-an',
      '-c:v',
      'mjpeg',
      '-threads:v',
      '1',
      '-q:v',
      '3',
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    { signal },
  )
  if (!frame.length) throw Error('该位置未找到画面，请移动播放头后重试')
  return {
    message: '原片 ' + at.toFixed(3) + ' 秒 · 单帧预览，尚未保存。',
    frame: 'data:image/jpeg;base64,' + frame.toString('base64'),
  }
}

async function cut({ inputs: [asset], params: p, signal, output }: SkillTask) {
  const from = Number(p.start)
  const end = Number(p.end) || asset.duration
  if (from >= end || end > asset.duration + 1e-6) throw Error('起点需早于终点，且不能超出原片时长')
  const copy = p.mode === 'copy'
  await run(
    'ffmpeg',
    [
      ...start,
      '-ss',
      seconds(from),
      ...input(asset.path),
      '-t',
      seconds(end - from),
      '-map',
      '0:V:0',
      '-map',
      '0:a:0?',
      ...(copy
        ? ['-c', 'copy', '-avoid_negative_ts', 'make_zero']
        : [
            '-vf',
            normalize(asset) + ',pad=ceil(iw/2)*2:ceil(ih/2)*2',
            '-c:a',
            'aac',
            '-b:a',
            '192k',
            ...encoder,
            '-crf',
            '18',
          ]),
      output,
    ],
    { signal },
  )
  return { message: copy ? '已按关键帧截取。请核对起止画面，可能包含选区外的内容。' : '已精确截取新视频。' }
}

export async function runPicture(task: SkillTask): Promise<SkillFinding> {
  const {
    tool,
    inputs: [asset],
    params: p,
    output,
    signal,
  } = task
  if (tool === 'cut') return cut(task)
  if (tool === 'sequence') return sequence(task)
  if (tool === 'cropdetect') return detect(task)
  const vf = chain(task)
  const png = tool === 'look'
  await run(
    'ffmpeg',
    [
      ...start,
      ...(tool === 'loop' ? ['-stream_loop', String(Number(p.times) - 1)] : []),
      ...input(asset.path),
      '-map',
      '0:V:0',
      '-vf',
      vf,
      ...(png
        ? ['-frames:v', '1', '-c:v', 'png', '-threads:v', '1', '-update', '1', '-an']
        : [
            '-map',
            '0:a:0?',
            '-c:a',
            'aac',
            '-b:a',
            '192k',
            ...encoder,
            ...(tool === 'proxy' ? ['-g', '15', '-crf', String(p.crf)] : ['-crf', '18']),
          ]),
      output,
    ],
    { signal },
  )
  return { message: png ? '已按时间顺序生成 PNG 联系表。' : '已生成独立视频，原片保留。' }
}
