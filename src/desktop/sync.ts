import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { Asset } from '../core/types'
import { binary } from './media/runtime'

const exec = promisify(execFile)
const rate = 8000
const block = rate / 100
const windowSeconds = 45
const maxLag = 20
const minShared = 2
const uncertain = '未找到可靠的共同原声，请手动设置机位入点'

async function readAudio(asset: Asset, signal: AbortSignal) {
  signal.throwIfAborted()
  try {
    const { stdout } = await exec(
      binary('ffmpeg'),
      [
        '-nostdin',
        '-v',
        'error',
        '-threads',
        '1',
        '-protocol_whitelist',
        'file',
        '-i',
        resolve(asset.path),
        '-map',
        '0:a:0',
        '-vn',
        '-t',
        String(windowSeconds),
        '-af',
        `aformat=channel_layouts=mono,aresample=${rate}:first_pts=0,highpass=f=90`,
        '-f',
        's16le',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        signal,
        windowsHide: true,
        timeout: 30_000,
        maxBuffer: rate * (windowSeconds + 1) * 2,
      },
    )
    const pcm = new Int16Array(Math.floor(stdout.length / 2))
    for (let i = 0; i < pcm.length; i++) pcm[i] = stdout.readInt16LE(2 * i)
    return pcm
  } catch {
    signal.throwIfAborted()
    throw Error('无法读取机位原声，请检查视频音轨')
  }
}

// 10 ms log-RMS blocks suppress recording gain differences. Remove the
// local mean so long pauses and a shared background level cannot give a match.
function envelope(samples: Int16Array) {
  const n = Math.floor(samples.length / block)
  if (n < minShared * 100) throw Error('自动对齐至少需要 2 秒共同原声')
  const energy = new Float64Array(n)
  let peak = 0
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (let j = i * block; j < (i + 1) * block; j++) sum += samples[j] ** 2
    energy[i] = Math.sqrt(sum / block)
    peak = Math.max(peak, energy[i])
  }
  if (peak < 40) throw Error('机位原声接近静音，无法自动对齐')
  const floor = Math.max(6, peak / 64)
  const integral = new Float64Array(n + 1)
  let audible = 0
  for (let i = 0; i < n; i++) {
    if (energy[i] > floor * 2) audible++
    energy[i] = Math.log(Math.max(floor, energy[i]))
    integral[i + 1] = integral[i] + energy[i]
  }
  if (audible < 30) throw Error('有效原声太短，无法自动对齐')
  let changes = 0
  for (let i = 0; i < n; i++) {
    const from = Math.max(0, i - 20),
      until = Math.min(n, i + 21)
    energy[i] -= (integral[until] - integral[from]) / (until - from)
    if (Math.abs(energy[i]) > 0.05) changes++
  }
  // Two different constant test tones can otherwise align on the brief
  // common filter transient at the recording boundary.
  if (changes < 20) throw Error(uncertain)
  return energy
}

type Samples = Int16Array | Float64Array

// lag > 0 means that the same sound occurs later in the second recording.
function correlation(a: Samples, b: Samples, lag: number, stride = 1) {
  const from = Math.max(0, -lag),
    until = Math.min(a.length, b.length - lag)
  let xy = 0,
    xx = 0,
    yy = 0
  for (let i = from; i < until; i += stride) {
    const x = a[i],
      y = b[i + lag]
    xy += x * y
    xx += x * x
    yy += y * y
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : 0
}

/** Returns the offset in seconds to add to the main camera's local time.
 * This estimates a fixed start offset only, not clock drift. */
export async function alignCamera(main: Asset, other: Asset, signal: AbortSignal): Promise<number> {
  signal.throwIfAborted()
  if ([main, other].some((a) => a.kind !== 'video' || !a.hasAudio)) throw Error('两个机位都需要有原声的视频')
  const left = await readAudio(main, signal),
    a = envelope(left)
  const right = await readAudio(other, signal),
    b = envelope(right)
  const first = Math.max(-maxLag * 100, minShared * 100 - a.length)
  const last = Math.min(maxLag * 100, b.length - minShared * 100)
  const scores = new Float64Array(last - first + 1)
  let best = -1,
    lag = 0
  for (let i = first; i <= last; i++) {
    // Yield between batches, keeping desktop IPC and cancellation responsive.
    if ((i - first) % 256 === 0) await setImmediate(undefined, { signal })
    const score = correlation(a, b, i)
    scores[i - first] = score
    if (score > best) {
      best = score
      lag = i
    }
  }
  // Periodic material can give several equally good alignments. Do not
  // silently pick the first beat or splice unrelated takes.
  let second = 0
  for (let i = first; i <= last; i++) if (Math.abs(i - lag) > 10) second = Math.max(second, scores[i - first])
  if (best < 0.34 || best - second < 0.065) throw Error(uncertain)

  // Try a sample-level refinement near the envelope peak. Different mics
  // may invert polarity or add reverberation, so use the block clock if
  // only the envelope is convincing.
  const center = lag * block
  const stride = Math.max(1, Math.floor(Math.min(left.length, right.length) / 16_000))
  let fine = 0,
    offset = center
  for (let i = center - block; i <= center + block; i++) {
    if (i < first * block || i > last * block) continue
    const score = Math.abs(correlation(left, right, i, stride))
    if (score > fine) {
      fine = score
      offset = i
    }
  }
  signal.throwIfAborted()
  if (fine >= 0.65) return offset / rate
  if (best >= 0.68) return lag / 100
  throw Error(uncertain)
}
