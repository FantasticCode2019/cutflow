import { frameClock } from '../core/encoding'
import type { Project, Timeline } from '../core/types'
import { visibleShots } from './handoffTimeline'

// Limit the dialect to conventional 3-digit events, 8-character reel IDs
// and NDF timecodes. Each edit has one source and one record clock.
const rates = [23.976, 24, 25, 29.97, 30]
const two = (n: number) => String(n).padStart(2, '0')
function timecode(frame: number, nominal: number) {
  const seconds = Math.floor(frame / nominal)
  if (!Number.isSafeInteger(frame) || frame < 0 || seconds >= 24 * 3600)
    throw Error('EDL 源或成片时码超出 00 至 23 小时范围，请拆分工程')
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, frame % nominal]
    .map(two)
    .join(':')
}

function events(p: Project, t: Timeline) {
  const rate = t.fps ?? p.fps ?? 30
  if (!rates.includes(rate)) throw Error('EDL 支持 23.976、24、25、29.97 和 30 fps，请调整工程帧率')
  const nominal = Math.round(rate)
  const clock = frameClock(rate)
  const tc = (n: number) => timecode(n, nominal)
  const sources = new Map(p.assets.map((a) => [a.id, a]))
  const cuts = []
  for (const { c, from, to, start, end } of visibleShots(t, clock)) {
    if (cuts.length >= 999) throw Error('EDL 最多交接 999 个可见镜头，请拆分工程')
    const asset = sources.get(c.assetId)
    if (!asset || asset.kind !== 'video' || asset.offline) throw Error('EDL 主轨素材缺失，请先重新关联')
    if (!Number.isFinite(c.speed) || c.speed <= 0) throw Error('EDL 仅支持正向变速')
    const input = clock.frame(c.in + (from - c.start) * c.speed)
    // Quantize only once after trimming the transition. Equal-speed edits
    // must have equal source and record lengths even at half-frame cuts.
    const length =
      c.speed === 1 ? end - start : Math.max(1, clock.frame(c.in + (to - c.start) * c.speed) - input)
    const available = Math.max(1, clock.frame(asset.duration))
    if (length > available) throw Error('EDL 镜头长度超过原片可用帧数，请改用通用镜头包')
    const first = Math.max(0, Math.min(input, available - length))
    cuts.push({
      asset,
      sourceIn: tc(first),
      sourceOut: tc(first + length),
      recordIn: tc(start),
      recordOut: tc(end),
      speed: c.speed === 1 ? undefined : (c.speed * clock.fps).toFixed(1),
      end,
    })
  }
  if (!cuts.length || cuts.at(-1)?.end !== clock.frame(t.duration)) throw Error('EDL 时间线缺少有效视频帧')
  return cuts
}

export function edlReview(p: Project, t: Timeline): { warnings: string[]; blockers: string[] } {
  const rate = t.fps ?? p.fps ?? 30
  const warnings = [
    'EDL 只写主视频轨。导入时选择 ' +
      rate +
      ' fps 非丢帧，并用 media 文件名重连。源时码从文件零点计算，不读取嵌入时码。',
    '音频请使用独立 WAV。缩放、贴纸、特效、调色和字幕不写入 EDL，请参考合成画面和字幕文件。',
  ]
  const blockers: string[] = []
  if (t.transitions?.length) warnings.push('交叠转场按中点硬切，保留成片总时长。')
  if (t.clips.some((c) => c.speed !== 1))
    warnings.push('变速按 M2 写入，播放帧率保留一位小数。请核对入出点、变速和同步。')
  try {
    const shots = events(p, t)
    if (shots.length < t.clips.length) warnings.push('不足一帧且未占用画面或被转场完全遮挡的片段已跳过。')
    if (shots.some(({ asset }) => asset.still || asset.gif))
      warnings.push('静图时长与 GIF 循环播放需在目标软件重建。')
    if (shots.some(({ asset }) => Math.abs(asset.fps - rate) > 0.001))
      warnings.push('混合帧率的源时码按工程帧率换算，建议先转为同帧率再重连。')
  } catch (e) {
    blockers.push((e as Error).message)
  }
  return { warnings, blockers }
}

export function writeEdl(p: Project, t: Timeline): string {
  const lines = ['TITLE: CUTFLOW', 'FCM: NON-DROP FRAME', '']
  for (const [i, s] of events(p, t).entries()) {
    // Generated filenames keep reel IDs stable even for duplicate source
    // names and avoid embedding private paths or control characters.
    const match = /^media\/(\d{4,7})\.[a-z0-9]{1,8}$/i.exec(s.asset.path)
    if (!match) throw Error('EDL 需要交接包内的编号素材')
    const reel = 'R' + match[1].padStart(7, '0')
    const n = String(i + 1).padStart(3, '0')
    lines.push(
      n + '  ' + reel + ' V     C        ' + [s.sourceIn, s.sourceOut, s.recordIn, s.recordOut].join(' '),
    )
    if (s.speed) lines.push('M2   ' + reel + '   ' + s.speed + '   ' + s.sourceIn)
    lines.push('* FROM CLIP NAME:  ' + s.asset.path.slice(6), '* FROM CLIP: ' + s.asset.path, '')
  }
  return lines.join('\r\n')
}
