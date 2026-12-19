import { speakerName } from './transcript'
import type { Cue } from './types'

export const maxRttmBytes = 4 * 1024 * 1024
type Event = { at: number; speaker: string; change: number }

function eventsFromRttm(text: string) {
  if (text.length > maxRttmBytes || text.includes('\0')) throw Error('请使用不超过 4 MB 的 UTF-8 RTTM 文件')
  const events: Event[] = []
  let recording: string | undefined
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const row = line.trim()
    if (!row || row.startsWith(';;') || row.startsWith('#')) continue
    const cols = row.split(/\s+/)
    if (cols[0] === 'SPKR-INFO') continue
    const name = speakerName(cols[7])
    const start = Number(cols[3])
    const end = start + Number(cols[4])
    if (
      cols[0] !== 'SPEAKER' ||
      cols.length < 9 ||
      cols.length > 10 ||
      !name ||
      name === '<NA>' ||
      ![cols[3], cols[4]].every((v) => /^\d+(?:\.\d+)?$/.test(v)) ||
      !Number.isFinite(end) ||
      end <= start
    )
      throw Error(`RTTM 第 ${i + 1} 行的说话人或时间无效`)
    if (recording !== undefined && recording !== cols[1])
      throw Error('请导入仅对应一条原片时间线的 RTTM 文件')
    recording = cols[1]
    events.push({ at: start, speaker: name, change: 1 }, { at: end, speaker: name, change: -1 })
    if (events.length > 100000) throw Error('单个 RTTM 文件最多包含 5 万段发言')
  }
  if (!events.length) throw Error('未找到 SPEAKER 发言记录')
  return events.sort((a, b) => a.at - b.at)
}

/** Keep only unambiguous speech. Same-speaker overlaps contribute once.
 * Prefix sums allow a sentence to span many short silences in a long file. */
export function labelFromRttm(lines: Cue[], text: string): Cue[] {
  const events = eventsFromRttm(text)
  const active = new Map<string, number>()
  const spans: { start: number; end: number; speaker: string; group: number; total: number }[] = []
  let total = 0,
    group = 0
  for (let i = 0; i < events.length;) {
    const start = events[i].at
    do {
      const { speaker, change } = events[i++]
      const count = (active.get(speaker) ?? 0) + change
      if (count) active.set(speaker, count)
      else active.delete(speaker)
    } while (events[i]?.at === start)
    if (!active.size) continue
    const end = events[i].at
    const speaker = active.size === 1 ? active.keys().next().value! : ''
    if (speaker !== spans.at(-1)?.speaker) group++
    total += end - start
    spans.push({ start, end, speaker, group, total })
  }
  const search = (time: number, edge: 'start' | 'end') => {
    let lo = 0,
      hi = spans.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (edge === 'end' ? spans[mid].end <= time + 1e-8 : spans[mid].start < time - 1e-8) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return lines.map((c) => {
    if (c.speaker) return c
    const left = search(c.start, 'end'),
      right = search(c.end, 'start') - 1
    if (left > right) return c
    const first = spans[left],
      last = spans[right]
    if (!first.speaker || first.group !== last.group) return c
    const coverage =
      last.total -
      (spans[left - 1]?.total ?? 0) -
      Math.max(0, c.start - first.start) -
      Math.max(0, last.end - c.end)
    return coverage + 1e-8 >= (c.end - c.start) * 0.6 ? { ...c, speaker: first.speaker } : c
  })
}
