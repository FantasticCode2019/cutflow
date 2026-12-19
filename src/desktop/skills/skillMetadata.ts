import type { SkillTask } from '../../core/skills/schema'
import { input, run } from '../media/runtime'
import { mediaFacts, tags, type Facts } from './mediaFacts'

function markers(text: string, duration: number) {
  const chapters: { ms: number; title: string }[] = []
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    const match = line.trim().match(/^((?:\d+:){0,2}\d+(?:\.\d{1,3})?)\s+(.+)$/u)
    if (!match) throw Error('第 ' + (i + 1) + ' 行请填写起始时间和章节名，例如「0:00 开场」')
    const parts = match[1].split(':').map(Number)
    if (parts.slice(1).some((v) => v >= 60)) throw Error('请检查章节时间中的分和秒')
    const ms = Math.round(parts.reduce((time, n) => time * 60 + n, 0) * 1000)
    if (!chapters.length && ms !== 0) throw Error('MP4 的第一章必须从 0 秒开始')
    if (ms <= (chapters.at(-1)?.ms ?? -1) || ms >= duration) throw Error('章节时间应严格递增且小于素材时长')
    if (Buffer.byteLength(match[2]) > 255) throw Error('章节名不能超过 255 个 UTF-8 字节')
    chapters.push({ ms, title: match[2] })
  }
  if (chapters.length > 255) throw Error('MP4 最多支持 255 个章节')
  return chapters
}

// A chapter track in QuickTime is regenerated from the chapter table.
// Keep all other streams. Refuse an incompatible copy instead of dropping tracks.
function copiedStreams(info: Facts) {
  return info.streams.filter(
    (t) => !(info.chapters.length && t.codec_type === 'data' && t.codec_tag_string === 'text'),
  )
}

export async function writeMetadata({ inputs: [source], params, output, signal }: SkillTask) {
  const original = await mediaFacts(source.path, signal)
  const values = Object.keys(tags)
    .map((key) => [key, String(params[key] ?? '').trim()])
    .filter(([, value]) => value)
  const duration = Math.round((Number(original.format.duration) || source.duration) * 1000)
  const chapters = markers(String(params.chapters ?? ''), duration)
  const clear = params.clear === 'remove'
  if (clear && chapters.length) throw Error('已选移除全部章节，请清空新章节或改为替换')
  if (!values.length && !clear && !chapters.length) throw Error('请至少填写一项标签或章节')
  // Feed ffmetadata on its own pipe. Titles must never create another section.
  const lines = [';FFMETADATA1']
  chapters.forEach(({ ms, title }, i) => {
    lines.push(
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      'START=' + ms,
      'END=' + (chapters[i + 1]?.ms ?? duration),
      'title=' + title.replace(/[\\=;#]/g, '\\$&'),
    )
  })
  const streams = copiedStreams(original)
  await run(
    'ffmpeg',
    [
      '-n',
      ...input(source.path),
      ...(chapters.length ? ['-f', 'ffmetadata', '-protocol_whitelist', 'pipe', '-i', 'pipe:0'] : []),
      ...streams.flatMap((t) => ['-map', '0:' + t.index]),
      '-c',
      'copy',
      '-map_metadata',
      '0',
      '-map_chapters',
      clear ? '-1' : chapters.length ? '1' : '0',
      ...values.flatMap(([key, value]) => ['-metadata', key + '=' + value]),
      '-movflags',
      '+faststart',
      output,
    ],
    { signal, stdin: chapters.length ? Buffer.from(lines.join('\n') + '\n') : undefined },
  )
  const actual = await mediaFacts(output, signal)
  const copied = copiedStreams(actual)
  if (
    copied.length !== streams.length ||
    streams.some((s, i) => s.codec_type !== copied[i].codec_type || s.codec_name !== copied[i].codec_name)
  )
    throw Error('封装后媒体流不一致，请改用兼容 MP4 的素材')
  if (values.some(([key, value]) => actual.format.tags?.[key] !== value)) throw Error('MP4 标签写入不完整')
  const expected = clear
    ? []
    : chapters.length
      ? chapters
      : original.chapters.map((c) => ({ ms: Number(c.start_time) * 1000, title: c.tags?.title ?? '' }))
  if (
    actual.chapters.length !== expected.length ||
    expected.some((marker, i) => {
      const item = actual.chapters[i]
      return (
        (item.tags?.title ?? '') !== marker.title || Math.abs(Number(item.start_time) * 1000 - marker.ms) > 1
      )
    })
  )
    throw Error('MP4 章节回读不一致，请检查原章节与时间')
  return {
    message:
      '已无损复制媒体流，写入 ' + values.length + ' 个标签，成片含 ' + actual.chapters.length + ' 个章节',
  }
}
