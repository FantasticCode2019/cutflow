import { ratio, type Stream } from '../media/format'
import { input, run } from '../media/runtime'

export const tags = {
  title: '标题',
  artist: '艺术家',
  album: '专辑',
  genre: '流派',
  date: '日期',
  comment: '备注',
}
export type Track = Stream & {
  index: number
  codec_tag_string: string
  channels?: number
  sample_rate?: string
  color_primaries?: string
  color_space?: string
  color_transfer?: string
  bit_rate?: string
}
export type Facts = {
  format: { format_name: string; duration: string; size: string; tags?: Record<string, string> }
  streams: Track[]
  chapters: { start_time: string; end_time: string; tags?: { title?: string } }[]
}

export async function mediaFacts(path: string, signal: AbortSignal): Promise<Facts> {
  const fields = [
    'format=duration,format_name,size',
    'format_tags=' + Object.keys(tags).join(','),
    'stream=index,codec_type,codec_name,codec_tag_string,pix_fmt,width,height,avg_frame_rate,color_primaries,color_space,color_transfer,channels,sample_rate,nb_frames,bit_rate,duration',
    'stream_disposition=attached_pic',
    'chapter=start_time,end_time',
    'chapter_tags=title',
  ]
  const raw = await run('ffprobe', ['-show_entries', fields.join(':'), '-of', 'json', ...input(path)], {
    signal,
  })
  const data: Facts = JSON.parse(raw.toString())
  if (!data.streams?.length || !data.format) throw Error('未检测到可用媒体流')
  return data
}

export async function keyframeTimes(path: string, signal: AbortSignal) {
  const raw = await run(
    'ffprobe',
    [
      '-select_streams',
      'V:0',
      '-read_intervals',
      '%+#300',
      '-show_entries',
      'packet=pts_time,flags',
      '-of',
      'json',
      ...input(path),
    ],
    { signal },
  )
  const { packets = [] }: { packets?: { pts_time?: string; flags?: string }[] } = JSON.parse(raw.toString())
  return packets
    .filter((p) => p.flags?.includes('K') && Number.isFinite(Number(p.pts_time)))
    .map((p) => Number(p.pts_time).toFixed(3))
}

export function describeTrack(t: Track) {
  const detail =
    t.codec_type === 'video'
      ? [
          t.width + ' × ' + t.height,
          t.pix_fmt,
          ratio(t.avg_frame_rate).toFixed(3) + ' fps',
          t.nb_frames && t.nb_frames + ' 帧',
          t.color_primaries && '原色 ' + t.color_primaries,
          t.color_space && '矩阵 ' + t.color_space,
          t.color_transfer && '传输 ' + t.color_transfer,
          t.disposition?.attached_pic ? '封面' : '',
        ]
      : [t.channels && t.channels + ' 声道', t.sample_rate && t.sample_rate + ' Hz']
  return [
    t.codec_name || t.codec_tag_string,
    ...detail,
    t.bit_rate && Math.round(Number(t.bit_rate) / 1000) + ' kbps',
  ]
    .filter(Boolean)
    .join(' · ')
}

export type Levels = { lufs: number; tp: number; lra: number }
export async function measure(path: string, signal: AbortSignal, seconds?: number): Promise<Levels> {
  // Read only the last loudnorm report, not arbitrary input tags in the logs.
  let log = ''
  await run(
    'ffmpeg',
    [
      '-xerror',
      ...(seconds ? ['-t', String(seconds)] : []),
      ...input(path),
      '-map',
      '0:a:0',
      '-af',
      'loudnorm=I=-14:TP=-1:LRA=11:print_format=json',
      '-f',
      'null',
      '-',
    ],
    {
      signal,
      background: true,
      log: (line) => {
        log = (log + line + '\n').slice(-8192)
      },
    },
  )
  const report = log.match(/\{\s*"input_i"[^{}]*\}/g)?.at(-1)
  if (!report) throw Error('无法读取首条音轨的响度测量结果')
  const data = JSON.parse(report)
  return { lufs: Number(data.input_i), tp: Number(data.input_tp), lra: Number(data.input_lra) }
}
export function describeLevels(levels?: Levels) {
  if (!levels) return '无音轨'
  const { lufs, tp, lra } = levels
  return [
    Number.isFinite(lufs) ? lufs + ' LUFS' : '无有效整体响度（过短或接近静音）',
    Number.isFinite(tp) ? '真峰值 ' + tp + ' dBTP' : '无有效真峰值',
    Number.isFinite(lra) ? '响度范围 ' + lra + ' LU' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
