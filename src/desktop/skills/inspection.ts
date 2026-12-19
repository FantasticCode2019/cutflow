import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SkillFinding, SkillTask } from '../../core/skills/schema'
import { filmstrip } from '../media/assets'
import { input, run } from '../media/runtime'
import { checkDelivery } from './deliveryReport'
import { describeLevels, describeTrack, keyframeTimes, measure, mediaFacts, tags } from './mediaFacts'
import { writeMetadata } from './skillMetadata'

async function details({ inputs: [asset], params, signal }: SkillTask) {
  const info = await mediaFacts(asset.path, signal)
  const fields = Object.entries(tags).flatMap(([key, label]) => {
    const value = info.format.tags?.[key]
    return value ? [label + '　' + value.slice(0, 500)] : []
  })
  const times =
    asset.kind === 'video' && params.keyframes === 'show'
      ? await keyframeTimes(asset.path, signal)
      : undefined
  const lines = [
    info.format.format_name +
      ' · ' +
      asset.duration.toFixed(3) +
      ' 秒 · ' +
      (Number(info.format.size) / 1024 ** 2).toFixed(2) +
      ' MiB',
    ...info.streams.map((t) => '#' + t.index + ' ' + t.codec_type + ' · ' + describeTrack(t)),
    ...fields,
    ...(times ? ['开头 300 个视频包的关键帧（秒）　' + (times.join('，') || '未检测到')] : []),
    '章节 ' + info.chapters.length + ' 个',
    ...info.chapters
      .slice(0, 100)
      .map((c) => Number(c.start_time).toFixed(3) + ' 秒　' + (c.tags?.title ?? '').slice(0, 255)),
    ...(info.chapters.length > 100 ? ['仅显示前 100 章'] : []),
  ]
  return { message: lines.join('\n') }
}

async function verify({ inputs: [a], params, signal }: SkillTask) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-verify-'))
  const rows: string[] = []
  let failures = 0
  async function test(label: string, check: () => Promise<unknown>) {
    signal.throwIfAborted()
    try {
      const value = await check()
      rows.push('通过 · ' + label + (typeof value === 'string' ? '　' + value : ''))
    } catch (e) {
      signal.throwIfAborted()
      failures++
      const reason = (e as Error).message.split('\n').filter(Boolean).at(-1) ?? '执行出错'
      rows.push(
        '失败 · ' +
          label +
          '　' +
          reason.replaceAll(a.path, a.name).replaceAll(dir, '临时目录').slice(0, 180),
      )
    }
  }
  const cut = join(dir, 'copy.mp4')
  const out = join(dir, 'check.mp4')
  const av = ['-map', '0:V:0', '-map', '0:a:0?']
  const seconds = Math.min(Number(params.seconds), a.duration)
  const sample = ['-n', '-xerror', '-threads', '2', '-t', String(seconds), ...input(a.path), ...av]
  try {
    await test('FFprobe 读取视频流', async () => {
      const facts = await mediaFacts(a.path, signal)
      if (!facts.streams.some((t) => t.codec_type === 'video' && !t.disposition?.attached_pic))
        throw Error('未检测到视频流')
    })
    await test('无损复制到 MP4', async () => {
      await run('ffmpeg', [...sample, '-c', 'copy', cut], { signal })
      const facts = await mediaFacts(cut, signal)
      if (!facts.streams.some((t) => t.codec_type === 'video' && Number(t.nb_frames) > 0))
        throw Error('未复制有效画面')
    })
    // Exercise native compositing without relying on a particular system font.
    await test('裁剪、竖屏适配、图层叠加与转码', () =>
      run(
        'ffmpeg',
        [
          ...sample,
          '-filter_threads',
          '1',
          '-vf',
          'scale=180:320:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=180:320:(ow-iw)/2:(oh-ih)/2,setsar=1,drawbox=x=8:y=8:w=20:h=20:color=lime:t=fill',
          '-pix_fmt',
          'yuv420p',
          '-c:v',
          'libx264',
          '-threads:v',
          '2',
          '-c:a',
          'aac',
          '-ar',
          '48000',
          '-ac',
          '2',
          out,
        ],
        { signal },
      ))
    await test('编码和尺寸回读', async () => {
      const facts = await mediaFacts(out, signal)
      const v = facts.streams.find((t) => t.codec_type === 'video')
      const audio = facts.streams.find((t) => t.codec_type === 'audio')
      if (v?.codec_name !== 'h264' || v.width !== 180 || v.height !== 320 || !(Number(v.nb_frames) > 0))
        throw Error('画面参数异常')
      if (a.hasAudio && audio?.codec_name !== 'aac') throw Error('音频参数异常')
      return a.hasAudio ? 'H.264 / AAC' : 'H.264 · 无原声'
    })
    await test('成片完整解码', () =>
      run('ffmpeg', ['-xerror', ...input(out), ...av, '-f', 'null', '-'], { signal }))
    if (params.mode === 'full') {
      await test('缩略图采样和拼接', async () => {
        if (!(await filmstrip(out, seconds, dir, signal))) throw Error('未生成有效缩略图')
      })
      if (a.hasAudio) {
        await test('响度测量', async () => describeLevels(await measure(a.path, signal, seconds)))
        await test('静音检测', () =>
          run(
            'ffmpeg',
            [
              '-xerror',
              '-t',
              String(seconds),
              ...input(a.path),
              '-map',
              '0:a:0',
              '-af',
              'silencedetect=n=-35dB:d=0.55',
              '-f',
              'null',
              '-',
            ],
            { signal },
          ))
      } else rows.push('跳过 · 无音轨，未做响度测量和静音检测')
    }
    return { message: '抽测开头 ' + seconds + ' 秒 · ' + failures + ' 项失败\n' + rows.join('\n') }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function runInspection(task: SkillTask): Promise<SkillFinding> {
  task.signal.throwIfAborted()
  switch (task.tool) {
    case 'metadata':
      return writeMetadata(task)
    case 'report':
    case 'check':
      return checkDelivery(task)
    case 'probe':
      return details(task)
    case 'verify':
      return verify(task)
    case 'loudness': {
      const [asset] = task.inputs
      if (!asset.hasAudio) throw Error('请选择带声音的素材')
      const levels = await measure(asset.path, task.signal)
      const delta = Number(task.params.lufs) - levels.lufs
      const gain = Number.isFinite(delta)
        ? '整体响度与目标相差 ' + Math.abs(delta).toFixed(2) + ' LU'
        : '整体响度无法与目标比较'
      const peak = Number.isFinite(levels.tp)
        ? levels.tp > Number(task.params.tp)
          ? '真峰值超过设定上限'
          : '真峰值未超上限'
        : '无有效峰值'
      return { message: describeLevels(levels) + '\n' + gain + ' · ' + peak }
    }
    default:
      throw Error('未知分析工具')
  }
}
