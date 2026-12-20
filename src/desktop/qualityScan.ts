import { createHash } from 'node:crypto'
import { lstat, stat } from 'node:fs/promises'
import {
  qualityThresholds as limits,
  maxIssuesPerKind,
  type QualityIssue,
  type QualityReport,
  type ScanKind,
} from '../core/quality'
import { input, lines, run } from './media/runtime'
import { mediaFacts } from './skills/mediaFacts'
import { stillFormat } from './stills'

// Queued movies are published by hard link. Dropping the staging link
// changes ctime but leaves the reviewed frames and confirmation key intact.
export async function qualityVersion(path: string) {
  const info = await lstat(path, { bigint: true }).catch(() => undefined)
  if (!info?.isFile() || !info.size) return
  return createHash('sha256').update([info.dev, info.ino, info.size, info.mtimeNs].join(':')).digest('hex')
}

type Interval = Exclude<ScanKind, 'peak'>

function collect(duration: number, sampleRate: number, samples: number) {
  const issues: QualityIssue[] = []
  const counts = { black: 0, freeze: 0, silence: 0, peak: 0 }
  const open: Partial<Record<Interval, number>> = {}
  let truncated = false
  let black: QualityIssue | undefined
  let peak: QualityIssue | undefined
  let frameTime = 0
  let measured = false
  function add(item: QualityIssue) {
    if (counts[item.kind]++ < maxIssuesPerKind) issues.push(item)
    else truncated = true
  }

  function close(kind: Interval, end: number) {
    const start = open[kind]
    delete open[kind]
    if (start === undefined || end - start < limits[kind] - 1e-6) return
    const item = { kind, start, end }
    if (kind === 'black') black = item
    // A black screen is normally motionless. Confirming a deliberate black
    // interval must not leave a duplicate freeze for the same frames.
    if (
      kind === 'freeze' &&
      ((open.black !== undefined && open.black <= start) ||
        (black && black.start <= start && black.end >= end))
    )
      return
    add(item)
  }

  function level(db: number) {
    measured = true
    if (!Number.isFinite(db) || db < limits.peak) return
    const start = Math.max(0, frameTime)
    const end = Math.min(duration, Math.round((frameTime + samples / sampleRate) * 1e6) / 1e6)
    if (end <= start) return
    if (peak && start <= peak.end + 1 / sampleRate) {
      peak.end = Math.max(peak.end, end)
      peak.peakDb = Math.max(peak.peakDb!, db)
    } else {
      peak = { kind: 'peak', start, end, peakDb: db }
      add(peak)
    }
  }

  function log(line: string) {
    // Only consume anchored filter messages. Filenames, tags and FFmpeg's
    // end-of-stream summaries may also contain these keywords.
    const video =
      /^\[(?:Parsed_)?metadata[^\]]*\]\s+lavfi\.(?:freezedetect\.)?(black|freeze)_(start|end)=([\d.eE+-]+)$/.exec(
        line,
      )
    const event =
      video ?? /^\[(?:Parsed_)?silencedetect[^\]]*\]\s+(silence)_(start|end):\s*([\d.eE+-]+)/.exec(line)
    if (event) {
      const kind = event[1] as Interval
      const time = Number(event[3])
      if (!Number.isFinite(time)) return
      if (event[2] === 'start') open[kind] = Math.max(0, time)
      else close(kind, Math.min(time, duration))
      return
    }
    const metadata = /^\[(?:Parsed_)?ametadata[^\]]*\]\s+(.*)/.exec(line)?.[1]
    if (!metadata) return
    const frame = /^frame:\s*\d+\s+pts:\s*(-?\d+)/.exec(metadata)
    if (frame) frameTime = Number(frame[1]) / 1e6
    const db = /^lavfi\.astats\.Overall\.Peak_level=(-inf|[\d.eE+-]+)$/.exec(metadata)
    if (db) level(Number(db[1]))
  }

  function finish(): QualityReport {
    if (sampleRate && !measured) throw Error('音轨峰值分析未返回数据')
    // Final black and freeze intervals lack end metadata. Close at the
    // exclusive end of the movie, including the last frame's display time.
    close('black', duration)
    close('freeze', duration)
    close('silence', duration)
    issues.sort((a, b) => a.start - b.start || a.end - b.end || a.kind.localeCompare(b.kind))
    return { duration, hasAudio: sampleRate > 0, issues, ...(truncated ? { truncated: true } : {}) }
  }
  return { log, finish }
}

/** Scan the first real video and first audio stream together, without writing files. */
export async function scanQuality(
  file: string,
  signal: AbortSignal,
  progress?: (v: number) => void,
): Promise<QualityReport> {
  signal.throwIfAborted()
  if (!(await stat(file)).isFile() || stillFormat(file) || /\.gif$/i.test(file))
    throw Error('请选择本地视频成片')
  const facts = await mediaFacts(file, signal)
  const video = facts.streams.find((t) => t.codec_type === 'video' && !t.disposition?.attached_pic)
  const audio = facts.streams.find((t) => t.codec_type === 'audio')
  if (!video || video.codec_name === 'gif') throw Error('成片缺少视频轨道')
  const duration = Number(video.duration) || Number(facts.format.duration)
  if (!Number.isFinite(duration) || duration <= 0) throw Error('无法读取成片时长')
  const rate = audio ? Number(audio.sample_rate) : 0
  if (audio && (!Number.isSafeInteger(rate) || rate < 10 || rate > 1_000_000)) throw Error('音频采样率无效')
  const samples = Math.round(rate / 10)
  const collector = collect(duration, rate, samples)
  const vf = [
    "scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=area",
    'metadata=mode=delete',
    'blackdetect=d=' + limits.black + ':pic_th=0.98:pix_th=0.10',
    // Trigger early, then test the full interval in close() so a trailing
    // freeze lasting exactly two seconds does not lose its last frame.
    'freezedetect=n=-60dB:d=' + limits.freeze / 2,
    'metadata=mode=print',
  ]
  // Keep native samples and all channels. Measure the highest sample per
  // 100 ms window without downmixing, resampling or padding the final block.
  const af = [
    'silencedetect=n=' + limits.silenceDb + 'dB:d=' + limits.silence,
    'asetnsamples=n=' + samples + ':p=0',
    'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level',
    'asettb=1/1000000',
    'ametadata=mode=print:key=lavfi.astats.Overall.Peak_level',
  ]
  let last = 0
  progress?.(0)
  await run(
    'ffmpeg',
    [
      '-xerror',
      '-abort_on',
      'empty_output_stream',
      '-threads',
      '2',
      ...input(file),
      '-filter_threads',
      '1',
      '-map',
      '0:V:0',
      '-vf',
      vf.join(','),
      ...(audio ? ['-map', '0:a:0', '-af', af.join(',')] : []),
      '-threads',
      '1',
      '-progress',
      'pipe:1',
      '-f',
      'null',
      '-',
    ],
    {
      signal,
      background: true,
      log: collector.log,
      data: lines((line) => {
        if (!line.startsWith('out_time_us=')) return
        const value = Math.min(0.99, Number(line.slice(12)) / 1e6 / duration)
        if (value > last) {
          last = value
          progress?.(value)
        }
      }),
    },
  )
  signal.throwIfAborted()
  const report = collector.finish()
  progress?.(1)
  return report
}
