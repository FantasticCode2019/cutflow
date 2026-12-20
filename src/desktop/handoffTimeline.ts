import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { commonRates } from '../core/editClock'
import { frameClock } from '../core/encoding'
import type { Asset, Project, Timeline } from '../core/types'

type Format = 'fcpxml' | 'xml' | 'otio'
type Size = { width: number; height: number }
type Rate = { fps: number; num: number; den: number }
type Source = {
  id: string
  asset: Asset
  url: string
  rate: Rate
  frames: number
}
type Shot = {
  source: Source
  start: number
  end: number
  from: number
  to: number
  speed: number
}
type Edit = {
  name: string
  size: Size
  rate: Rate
  frames: number
  sources: Source[]
  shots: Shot[]
  mix: string
}

export function timelineWarnings(format: Format, p: Project, t: Timeline): string[] {
  const warnings: string[] = []
  if (t.transitions?.length) warnings.push('转场按重叠区中点硬切，保留成片总时长。')
  if (t.clips.some((c) => c.speed !== 1)) {
    const method = { fcpxml: '时间映射', xml: 'Time Remap', otio: 'LinearTimeWarp' }[format]
    warnings.push('变速写入 ' + method + '，部分软件会忽略变速，请逐段核对速度及同步。')
  }
  if (t.clips.some((c) => c.zoom !== 1 || c.motion || c.reframe))
    warnings.push('缩放、运镜和重构图需要在目标软件重建。')
  if (t.overlays?.length) warnings.push('画中画、贴纸和叠加层关键帧不写入主轨，需重新放置。')
  if (t.effects?.length || t.fades?.length) warnings.push('特效、调色、图形及淡入淡出不转换为可编辑参数。')
  if (t.captions.length) warnings.push('请单独导入字幕，字幕样式与动画需要重设。')
  const fps = t.fps ?? p.fps ?? 30
  const ids = new Set(t.clips.map((c) => c.assetId))
  const used = p.assets.filter((a) => ids.has(a.id))
  if (used.some((a) => a.still || a.gif)) warnings.push('静图时长与 GIF 循环播放需在目标软件确认。')
  if (!commonRates.includes(fps) || used.some((a) => Math.abs(a.fps - fps) > 0.001))
    warnings.push('非常用或混合帧率请核对序列帧率、源入出点及画面同步。')
  const clock = frameClock(fps)
  if (t.clips.some((c) => clock.frame(c.start) === clock.frame(c.end)))
    warnings.push('不足一个输出帧且没有占用画面的片段会跳过。')
  return warnings
}

// Sequence boundaries use the project clock. Source in/out points use the
// media clock, which can be different from the sequence or exceed 60 fps.
function sourceRate(fps: number, sequence: Rate): Rate {
  if (!(fps > 0 && Number.isFinite(fps))) return sequence
  const nominal = Math.round(fps)
  if (!nominal) return sequence
  if (Math.abs(fps - (nominal * 1000) / 1001) < 0.001)
    return { num: nominal * 1000, den: 1001, fps: (nominal * 1000) / 1001 }
  // Legacy XML only accepts integral rates and their NTSC variants.
  return { num: nominal, den: 1, fps: nominal }
}

function fileURL(root: string, relative: string) {
  if (!relative || isAbsolute(relative) || relative.split(/[\\/]/).includes('..') || relative.includes('\0'))
    throw Error('交接素材路径必须位于交接包内')
  return pathToFileURL(resolve(root, relative)).href
}

export function* visibleShots(t: Timeline, clock = frameClock(t.fps ?? 30)) {
  let cursor = 0,
    index = 0,
    left = 0
  // A transition can span several edits on each side. Clip each entire
  // group against the midpoint instead of shortening only its last cut.
  for (const join of [...(t.transitions ?? []), undefined]) {
    const right = join ? (join.start + join.end) / 2 : t.duration
    while (index < (join?.index ?? t.clips.length)) {
      const c = t.clips[index++]
      const from = Math.max(left, c.start),
        to = Math.min(right, c.end)
      const start = clock.frame(from),
        end = clock.frame(to)
      if (end <= start) continue
      if (start !== cursor) throw Error('交接时间线存在无法对齐的剪辑点')
      yield { c, from, to, start, end }
      cursor = end
    }
    left = right
  }
}

export function shotBoundaries(t: Timeline) {
  return [0, ...Array.from(visibleShots(t), (s) => s.end)]
}

function prepare(p: Project, t: Timeline, size: Size, root: string): Edit {
  const clock = frameClock(t.fps ?? p.fps ?? 30)
  const [num, den = 1] = clock.rate.split('/').map(Number)
  const rate = { num, den, fps: clock.fps }
  const frames = clock.frame(t.duration)
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  const sources = new Map<string, Source>()
  const shots: Shot[] = []
  for (const { c, from, to, start, end } of visibleShots(t, clock)) {
    let source = sources.get(c.assetId)
    if (!source) {
      const asset = assets.get(c.assetId)
      if (!asset || asset.kind !== 'video' || asset.offline) throw Error('主轨素材缺失，请先重新关联')
      const native = sourceRate(asset.fps, rate)
      source = {
        id: 'v' + (sources.size + 1),
        asset,
        url: fileURL(root, asset.path),
        rate: native,
        frames: Math.max(1, Math.round(asset.duration * native.fps)),
      }
      sources.set(asset.id, source)
    }
    const input = c.in + (from - c.start) * c.speed
    const output = c.out - (c.end - to) * c.speed
    const first = Math.min(source.frames - 1, Math.max(0, Math.round(input * source.rate.fps)))
    const after = Math.max(first + 1, Math.min(source.frames, Math.round(output * source.rate.fps)))
    shots.push({ source, start, end, from: first, to: after, speed: c.speed })
  }
  if (shots.at(-1)?.end !== frames) throw Error('交接时间线缺少有效帧')
  return {
    name: p.name,
    size,
    rate,
    frames,
    sources: [...sources.values()],
    shots,
    mix: fileURL(root, 'audio/mix.wav'),
  }
}

function escapeXml(name: string) {
  return name
    .replace(/[^\x09\x0a\x0d\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '\ufffd')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\t', '&#9;')
}
const declaration = '<?xml version="1.0" encoding="UTF-8"?>\n'
const seconds = (frames: number, rate: Rate) => (frames ? frames * rate.den + '/' + rate.num + 's' : '0s')

export function handoffTimeline(format: Format, p: Project, t: Timeline, size: Size, root: string): string {
  const edit = prepare(p, t, size, root)
  switch (format) {
    case 'fcpxml':
      return fcpxml(edit)
    case 'xml':
      return xmeml(edit)
    case 'otio':
      return otio(edit)
    default:
      throw Error('未知的交接时间线格式')
  }
}

// Apple FCPXML 1.10. Connect the full mix to the beginning of the
// primary storyline in the first shot's local clock.
function fcpxml({ rate, frames, shots, sources, size, mix, name }: Edit) {
  const format = (id: string, r: Rate, s: Size) =>
    `<format id="${id}" frameDuration="${seconds(1, r)}" width="${s.width}" height="${s.height}" fieldOrder="progressive"/>`
  const rep = (url: string) => `<media-rep kind="original-media" src="${escapeXml(url)}"/>`
  const duration = seconds(frames, rate)
  const resources = sources.map(
    ({ id, asset, rate, frames, url }) =>
      format('f' + id, rate, asset) +
      `<asset id="${id}" name="${escapeXml(asset.name)}" start="0s" duration="${seconds(frames, rate)}" format="f${id}" hasVideo="1" hasAudio="${Number(asset.hasAudio)}">${rep(url)}</asset>`,
  )
  const story = shots.map(({ source, start, end, from, to, speed }, i) => {
    const src = seconds(from, source.rate),
      out = seconds(to, source.rate)
    const length = seconds(end - start, rate)
    const anchor = speed === 1 ? src : '0s'
    const timing =
      speed === 1
        ? ''
        : `<timeMap><timept time="0s" value="${src}" interp="linear"/><timept time="${length}" value="${out}" interp="linear"/></timeMap>`
    const sound = i
      ? ''
      : `<asset-clip ref="mix" srcEnable="audio" name="mix.wav" lane="-1" offset="${anchor}" start="0s" duration="${duration}"/>`
    return `<asset-clip ref="${source.id}" srcEnable="video" name="${escapeXml(source.asset.name)}" offset="${seconds(start, rate)}" start="${anchor}" duration="${length}" format="f${source.id}">${timing}${sound}</asset-clip>`
  })
  return (
    declaration +
    `<!DOCTYPE fcpxml>
<fcpxml version="1.10">
<resources>
${format('sequenceFormat', rate, size)}
${resources.join('\n')}
<asset id="mix" name="mix.wav" start="0s" duration="${duration}" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000">${rep(mix)}</asset>
</resources>
<library><event name="Cutflow"><project name="${escapeXml(name)}">
<sequence format="sequenceFormat" duration="${duration}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
<spine>
${story.join('\n')}
</spine></sequence>
</project></event></library>
</fcpxml>
`
  )
}

// Premiere reads Final Cut Pro 7 XML (xmeml), a different vocabulary
// from FCPXML. Frame counts are integral. Represent NTSC via its flag.
function xmeml({ rate, frames, shots, size, mix, name }: Edit) {
  const fps = (r: Rate) =>
    `<rate><timebase>${Math.round(r.fps)}</timebase><ntsc>${r.den === 1001 ? 'TRUE' : 'FALSE'}</ntsc></rate>`
  const sample = (r: Rate, s: Size) =>
    `<samplecharacteristics>${fps(r)}<width>${s.width}</width><height>${s.height}</height><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>`
  const timing = (start: number, end: number, from: number, to: number) =>
    `<start>${start}</start><end>${end}</end><in>${from}</in><out>${to}</out>`
  const seen = new Set<string>()
  const video = shots.map(({ source, start, end, from, to, speed }, i) => {
    const { id, asset, rate: r, frames: count, url } = source
    const title = escapeXml(asset.name)
    const file = seen.has(id)
      ? `<file id="${id}"/>`
      : `<file id="${id}"><name>${title}</name><pathurl>${escapeXml(url)}</pathurl>${fps(r)}<duration>${count}</duration><media><video>${sample(r, asset)}</video></media></file>`
    seen.add(id)
    const change =
      speed === 1
        ? ''
        : `<filter><effect><name>Time Remap</name><effectid>timeremap</effectid><effectcategory>motion</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype><parameter><parameterid>speed</parameterid><name>speed</name><value>${Number((speed * 100).toFixed(7))}</value></parameter></effect></filter>`
    return `<clipitem id="clipitem-${i + 1}"><name>${title}</name><duration>${count}</duration>${fps(r)}${timing(start, end, from, to)}${file}${change}</clipitem>`
  })
  const audio =
    '<samplecharacteristics><depth>24</depth><samplerate>48000</samplerate></samplecharacteristics>'
  return (
    declaration +
    `<!DOCTYPE xmeml>
<xmeml version="5"><sequence id="sequence-1">
<name>${escapeXml(name)}</name><duration>${frames}</duration>${fps(rate)}
<media><video><format>${sample(rate, size)}</format>
<track>
${video.join('\n')}
</track></video>
<audio><format>${audio}</format><outputs><group><index>1</index><numchannels>2</numchannels><channel><index>1</index></channel><channel><index>2</index></channel></group></outputs>
<track><clipitem id="clipitem-${shots.length + 1}">
<name>mix.wav</name><duration>${frames}</duration>${fps(rate)}${timing(0, frames, 0, frames)}
<file id="mix"><name>mix.wav</name><pathurl>${escapeXml(mix)}</pathurl>${fps(rate)}<duration>${frames}</duration>
<media><audio>${audio}<channelcount>2</channelcount><layout>stereo</layout></audio></media></file>
<sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>
</clipitem></track></audio></media>
</sequence></xmeml>
`
  )
}

// Clip.1 has a single media reference. It remains readable by the
// Clip.2 upgrader and by applications with older OTIO readers.
function otio({ rate, frames, shots, size, mix, name }: Edit) {
  const time = (value: number, r = rate) => ({ OTIO_SCHEMA: 'RationalTime.1', value, rate: r.fps })
  const range = (start: number, duration: number, input = rate, output = input) => ({
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: time(start, input),
    duration: time(duration, output),
  })
  const reference = (url: string, length: number, r = rate) => ({
    OTIO_SCHEMA: 'ExternalReference.1',
    target_url: url,
    available_range: range(0, length, r),
  })
  const track = (kind: 'Audio' | 'Video', children: object[]) => ({
    OTIO_SCHEMA: 'Track.1',
    kind,
    name: kind === 'Audio' ? 'A1' : 'V1',
    children,
  })
  const video = shots.map(({ source, start, end, from, to, speed }) => ({
    OTIO_SCHEMA: 'Clip.1',
    name: source.asset.name,
    // A time warp changes playback, never the duration of an OTIO clip.
    source_range: range(from, end - start, source.rate, rate),
    media_reference: reference(source.url, source.frames, source.rate),
    metadata: { cutflow: { media: source.asset.path, source_out: to } },
    effects:
      speed === 1
        ? []
        : [{ OTIO_SCHEMA: 'LinearTimeWarp.1', effect_name: 'LinearTimeWarp', time_scalar: speed }],
  }))
  const sound = {
    OTIO_SCHEMA: 'Clip.1',
    name: 'mix.wav',
    source_range: range(0, frames),
    media_reference: reference(mix, frames),
  }
  return (
    JSON.stringify(
      {
        OTIO_SCHEMA: 'Timeline.1',
        name,
        global_start_time: time(0),
        metadata: { cutflow: { width: size.width, height: size.height } },
        tracks: {
          OTIO_SCHEMA: 'Stack.1',
          name: 'tracks',
          children: [track('Video', video), track('Audio', [sound])],
        },
      },
      null,
      2,
    ) + '\n'
  )
}
