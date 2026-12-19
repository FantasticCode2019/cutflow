import type { Operation } from './types'

type Removal = NonNullable<Operation['wordCut']>
export function validateWordCut(op: Operation) {
  const value = op.wordCut
  if (
    value !== undefined &&
    (!value ||
      op.kind !== 'cut' ||
      !op.cueId ||
      typeof value.text !== 'string' ||
      !value.text.trim() ||
      !Number.isSafeInteger(value.from) ||
      !Number.isSafeInteger(value.until) ||
      value.from < 0 ||
      value.until > value.text.length ||
      value.from >= value.until)
  )
    throw Error('字词剪辑范围无效')
}

// Preserve original transcript and caption operations so disabling a cut
// or undoing it restores the original text, even after a queue restart.
export function wordCaptions(ops: Operation[]) {
  const byCue = new Map<string, Removal[]>()
  for (const o of ops)
    if (o.wordCut && o.status === 'applied' && o.cueId) {
      const list = byCue.get(o.cueId) ?? []
      list.push(o.wordCut)
      byCue.set(o.cueId, list)
    }
  return (caption: Operation) => {
    const text = caption.text!
    const cuts = caption.cueId ? byCue.get(caption.cueId) : undefined
    if (!cuts) return text
    const base = cuts[0].text
    if (text !== base && !text.startsWith(base + '\n') && !text.endsWith('\n' + base)) return text
    let at = 0,
      result = ''
    for (const c of cuts.filter((c) => c.text === base).sort((a, b) => a.from - b.from)) {
      if (at < c.from) result += base.slice(at, c.from)
      at = Math.max(at, c.until)
    }
    const updated = (result + base.slice(at)).trim()
    return !updated ? '' : text.replace(base, () => updated)
  }
}
