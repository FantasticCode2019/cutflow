import { createHash } from 'node:crypto'
import { keyWidth, keyHeight, type IndexedWindow, type KeyFrame, type FrameWindow } from '../core/creative'
import { scenePartSeconds } from '../core/scenes'
import type { Asset } from '../core/types'
import { input, run } from './media/runtime'
import { mediaFingerprint } from './projectMedia'
import { AnalysisCache, fileSignature } from './transcriptCache'

// One fingerprint for every window of the source. Recheck only file
// metadata after a scan or a user prompt, keeping existing tokens readable.
export async function mediaIdentity(asset: Asset) {
  const signature = await fileSignature(asset.path)
  if (!signature) throw Error('未找到原片，请重新连接素材')
  const fingerprint = await mediaFingerprint(asset.path)
  if (fingerprint !== asset.fingerprint) throw Error('素材已变化，请重新导入并重建索引')
  const token = createHash('sha256')
    .update(JSON.stringify([fingerprint, signature]))
    .digest('hex')
  async function verify() {
    if (JSON.stringify(await fileSignature(asset.path)) !== JSON.stringify(signature))
      throw Error('素材已变化，请重新导入并重建索引')
  }
  await verify()
  return { token, verify }
}
export function mediaPart(asset: Asset, part: number) {
  const start = part * scenePartSeconds,
    end = Math.min(asset.duration, start + scenePartSeconds)
  if (
    asset.kind !== 'video' ||
    asset.still ||
    !Number.isFinite(asset.duration) ||
    !Number.isSafeInteger(part) ||
    part < 0 ||
    !(end - start > 1e-8)
  )
    throw Error('请选择有效的视频片段')
  return { start, end }
}

// Cache only compact descriptions and file times. No source paths, frame
// pixels, prompts or keys are persisted. A stale response cannot mark a
// replacement file as indexed even if an edit happens mid-request.
export async function sceneIndex(
  dir: string,
  asset: Asset,
  part: number,
  signal: AbortSignal,
  update?: IndexedWindow,
): Promise<IndexedWindow> {
  signal.throwIfAborted()
  const cache = new AnalysisCache(dir, 'scenes')
  const { start, end } = mediaPart(asset, part)
  const { token, verify } = await mediaIdentity(asset)
  signal.throwIfAborted()
  if (update) {
    const shots = update.shots
    if (
      update.token !== token ||
      !shots.length ||
      shots.length > 40 ||
      shots.some(
        (s, i) =>
          !Number.isFinite(s.start) ||
          !Number.isFinite(s.end) ||
          !(s.end > s.start) ||
          s.start !== (i ? shots[i - 1].end : start) ||
          typeof s.text !== 'string' ||
          !s.text.trim() ||
          s.text.length > 500 ||
          s.text.includes('\0'),
      ) ||
      shots.at(-1)!.end !== end
    )
      throw Error('素材或索引已变化，请重试')
    await cache.set(
      token,
      start,
      end,
      shots.map(({ start, end, text }) => ({ start, end, text })),
    )
  }
  const shots = await cache.get(token, start, end)
  await verify()
  signal.throwIfAborted()
  if (
    update &&
    (!shots || shots.length !== update.shots.length || shots.some((s, i) => s.text !== update.shots[i].text))
  )
    throw Error('索引未能保存，请检查缓存目录')
  return { token, shots: shots ?? [] }
}

// Sample at two frames per second. Keep the strongest screen changes and
// periodic anchors, retaining at most 40 RGBA thumbnails in the main process.
export async function storyboard(asset: Asset, part: number, signal: AbortSignal): Promise<FrameWindow> {
  signal.throwIfAborted()
  const { start, end } = mediaPart(asset, part)
  const { token } = await mediaIdentity(asset)
  const width = keyWidth,
    height = keyHeight
  const limit = Math.ceil((end - start) * 2)
  const stride = width * height * 4,
    raw = Buffer.alloc(stride)
  let used = 0,
    index = 0
  const picks: Array<{ at: number; score: number; pixels: Uint8Array }> = []
  const gray = new Uint8Array((width * height) / 4)
  function consume() {
    const at = start + index++ / 2
    let change = 0
    for (let y = 0, j = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2, j++) {
        const i = (y * width + x) * 4
        const v = (raw[i] + 2 * raw[i + 1] + raw[i + 2]) >> 2
        change += Math.abs(v - gray[j])
        gray[j] = v
      }
    }
    const last = picks.at(-1)
    // Large changes in close succession are represented by one frame.
    // Slow screen recordings also get an anchor every twelve seconds.
    const anchor = !last || at - last.at >= 12
    const score = anchor ? Number.MAX_SAFE_INTEGER : change / gray.length
    if (!anchor && (score < 1.4 || at - last.at < 1)) return
    if (picks.length === 40) {
      let weakest = 1
      for (let i = 2; i < picks.length; i++) if (picks[i].score < picks[weakest].score) weakest = i
      if (score <= picks[weakest].score) return
      picks.splice(weakest, 1)
    }
    picks.push({ at, score, pixels: new Uint8Array(raw) })
  }
  await run(
    'ffmpeg',
    [
      '-ss',
      String(start),
      '-threads',
      '2',
      ...input(asset.path),
      '-map',
      '0:V:0',
      '-frames:v',
      String(limit),
      '-filter_threads',
      '1',
      '-vf',
      'fps=2:start_time=0:round=up:eof_action=pass,scale=' +
        width +
        ':' +
        height +
        ':force_original_aspect_ratio=decrease:flags=area,pad=' +
        width +
        ':' +
        height +
        ':(ow-iw)/2:(oh-ih)/2,setsar=1',
      '-pix_fmt',
      'rgba',
      '-threads:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      background: true,
      data(chunk) {
        for (let at = 0; at < chunk.length;) {
          const bytes = Math.min(stride - used, chunk.length - at)
          chunk.copy(raw, used, at, at + bytes)
          used += bytes
          at += bytes
          if (used === stride) {
            consume()
            used = 0
          }
        }
      },
    },
  )
  if (!picks.length || used) throw Error('未能读取视频画面')
  if ((await mediaIdentity(asset)).token !== token) throw Error('素材内容发生变化，请重新导入')
  const frames: KeyFrame[] = picks.map(({ at, pixels }, i) => ({
    time: at,
    start: at,
    end: picks[i + 1]?.at ?? end,
    pixels,
  }))
  return { token, frames }
}

// Adaptive 10 ms onset detector on mono 8 kHz PCM. Compare the current
// envelope with a trailing reference and favour bass transients over noise.
// Timestamps refer to the source file, before looping or music offsets.
export function onsets(pcm: Buffer) {
  const strengths: number[] = []
  let low = 0,
    mean = 0,
    prev = 0
  for (let i = 0; i + 160 <= pcm.length; i += 160) {
    let energy = 0
    for (let j = 0; j < 160; j += 2) {
      const s = pcm.readInt16LE(i + j) / 32768
      low += 0.12 * (s - low)
      energy += s * s + 3 * low * low
    }
    const level = Math.sqrt(energy / 80)
    strengths.push(Math.max(0, level - Math.max(0.008, prev * 1.22, mean * 1.5)))
    mean = mean * 0.92 + level * 0.08
    prev = level
  }
  const peaks: number[] = []
  for (let i = 0; i < strengths.length; i++) {
    const strength = strengths[i]
    if (strength < 0.006) continue
    const prev = peaks.at(-1)
    if (prev === undefined || i - prev >= 19) peaks.push(i)
    else if (strength > strengths[prev]) peaks[peaks.length - 1] = i
  }
  return peaks.map((i) => i / 100)
}
export async function musicBeats(asset: Asset, offset: number, length: number, signal: AbortSignal) {
  if (
    asset.kind !== 'audio' ||
    !asset.hasAudio ||
    asset.recording ||
    !(
      asset.duration >= 0.2 &&
      offset >= 0 &&
      offset < asset.duration &&
      length > 0 &&
      length <= scenePartSeconds
    )
  )
    throw Error('请选择有效的配乐片段')
  await mediaIdentity(asset)
  const output: number[] = []
  const read = async (start: number, duration: number) => {
    const pcm = await run(
      'ffmpeg',
      [
        '-ss',
        String(start),
        ...input(asset.path),
        '-t',
        String(duration),
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        '8000',
        '-f',
        's16le',
        'pipe:1',
      ],
      { signal, background: true },
    )
    return onsets(pcm)
  }
  if (asset.duration <= length) {
    const beats = await read(0, asset.duration)
    for (let base = -offset; base < length; base += asset.duration) {
      signal.throwIfAborted()
      for (const beat of beats) if (base + beat >= 0 && base + beat < length) output.push(base + beat)
    }
  } else {
    const initial = Math.min(length, asset.duration - offset)
    output.push(...(await read(offset, initial)))
    if (length - initial > 1e-4) output.push(...(await read(0, length - initial)).map((b) => b + initial))
  }
  return output.filter((t) => t < length).map((t) => Math.round(t * 1000) / 1000)
}
