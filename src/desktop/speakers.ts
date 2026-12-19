import { VoiceFeatures, groupVoices, profile, voiceRate, type Profile } from './voiceGroups'
import { resolve } from 'node:path'
import { validateTranscript } from '../core/transcript'
import type { Asset, Cue, Project } from '../core/types'
import { audioSpans } from './audioSpans'
import { run } from './media/runtime'
import { fileSignature } from './transcriptCache'

const rate = 8000
const ticks = 25
const samples = rate / ticks
const blockBytes = samples * 4 // 40 ms of interleaved stereo PCM16
const floor = samples * 128 ** 2 // about -48 dBFS
type Interval = { cue: Cue; start: number; end: number }
type Counts = { audible: number; left: number; right: number }

// For split-mic recordings, count sustained channel dominance instead of
// allowing a single loud syllable to outweigh the rest of a conversation.
function measure(data: Buffer, offset: number, counts: Counts) {
  let left = 0
  let right = 0
  let cross = 0
  for (let i = offset; i < offset + blockBytes; i += 4) {
    const l = data.readInt16LE(i)
    const r = data.readInt16LE(i + 2)
    left += l * l
    right += r * r
    cross += l * r
  }
  if (Math.max(left, right) < floor) return
  counts.audible++
  // Reject a mono mix copied to both channels at different gains.
  if (Math.min(left, right) > 0 && cross ** 2 >= 0.98 * left * right) return
  if (left > right * 10) counts.left++
  else if (right > left * 10) counts.right++
}

async function analyze(
  asset: Asset,
  lines: Interval[],
  signal: AbortSignal,
  mixed: boolean,
  nextName: () => string,
  across?: Profile[],
) {
  const input = ['-protocol_whitelist', 'file', '-i', resolve(asset.path)]
  if (!mixed) {
    const channels = await run(
      'ffprobe',
      ['-select_streams', 'a:0', '-show_entries', 'stream=channels', '-of', 'json', ...input],
      { signal },
    )
    if (JSON.parse(channels.toString()).streams?.[0]?.channels !== 2) return
  }
  const voices = mixed ? new VoiceFeatures() : undefined
  const bytes = mixed ? (voiceRate / ticks) * 2 : blockBytes

  // Stream the audio once and retain cumulative counts only at cue endpoints.
  // Overlapping cues and repeated shots can then share the same analysis.
  const points = new Map<number, (Counts & { voice?: Float64Array }) | undefined>()
  let first = Infinity
  let last = 0
  for (const { start, end } of lines) {
    first = Math.min(first, start)
    last = Math.max(last, end)
    points.set(start, undefined)
    points.set(end, undefined)
  }
  const counts = { audible: 0, left: 0, right: 0 }
  const snapshot = () => ({ ...counts, voice: voices?.snapshot() })
  points.set(first, snapshot())
  let tick = first
  let tail: Buffer = Buffer.alloc(0)
  await run(
    'ffmpeg',
    [
      '-ss',
      String(first / ticks),
      ...input,
      '-t',
      String((last - first) / ticks),
      '-map',
      '0:a:0',
      '-af',
      `aresample=${mixed ? voiceRate : rate}:async=1:first_pts=0,highpass=f=90`,
      '-ac',
      mixed ? '1' : '2',
      '-f',
      's16le',
      'pipe:1',
    ],
    {
      signal,
      background: true,
      data(chunk) {
        const data = tail.length ? Buffer.concat([tail, chunk]) : chunk
        let offset = 0
        while (offset + bytes <= data.length) {
          if (voices) voices.add(data, offset)
          else measure(data, offset, counts)
          offset += bytes
          tick++
          if (points.has(tick)) points.set(tick, snapshot())
        }
        tail = data.subarray(offset)
      },
    },
  )
  signal.throwIfAborted()
  const profiles = []
  for (const { cue, start, end } of lines) {
    const a = points.get(start)
    const b = points.get(end)
    if (!a || !b) continue
    if (a.voice && b.voice) {
      const item = profile(cue, start, a.voice, b.voice)
      if (item) profiles.push(item)
      continue
    }
    const audible = b.audible - a.audible
    const left = b.left - a.left
    const right = b.right - a.right
    if (audible < 4) continue
    if (left >= 0.85 * audible && right < 3) cue.speaker = '左声道'
    if (right >= 0.85 * audible && left < 3) cue.speaker = '右声道'
  }
  if (across) across.push(...profiles)
  else if (mixed) groupVoices(profiles, nextName)
}

/** Assign only unlabelled lines wholly within one continuous source recording. */
export async function identifySpeakers(
  p: Project,
  signal: AbortSignal,
  mode: 'stereo' | 'mixed' | 'cross' = 'stereo',
): Promise<Cue[]> {
  signal.throwIfAborted()
  if (mode !== 'stereo' && mode !== 'mixed' && mode !== 'cross') throw Error('未知的说话人分析方式')
  if (!p.transcript?.length) throw Error('请先转录或导入逐字稿')
  const { runs } = audioSpans(p)
  validateTranscript(p.transcript, runs.at(-1)?.end ?? 0)
  const result = p.transcript.map((cue) => ({ ...cue }))
  const across = mode === 'cross' ? ([] as Profile[]) : undefined
  // A cross-source result carries temporary cluster labels, never names.
  // They are reviewed in the renderer before anything goes into the edit.
  if (across) for (const c of result) delete c.speaker
  const taken = new Set(result.map((c) => c.speaker))
  let speaker = 0
  const nextName = () => {
    let name
    do name = '说话人 ' + ++speaker
    while (taken.has(name))
    return name
  }
  const byAsset = new Map<Asset, Interval[]>()
  let i = 0
  for (const cue of result.filter((c) => !c.speaker).sort((a, b) => a.start - b.start)) {
    while (i < runs.length && cue.start >= runs[i].end - 1e-8) i++
    const run = runs[i]
    if (!run?.asset.hasAudio || cue.end > run.end + 1e-8) continue
    const start = Math.ceil((run.in + cue.start - run.start - 1e-8) * ticks)
    const end = Math.floor((run.in + cue.end - run.start + 1e-8) * ticks)
    if (end - start < 4) continue
    const lines = byAsset.get(run.asset) ?? []
    lines.push({ cue, start, end })
    byAsset.set(run.asset, lines)
  }
  for (const [asset, lines] of byAsset) {
    const source = await fileSignature(asset.path)
    try {
      await analyze(asset, lines, signal, mode !== 'stereo', nextName, across)
    } catch {
      signal.throwIfAborted()
      throw Error('无法分析人声，请检查原片和 FFmpeg 配置')
    }
    if (!source || JSON.stringify(source) !== JSON.stringify(await fileSignature(asset.path)))
      throw Error('分析期间素材发生变化，请重新关联原片')
  }
  signal.throwIfAborted()
  if (across) {
    const centers: { vector: number[]; count: number; label: string }[] = []
    const unusable = new Set<Cue>()
    const sorted = [...result].sort((a, b) => a.start - b.start)
    let active: Cue | undefined
    for (const line of sorted) {
      if (active && active.end > line.start) {
        unusable.add(active)
        unusable.add(line)
      }
      if (!active || active.end < line.end) active = line
    }
    for (const { cue, vector } of across) {
      if (unusable.has(cue)) continue
      const [best, next] = centers
        .map((g) => ({ g, d: Math.hypot(...vector.map((v, i) => v - g.vector[i])) }))
        .sort((a, b) => a.d - b.d)
      if (!best || best.d >= 4.5) {
        if (centers.length >= 32) continue
        const label = String(centers.length + 1)
        centers.push({ vector: vector.slice(), count: 1, label })
        cue.speaker = label
      } else if (best.d <= 2.2 && (!next || next.d - best.d >= 1.5)) {
        const g = best.g
        cue.speaker = g.label
        g.count++
        g.vector = g.vector.map((v, i) => v + (vector[i] - v) / g.count)
      }
    }
  }
  return result
}
