import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseSrt, speakerName, validateTranscript } from '../core/transcript'
import { isTranscriptionScope, type TranscriptionScope } from '../core/transcriptionScope'
import { compile } from '../core/timeline'
import type { SourceSpan } from '../core/sequence'
import { timeWords, validTiming } from '../core/wordTiming'
import type { Asset, Cue, Project, SourceRange, WordTiming } from '../core/types'
import { audioSpans, projectAudio } from './audioSpans'
import { endpoint, env, post, simplified } from './intelligence'
import { binary } from './media/runtime'
import { waitForClose } from './childProcesses'
import { AnalysisCache, clearAnalysisCache, executableSignature, fileSignature } from './transcriptCache'

type Language = 'auto' | 'zh' | 'en' | 'translate-en'
type Segment = Pick<Cue, 'start' | 'end' | 'text' | 'speaker' | 'words'>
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
let completed = new TranscriptChunks()

export function clearTranscriptCache(dir: string): Promise<void> {
  // In-flight work may retain the old instance but cannot fill the new one.
  completed = new TranscriptChunks()
  return clearAnalysisCache(dir)
}

// Use each shot's own presentation clock. Both sides of an overlapping
// transition can be audible at the same time, with different source speeds.
function retainedAudio(project: Project, scope: TranscriptionScope) {
  const t = compile(project)
  const { start, end } = scope.scope === 'selection' ? scope : { start: 0, end: t.duration }
  if (end > t.duration + 1e-8) throw Error('转录选区超出成片时长，请重新选择')
  const files = new Map(project.assets.map((a) => [a.id, a]))
  const runs: SourceSpan[] = []
  const assets = new Set<Asset>()
  let previousEnd = 0
  for (const c of t.clips) {
    const asset = files.get(c.assetId)!
    if (!asset.hasAudio || c.volume <= 0) continue
    const left = Math.max(c.start, start)
    const right = Math.min(c.end, end)
    if (right - left <= 1e-8) continue
    const lead = (left - c.start) * c.speed
    const tail = (c.end - right) * c.speed
    const span = {
      asset,
      in: c.in + lead,
      out: c.out - tail,
      start: c.sourceStart + lead,
      end: c.sourceEnd - tail,
    }
    const prev = runs.at(-1)
    if (
      prev?.asset === asset &&
      Math.abs(previousEnd - left) < 1e-8 &&
      Math.abs(prev.end - span.start) < 1e-8 &&
      Math.abs(prev.out - span.in) < 1e-8
    ) {
      prev.end = span.end
      prev.out = span.out
    } else runs.push(span)
    previousEnd = right
    assets.add(asset)
  }
  if (!runs.length) throw Error('转录范围内没有可用的主轨原声，请检查音量和选区')
  return { runs, assets }
}

// Each retained file sample is submitted at most once. For partial repeats
// also split at occurrence edges: text from a longer occurrence must never
// be attributed to the shorter one when projecting the results back.
function spansForAnalysis(
  { assets, runs }: ReturnType<typeof audioSpans>,
  restricted: boolean,
  scoped: boolean,
) {
  const targets = new Map<Asset, SourceRange[]>()
  for (const asset of assets) targets.set(asset, restricted ? [] : [{ in: 0, out: asset.duration }])
  if (restricted) {
    const edges = new Map<Asset, Set<number>>()
    for (const run of [...runs].sort((a, b) => a.in - b.in)) {
      const ranges = targets.get(run.asset)
      if (!ranges) continue
      if (scoped) {
        const points = edges.get(run.asset) ?? new Set<number>()
        points.add(run.in).add(run.out)
        edges.set(run.asset, points)
      }
      const prev = ranges.at(-1)
      if (prev && run.in <= prev.out + 1e-8) prev.out = Math.max(prev.out, run.out)
      else ranges.push({ in: run.in, out: run.out })
    }
    for (const [asset, points] of edges) {
      const ordered = [...points].sort((a, b) => a - b)
      const slices: SourceRange[] = []
      let i = 0
      for (const range of targets.get(asset)!) {
        let from = range.in
        while (i < ordered.length && ordered[i] <= range.out) {
          const to = ordered[i++]
          if (to - from > 1e-8) {
            slices.push({ in: from, out: to })
            from = to
          }
        }
      }
      targets.set(asset, slices)
    }
  }
  return targets
}

function* windows(ranges: SourceRange[]) {
  for (const range of ranges) {
    let start = range.in
    while (start < range.out) {
      const end = Math.min(range.out, (Math.floor(start / chunkSeconds) + 1) * chunkSeconds)
      yield { start, end }
      start = end
    }
  }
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
  const unsupported = new AbortController()
  const stop = AbortSignal.any([signal, timeout, unsupported.signal])
  const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  const closed = waitForClose(child, stop)
  let log = ''
  let percent = 0
  child.stderr.on('data', (data: Buffer) => {
    if (stop.aborted) return
    log = (log + data.toString()).slice(-4096)
    // whisper-cli otherwise continues in English transcription mode.
    if (args.includes('-tr') && /model is not multilingual/i.test(log)) {
      unsupported.abort(new Error('原声译英需要本地 Whisper 多语言模型'))
      return
    }
    if (!onPercent) return
    for (const match of log.matchAll(/progress\s*=\s*(\d+)%/gi)) {
      if (stop.aborted) return
      const next = Number(match[1])
      if (next <= percent || next > 100) continue
      percent = next
      onPercent(percent)
    }
  })
  const code = await closed.catch(() => {
    signal.throwIfAborted()
    unsupported.signal.throwIfAborted()
    if (timeout.aborted) throw new Error('转录超时，请检查语音模型或设备性能')
    throw new Error(message)
  })
  if (code !== 0) throw new Error(message)
  return log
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
      // Trim before resampling so the filter cannot read neighbouring
      // samples past the approved end of the window.
      'atrim=start=0:end=' + duration.toFixed(6) + ',aresample=16000:async=1:first_pts=0,volumedetect',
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
  const details = wav + '.json'
  await rm(details, { force: true })
  const translate = language === 'translate-en'
  const failure = (translate ? '原声译英' : '本地转录') + '失败，请检查 whisper-cli 和多语言模型路径'
  await run(
    cli,
    [
      '-m',
      model,
      ...(translate ? ['-tr', '-l', 'auto'] : ['-l', language]),
      '-f',
      wav,
      '-osrt',
      ...(!translate ? ['-ojf'] : []),
      '-pp',
      '-of',
      wav,
      '-mc',
      '0',
      '-ml',
      translate || language === 'en' ? '42' : '20',
      ...(language === 'zh' ? [] : ['-sow']),
    ],
    signal,
    failure,
    onPercent,
  )
  const srt = await readFile(file, 'utf8').catch(() => {
    throw new Error(failure)
  })
  const lines = srt.trim() ? parseSrt(srt) : []
  if (!translate) {
    const parsed = await readFile(details, 'utf8')
      .then((raw) => JSON.parse(raw))
      .catch(() => null)
    for (const [i, line] of lines.entries()) {
      const tokens = parsed?.transcription?.[i]?.tokens
      if (!Array.isArray(tokens)) continue
      const words = timeWords(
        line.text,
        line.start,
        line.end,
        tokens.map((t) => ({ text: t?.text, start: t?.offsets?.from / 1000, end: t?.offsets?.to / 1000 })),
      )
      if (words) line.words = words
    }
  }
  return lines
}

async function remote(
  wav: string,
  language: Language,
  signal: AbortSignal,
  target: string,
): Promise<Segment[]> {
  const data = await readFile(wav, { signal })
  const body = new FormData()
  body.set('file', new Blob([data], { type: 'audio/wav' }), 'audio.wav')
  body.set('model', env('ASR_MODEL') || 'whisper-1')
  if (language !== 'auto') body.set('language', language)
  body.set('response_format', 'verbose_json')
  body.set('timestamp_granularities[]', 'segment')
  body.append('timestamp_granularities[]', 'word')
  signal.throwIfAborted()
  if (endpoint('ASR').href !== target || env('WHISPER_MODEL')) throw Error('识别服务已更改，请重新授权')
  const response = await post('ASR', body, signal, 10 * 60_000)
  if (!Array.isArray(response?.segments)) {
    throw new Error('转录服务未返回时间戳，请使用支持 verbose_json 分段时间戳的模型')
  }
  const all = Array.isArray(response.words) ? response.words : []
  return response.segments.map(
    (entry: Omit<Segment, 'speaker' | 'words'> & { speaker?: unknown; words?: unknown }) => {
      if (!Number.isFinite(entry?.start) || !Number.isFinite(entry?.end) || typeof entry?.text !== 'string') {
        throw new Error('转录服务返回的片段时间或文本无效')
      }
      const speaker = speakerName(Number.isSafeInteger(entry.speaker) ? String(entry.speaker) : entry.speaker)
      const candidates = Array.isArray(entry.words)
        ? entry.words
        : all.filter((w: WordTiming) => w?.start >= entry.start - 0.05 && w?.end <= entry.end + 0.05)
      const words = timeWords(
        entry.text,
        entry.start,
        entry.end,
        candidates.map((w: WordTiming & { word?: string }) => ({
          text: w?.word ?? w?.text,
          start: w?.start,
          end: w?.end,
        })),
      )
      return {
        start: entry.start,
        end: entry.end,
        text: entry.text,
        ...(speaker && { speaker }),
        ...(words && { words }),
      }
    },
  )
}

export async function transcribeTimeline(
  project: Project,
  language: Language,
  signal: AbortSignal,
  onProgress: (value: string) => void,
  cacheDir?: string,
  scope?: TranscriptionScope,
  authorize?: (detail: string) => boolean | Promise<boolean>,
): Promise<Cue[]> {
  signal.throwIfAborted()
  if (!['auto', 'zh', 'en', 'translate-en'].includes(language)) throw new Error('请选择有效的转录语言')
  if (!project.sequence.length) throw new Error('请先添加视频到时间线')
  if (scope !== undefined && !isTranscriptionScope(scope)) throw Error('无效的转录范围')
  const original = audioSpans(project)
  if (!original.assets.size) throw new Error('时间线中的视频没有音轨')
  const model = env('WHISPER_MODEL')
  const translate = language === 'translate-en'
  if (translate && !model) throw new Error('原声译英需要本地 Whisper 多语言模型')
  if (!model && !env('ASR_URL')) throw new Error('请先配置本地 Whisper 模型或语音识别服务')
  if (!model) scope ??= { scope: 'output' }
  const scoped = !!scope && scope.scope !== 'full'
  const spans = scope && scoped ? retainedAudio(project, scope) : original
  const task = translate ? '原声译英' : model ? '本地转录' : '服务转录'
  const cli = env('WHISPER_BIN') || 'whisper-cli'
  const disk = model && cacheDir ? new AnalysisCache(cacheDir, 'whisper') : undefined
  const memory = completed
  const recognizer = async () => {
    if (!model) return null
    const weights = await fileSignature(model)
    const command = disk ? await executableSignature(cli) : await fileSignature(cli)
    if (disk && (!weights || !command)) return null
    // Keep translation distinct from both auto-detected and English transcription.
    return ['word-times-v1', language, model, weights, cli, command]
  }
  const localIdentity = await recognizer()
  const targets = spansForAnalysis(spans, scoped || (!scope && !!disk), scoped)
  let total = 0
  let seconds = 0
  for (const ranges of targets.values())
    for (const range of ranges) {
      total += Math.ceil(range.out / chunkSeconds) - Math.floor(range.in / chunkSeconds)
      seconds += range.out - range.in
    }
  const target = model ? undefined : endpoint('ASR')
  if (target && scope) {
    const range =
      scope.scope === 'selection'
        ? '仅成片选区 ' + scope.start + ' 至 ' + scope.end + ' 秒'
        : scope.scope === 'output'
          ? '仅成片'
          : '引用原片整轨，包含入点前、出点后和已剪掉、静音的片段'
    const detail =
      range +
      '，预计向 ' +
      target.origin +
      ' 发送约 ' +
      seconds.toFixed(3) +
      ' 秒原速音频（去重后，最多 ' +
      total +
      ' 段）。' +
      (scoped ? '只提取未静音的主轨原声。' : '') +
      '不含画面、配乐、分离音轨或文件名。'
    if (!authorize || !(await authorize(detail))) throw Error('已取消转录，未授权发送音频')
    signal.throwIfAborted()
  }
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-transcript-'))
  const wav = join(dir, 'audio.wav')
  const byAsset = new Map<Asset, Segment[]>()
  let step = 0
  try {
    for (const [asset, ranges] of targets) {
      signal.throwIfAborted()
      const source = localIdentity && (await fileSignature(asset.path))
      const identity = source && JSON.stringify([localIdentity, source, disk ? asset.fingerprint : asset.id])
      const verify = async () => {
        signal.throwIfAborted()
        if (disk && identity) {
          const current = [await recognizer(), await fileSignature(asset.path), asset.fingerprint]
          signal.throwIfAborted()
          if (identity !== JSON.stringify(current)) throw Error('素材或本地转录配置已变化，请重新识别')
        }
      }
      const parts: Segment[] = []
      for (const { start: offset, end: until } of windows(ranges)) {
        signal.throwIfAborted()
        const duration = until - offset
        const progress = ++step + ' / ' + total
        const key = identity && JSON.stringify([identity, offset, until])
        const hit = key ? (disk ? await disk.get(identity, offset, until) : memory.get(key)) : undefined
        signal.throwIfAborted()
        const save = async (segments: Segment[]) => {
          if (!key) return
          if (disk) {
            await verify()
            await disk.set(identity, offset, until, segments)
          } else memory.set(key, segments)
        }
        if (hit) {
          await verify()
          const action = translate ? '译英' : '转录'
          onProgress((disk ? `复用本机${action}缓存 · ` : `复用本地${action} · `) + progress)
          signal.throwIfAborted()
          for (const segment of hit) parts.push(segment)
          continue
        }
        onProgress('正在提取音轨 · ' + progress)
        if (!(await extract(asset, offset, duration, wav, signal))) {
          signal.throwIfAborted()
          await save([])
          continue
        }
        onProgress(task + ' · ' + progress)
        const segments = model
          ? await local(wav, cli, model, language, signal, (n) => onProgress(`${task} · ${progress} · ${n}%`))
          : await remote(wav, language, signal, target!.href)
        signal.throwIfAborted()
        const before = parts.length
        for (const part of segments) {
          const text = language === 'zh' ? simplified(part.text.trim()) : part.text.trim()
          const start = Math.max(0, part.start)
          const end = Math.min(part.end, duration)
          if (!text || end - start <= 1e-8 || /^\[(?:blank_audio|silence|no speech)\]$/i.test(text)) continue
          const { speaker } = part
          const words =
            language === 'zh' ? part.words?.map((w) => ({ ...w, text: simplified(w.text) })) : part.words
          const timed = start === part.start && validTiming(words, text, end - start)
          parts.push({
            start: offset + start,
            end: offset + end,
            text,
            ...(speaker && { speaker }),
            ...(timed && { words }),
          })
        }
        await save(parts.slice(before))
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
  const cues = Array.from(projectAudio(spans.runs, byAsset), (segment) => ({ ...segment, id: randomUUID() }))
  if (!cues.length) throw new Error('没有识别到语音，请检查视频音轨或切换语言')
  validateTranscript(cues, spans.runs.at(-1)!.end)
  return cues
}
