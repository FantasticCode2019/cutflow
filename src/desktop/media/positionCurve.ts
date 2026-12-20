// Build a bounded-depth FFmpeg expression from validated keyframes. Origin
// and step map output frames into the clock where those keys were authored.
// Keys outside this section matter only when they bracket a visible span.
export function positionCurve(
  keys: { time: number; x: number; y: number }[],
  axis: 'x' | 'y',
  origin: number,
  step: number,
  frames: number,
  frame = 'n',
) {
  const last = origin + (frames - 1) * step
  const firstKey = Math.max(
    0,
    keys.findLastIndex((k) => k.time <= origin),
  )
  const lastKey = keys.findIndex((k) => k.time >= last)

  // A balanced tree keeps the expression shallow even at the 64-key limit.
  function interval(i: number, j: number): string {
    const a = keys[i],
      b = keys[j]
    if (j - i <= 1) {
      if (a[axis] === b[axis]) return String(a[axis])
      const start = (a.time - origin) / step
      const span = (b.time - a.time) / step
      return `${a[axis]}+(${b[axis] - a[axis]})*clip((${frame}-(${start}))/${span},0,1)`
    }
    const mid = (i + j) >> 1
    const left = interval(i, mid),
      right = interval(mid, j)
    return left === right ? left : `if(lt(${frame},${(keys[mid].time - origin) / step}),${left},${right})`
  }
  return interval(firstKey, lastKey < 0 ? keys.length - 1 : lastKey)
}
