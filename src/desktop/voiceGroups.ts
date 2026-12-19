import type { Cue } from '../core/types'

// 40 ms mono frames at 4 kHz. Keep only a cumulative pitch histogram
// and a few short-lag correlations at transcript boundaries.
export const voiceRate = 4000
const block = voiceRate / 25
const bins = 32
const framesNeeded = 9

export type Profile = { cue: Cue; vector: number[]; key: number }
export class VoiceFeatures {
  private pcm = new Float64Array(block)
  private corr = new Float64Array(61)
  private sums = new Float64Array(bins + 3)

  snapshot() {
    return this.sums.slice()
  }

  add(data: Buffer, offset: number) {
    const { pcm, corr, sums } = this
    let power = 0
    for (let i = 0; i < block; i++) {
      const v = data.readInt16LE(offset + i * 2)
      pcm[i] = v
      power += v * v
    }
    if (power < block * 128 ** 2) return
    // Compare overlapping samples at each lag, independently of recording gain.
    let best = 0,
      a = power,
      b = power
    for (let lag = 1; lag < corr.length; lag++) {
      a -= pcm[block - lag] ** 2
      b -= pcm[lag - 1] ** 2
      let cross = 0
      for (let j = lag; j < block; j++) cross += pcm[j] * pcm[j - lag]
      corr[lag] = a && b ? cross / Math.sqrt(a * b) : 0
      if (lag >= 11) best = Math.max(best, corr[lag])
    }
    if (best < 0.65) return
    // The initial strong peak usually represents one period. A later
    // multiple can have a slightly larger correlation after quantization.
    for (let lag = 11; lag < 60; lag++) {
      const peak = corr[lag]
      if (peak < 0.9 * best || peak <= corr[lag - 1] || peak < corr[lag + 1]) continue
      const pitch = Math.round(12 * Math.log2(voiceRate / lag / 60))
      sums[pitch]++
      for (let i = 0; i < 3; i++) sums[bins + i] += corr[i + 1]
      break
    }
  }
}

export function profile(cue: Cue, key: number, from: Float64Array, to: Float64Array): Profile | undefined {
  const delta = to.map((n, i) => n - from[i])
  const frames = delta.subarray(0, bins).reduce((n, v) => n + v, 0)
  if (frames < framesNeeded) return
  function quantile(q: number) {
    let remaining = q * frames
    for (let i = 0; i < bins; i++) {
      remaining -= delta[i]
      if (remaining <= 0) return i
    }
    return bins
  }
  if (quantile(0.75) - quantile(0.25) > 6) return
  // Use semitone distance together with the average spectral shape.
  return { cue, key, vector: [quantile(0.5), ...Array.from(delta.subarray(bins), (v) => (4 * v) / frames)] }
}

const distance = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]))

/** Conservative grouping for review, never a cross-recording identity match. */
export function groupVoices(lines: Profile[], nextName: () => string) {
  // A repeated edit of one sentence does not provide independent evidence.
  const unique = new Set<number>()
  const groups: { center: number[]; count: number; name?: string }[] = []
  const nearest = (vector: number[]) =>
    groups.map((g) => ({ g, d: distance(vector, g.center) })).sort((a, b) => a.d - b.d)
  for (const { key, vector } of lines) {
    if (unique.has(key)) continue
    unique.add(key)
    const best = nearest(vector)[0]
    if (!best || best.d >= 4.5) {
      if (groups.length < 8) groups.push({ center: vector.slice(), count: 1 })
    } else if (best.d <= 3) {
      const { g } = best
      g.count++
      g.center = g.center.map((v, i) => v + (vector[i] - v) / g.count)
    }
  }
  if (groups.filter((g) => g.count >= 2).length < 2) return
  for (const { cue, vector } of lines) {
    const [first, second] = nearest(vector)
    if (first.g.count < 2 || first.d > 3 || second.d - first.d < 1.5) continue
    cue.speaker = first.g.name ??= nextName()
  }
}
