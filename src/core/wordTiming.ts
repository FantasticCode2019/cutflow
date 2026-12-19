import type { WordTiming } from './types'

// ASR time is authoritative. Never spread tokens evenly across a sentence.
// Punctuation and whitespace need not have a timestamp, but every spoken
// character must be accounted for in order to offer a word cut.
const lexical = /[\p{L}\p{M}\p{N}]/u
const normalize = (text: string) =>
  [...text]
    .filter((char) => lexical.test(char))
    .join('')
    .toLowerCase()

export function locateWords(source: string, timings: WordTiming[]) {
  const chars = Array.from(source.matchAll(/[\p{L}\p{M}\p{N}]/gu))
  let at = 0
  const pieces = []
  for (const w of timings) {
    const length = [...normalize(w.text)].length
    if (!length || at + length > chars.length) return
    const from = chars[at].index
    const last = chars[at + length - 1]
    const until = last.index + last[0].length
    if (normalize(source.slice(from, until)) !== normalize(w.text)) return
    pieces.push({ ...w, from, until })
    at += length
  }
  return at === chars.length ? pieces : undefined
}

export function validTiming(value: unknown, source: string, duration: number): value is WordTiming[] {
  if (!Array.isArray(value) || !value.length || value.length > 5000) return false
  let end = 0
  for (const word of value) {
    if (
      !word ||
      typeof word.text !== 'string' ||
      !word.text.trim() ||
      word.text.includes('\0') ||
      Object.keys(word).length !== 3 ||
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < end ||
      word.end <= word.start ||
      word.end > duration + 1e-7
    )
      return false
    end = word.end
  }
  return !!locateWords(source, value)
}

export function timeWords(source: string, start: number, end: number, raw: WordTiming[]) {
  if (!raw.length || raw.length > 5000) return
  const values = raw.filter(
    (w) => typeof w?.text === 'string' && lexical.test(w.text) && !/^\[_.*\]$/.test(w.text),
  )
  const parts = locateWords(source, values)
  if (!parts) return
  const words: WordTiming[] = []
  for (const [i, piece] of parts.entries()) {
    if (
      !Number.isFinite(piece.start) ||
      !Number.isFinite(piece.end) ||
      piece.start < start - 0.05 ||
      piece.end > end + 0.05
    )
      return
    const left = Math.max(0, piece.start - start)
    const right = Math.min(piece.end, end) - start
    const prior = parts[i - 1]
    const last = words.at(-1)
    const text = source.slice(piece.from, piece.until)
    // Merge Whisper subword tokens inside one Latin word or contraction.
    // A zero-length token cannot be selected on its own. Keep it
    // together with a timed neighbour without inventing a cut point.
    if (
      prior &&
      last &&
      (last.end === last.start ||
        left === right ||
        (/^[’']?$/.test(source.slice(prior.until, piece.from)) &&
          /[a-z0-9]$/i.test(last.text) &&
          /^[a-z0-9]/i.test(text)))
    ) {
      last.text += source.slice(prior.until, piece.until)
      last.end = Math.max(last.end, right)
    } else words.push({ text, start: left, end: right })
  }
  return validTiming(words, source, end - start) ? words : undefined
}
