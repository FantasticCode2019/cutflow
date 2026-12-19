import { nextAudio } from './recordingPlayback'

type Span = { start: number; end: number }

// A caption or insert may reappear after a higher priority one ends. Resolve
// those overlaps once on the immutable snapshot, keeping original row numbers.
function visibleSpans(items: Span[], first: boolean) {
  const events: { time: number; rank: number; active: boolean }[] = []
  const row = (i: number) => (first ? items.length - 1 - i : i)
  items.forEach(({ start, end }, i) => {
    if (end <= start) return
    events.push({ time: start, rank: row(i), active: true }, { time: end, rank: row(i), active: false })
  })
  events.sort((a, b) => a.time - b.time)
  // Leaves hold active priorities. The root is their maximum, even if all
  // captions overlap. Each start/end only changes one path to the root.
  const tree = new Int32Array(2 * items.length).fill(-1)
  const windows: (Span & { index: number })[] = []
  for (let i = 0; i < events.length;) {
    const start = events[i].time
    do {
      const { rank, active } = events[i++]
      let node = items.length + rank
      tree[node] = active ? rank : -1
      while (node > 1) {
        node >>>= 1
        tree[node] = Math.max(tree[2 * node], tree[2 * node + 1])
      }
    } while (events[i]?.time === start)
    if (tree[1] >= 0) windows.push({ start, end: events[i].time, index: row(tree[1]) })
  }
  return windows
}

// Return the original index covering [start, end), or -1 in gaps. Inserts
// can request the next visible row in a gap for decoder preloading.
export function playbackIndex(items: Span[], priority: 'first' | 'last' = 'last') {
  const ordered = items.every((s, i) => s.end > s.start && (!i || items[i - 1].end <= s.start))
  const windows = ordered ? undefined : visibleSpans(items, priority === 'first')
  const spans = windows ?? items
  let cursor = 0
  return (time: number, preload = false) => {
    if ((cursor && spans[cursor - 1].end > time) || spans[cursor]?.end <= time)
      cursor = nextAudio(spans, time)
    if (!spans[cursor] || (!preload && spans[cursor].start > time)) return -1
    return windows ? windows[cursor].index : cursor
  }
}
