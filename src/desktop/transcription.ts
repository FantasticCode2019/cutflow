import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseSrt, validateTranscript } from '../core/transcript'
import type { Asset, Cue, Project } from '../core/types'
import { env, post, simplified } from './intelligence'
import { binary } from './media'

type Language = 'auto' | 'zh' | 'en'
type Segment = Pick<Cue, 'start' | 'end' | 'text'>
// A 5-minute mono PCM16 chunk is 9.6 MB. Keep one chunk on disk at a time.
const chunkSeconds = 300

// Keep only text and asset-relative timestamps in this process. Serializing
// also bounds retained string data and keeps mutable cue objects out of cache.
export class TranscriptChunks {
  private readonly entries = new Map<string, string>()
  private chars = 0
  constructor(
    private readonly limit = 96,
    private readonly maxChars = 4 * 1024 * 1024,
  ) {}

  get(key: string): Segment[] | undefined {
    const value = this.entries.get(key)
    if (value === undefined) return
    this.entries.delete(key)
    this.entries.set(key, value)
    return JSON.parse(value)
  }

  set(key: string, parts: Segment[]) {
    const value = JSON.stringify(parts)
    const prior = this.entries.get(key)
    if (prior !== undefined) {
      this.chars -= key.length + prior.length
      this.entries.delete(key)
    }
    if (key.length + value.length > this.maxChars || this.limit <= 0) return
    this.entries.set(key, value)
    this.chars += key.length + value.length
    while (this.entries.size > this.limit || this.chars > this.maxChars) {
      const [old, entry] = this.entries.entries().next().value!
      this.entries.delete(old)
      this.chars -= old.length + entry.length
    }
  }
}
const completed = new TranscriptChunks()

// IDs survive a project reload. Also detect replacement or edits at the
// same path without hashing a multi-gigabyte movie before each retry.
async function signature(file: string) {
  const path = resolve(file)
  const info = await stat(path, { bigint: true }).catch(() => undefined)
  return info?.isFile()
    ? [path, ...[info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String)]
    : null
}

// Wait for stdio to close even on cancellation so Windows can release temporary files.
async function run(
  command: string,
  args: string[],
  signal: AbortSignal,
  message: string,
  onPercent?: (value: number) => void,
): Promise<string> {
  signal.throwIfAborted()
  const timeout = AbortSignal.timeout(15 * 60_000)
  const stop = AbortSignal.any([signal, timeout])
  return new Promise((accept, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    const kill = () => child.kill('SIGKILL')
    stop.addEventListener('abort', kill, { once: true })
    let log = ''
    let percent = 0
    child.stderr.on('data', (data: Buffer) => {
      log = (log + data.toString()).slice(-4096)
      if (!onPercent || stop.aborted) return
      for (const match of log.matchAll(/progress\s*=\s*(\d+)%/gi)) {
        const next = Number(match[1])
        if (next <= percent || next > 100) continue
        percent = next
        onPercent(percent)
      }
    })
    child.once('error', () => reject(new Error(message)))
    child.once('close', (code) => {
      stop.removeEventListener('abort', kill)
      if (signal.aborted) reject(signal.reason)
      else if (timeout.aborted) reject(new Error('转录超时，请检查语音模型或设备性能'))
      else if (code !== 0) reject(new Error(message))
      else accept(log)
    })
  })
}

async function extract(asset: Asset, offset: number, duration: number, wav: string, signal: AbortSignal) {
  // Preserve delayed audio at the start of each window. Do not copy source metadata into uploads.
  const log = await run(
    binary('ffmpeg'),
    [
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-y',
      '-ss',
      String(offset),
      '-protocol_whitelist',
      'file',
      '-i',
      resolve(asset.path),
      '-t',
      duration.toFixed(6),
      '-map',
      '0:a:0',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-af',
      'aresample=16000:async=1:first_pts=0,volumedetect',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      '-bitexact',
      wav,
    ],
    signal,
    '提取音轨失败，请检查素材和 FFmpeg 配置',
  )
  const peak = log.match(/max_volume:\s*(-?[\d.]+) dB/)
  if (peak && Number(peak[1]) < -70) return false
  return (await stat(wav)).size > 44
}

async function local(
  wav: string,
  cli: string,
  model: string,
  language: Language,
  signal: AbortSignal,
  onPercent: (value: number) => void,
) {
  const file = wav + '.srt'
  await rm(file, { force: true })
  const failure = '本地转录失败，请检查 whisper-cli 和多语言模型路径'
  await run(
    cli,
    [
      '-m',
      model,
      '-l',
      language,
      '-f',
      wav,
      '-osrt',
      '-pp',
      '-of',
      wav,
      '-mc',
      '0',
      '-ml',
      language === 'en' ? '42' : '20',
      ...(language === 'zh' ? [] : ['-sow']),
    ],
    signal,
    failure,
    onPercent,
  )
  const srt = await readFile(file, 'utf8').catch(() => {
    throw new Error(failure)
  })
  return srt.trim() ? parseSrt(srt) : []
}

async function remote(wav: string, language: Language, signal: AbortSignal): Promise<Segment[]> {
  const data = await readFile(wav, { signal })
  const body = new FormData()
  body.set('file', new Blob([data], { type: 'audio/wav' }), 'audio.wav')
  body.set('model', env('ASR_MODEL') || 'whisper-1')
  if (language !== 'auto') body.set('language', language)
  body.set('response_format', 'verbose_json')
  body.set('timestamp_granularities[]', 'segment')
  signal.throwIfAborted()
  const response = await post('ASR', body, signal, 10 * 60_000)
  if (!Array.isArray(response?.segments)) {
    throw new Error('转录服务未返回时间戳，请使用支持 verbose_json 分段时间戳的模型')
  }
  return response.segments.map((entry: Segment) => {
    if (!Number.isFinite(entry?.start) || !Number.isFinite(entry?.end) || typeof entry?.text !== 'string') {
      throw new Error('转录服务返回的片段时间或文本无效')
    }
    return { start: entry.start, end: entry.end, text: entry.text }
  })
}

export async function transcribeTimeline(
  project: Project,
  language: Language,
  signal: AbortSignal,
  onProgress: (value: string) => void,
): Promise<Cue[]> {
  signal.throwIfAborted()
  if (!['auto', 'zh', 'en'].includes(language)) throw new Error('请选择有效的转录语言')
  if (!project.sequence.length) throw new Error('请先添加视频到时间线')
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]))
  const sequence = project.sequence.map((id) => {
    const asset = assets.get(id)
    if (!asset || asset.kind !== 'video' || !Number.isFinite(asset.duration) || asset.duration <= 0)
      throw new Error('视频素材缺失或时长无效，请重新导入')
    return asset
  })
  const unique = new Set(sequence.filter((asset) => asset.hasAudio))
  if (!unique.size) throw new Error('时间线中的视频没有音轨')
  const model = env('WHISPER_MODEL')
  if (!model && !env('ASR_URL')) throw new Error('请先配置本地 Whisper 模型或语音识别服务')
  const cli = env('WHISPER_BIN') || 'whisper-cli'
  const localIdentity = model ? [language, model, await signature(model), cli, await signature(cli)] : null

  const total = [...unique].reduce((n, asset) => n + Math.ceil(asset.duration / chunkSeconds), 0)
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-transcript-'))
  const wav = join(dir, 'audio.wav')
  const byAsset = new Map<Asset, Segment[]>()
  let step = 0
  try {
    for (const asset of unique) {
      signal.throwIfAborted()
      const source = localIdentity && (await signature(asset.path))
      const parts: Segment[] = []
      for (let offset = 0; offset < asset.duration; offset += chunkSeconds) {
        signal.throwIfAborted()
        const duration = Math.min(chunkSeconds, asset.duration - offset)
        const progress = ++step + ' / ' + total
        const key = source ? JSON.stringify([localIdentity, asset.id, source, offset, duration]) : null
        const hit = key ? completed.get(key) : undefined
        if (hit) {
          onProgress('复用本地转录 · ' + progress)
          signal.throwIfAborted()
          for (const segment of hit) parts.push(segment)
          continue
        }
        onProgress('正在提取音轨 · ' + progress)
        if (!(await extract(asset, offset, duration, wav, signal))) {
          signal.throwIfAborted()
          if (key) completed.set(key, [])
          continue
        }
        onProgress((model ? '本地转录' : '服务转录') + ' · ' + progress)
        const segments = model
          ? await local(wav, cli, model, language, signal, (n) =>
              onProgress(`本地转录 · ${progress} · ${n}%`),
            )
          : await remote(wav, language, signal)
        signal.throwIfAborted()
        const before = parts.length
        for (const part of segments) {
          const text = language === 'zh' ? simplified(part.text.trim()) : part.text.trim()
          const start = Math.max(0, part.start)
          const end = Math.min(part.end, duration)
          if (!text || end - start <= 1e-8 || /^\[(?:blank_audio|silence|no speech)\]$/i.test(text)) continue
          parts.push({ start: offset + start, end: offset + end, text })
        }
        if (key) completed.set(key, parts.slice(before))
      }
      byAsset.set(
        asset,
        parts.sort((a, b) => a.start - b.start),
      )
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }

  // Each occurrence gets independent source anchors and fresh cue IDs.
  signal.throwIfAborted()
  const cues: Cue[] = []
  let anchor = 0
  for (const asset of sequence) {
    for (const { start, end, text } of byAsset.get(asset) ?? []) {
      cues.push({ id: randomUUID(), start: anchor + start, end: anchor + end, text })
    }
    anchor += asset.duration
  }
  if (!cues.length) throw new Error('没有识别到语音，请检查视频音轨或切换语言')
  validateTranscript(cues, anchor)
  return cues
}
