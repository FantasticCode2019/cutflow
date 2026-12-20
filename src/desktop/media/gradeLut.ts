import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { FrameClock } from '../../core/encoding'
import { compileGrade, defaultGrade, gradeLevels, readGrade, type Grade } from '../../core/grade'
import type { Operation } from '../../core/types'

const neutral = defaultGrade()
type Range = { first: number; after: number }
type Pass = { key: string; grade: Grade; ranges: Range[] }

// Red changes fastest in a .cube file. All curve knots land exactly on the
// 33-point grid. Yield between slices to keep cancellation and UI IPC live.
async function cube(grade: Grade, signal: AbortSignal) {
  const sample = compileGrade(grade)
  const levels = Array.from({ length: gradeLevels }, (_, i) => (i * 255) / (gradeLevels - 1))
  const rows = ['LUT_3D_SIZE ' + gradeLevels]
  for (const b of levels) {
    signal.throwIfAborted()
    for (const g of levels)
      for (const r of levels) {
        const [red, green, blue] = sample(r, g, b)
        rows.push((red / 255).toFixed(6) + ' ' + (green / 255).toFixed(6) + ' ' + (blue / 255).toFixed(6))
      }
    await setImmediate()
  }
  return rows.join('\n') + '\n'
}

// Coalesce adjacent shots on the output clock. Two sides of the same
// crossfade may cover identical frames, which must be graded only once.
function enabled(ranges: Range[], frames: number) {
  const merged: Range[] = []
  for (const { first, after } of ranges.sort((a, b) => a.first - b.first)) {
    const last = merged.at(-1)
    if (last && first <= last.after) last.after = Math.max(last.after, after)
    else merged.push({ first, after })
  }
  if (merged.length === 1 && merged[0].first === 0 && merged[0].after >= frames) return ''
  return ":enable='" + merged.map(({ first, after }) => `between(n,${first},${after - 1})`).join('+') + "'"
}

// A staging directory belongs to one FFmpeg invocation. The same settings
// share a file even across unrelated intervening effects.
export function gradeRenderer(
  graph: string[],
  dir: string,
  signal: AbortSignal,
  clock: FrameClock,
  duration: number,
) {
  const files = new Map<string, string>()
  const frames = clock.frame(duration)
  return async (ops: Operation[], picture: string, label: string) => {
    const passes: Pass[] = []
    for (const op of ops) {
      const grade = readGrade(op.params)
      const first = clock.first(op.start)
      const after = Math.min(frames, clock.first(op.end))
      if (after <= first || grade.mix === 0 || Object.keys(grade).every((k) => grade[k] === neutral[k]))
        continue
      const key = JSON.stringify(grade)
      if (passes.at(-1)?.key !== key) passes.push({ key, grade, ranges: [] })
      passes.at(-1)!.ranges.push({ first, after })
    }
    if (!passes.length) return picture
    const filters: string[] = []
    for (const { key, grade, ranges } of passes) {
      let file = files.get(key)
      if (!file) {
        file = `grade-${files.size}.cube`
        await writeFile(join(dir, file), await cube(grade, signal), { signal })
        files.set(key, file)
      }
      filters.push('lut3d=file=' + file + ':interp=tetrahedral' + enabled(ranges, frames))
    }
    // Keep consecutive grades in one high-precision RGB pass. A disabled LUT
    // alone would still round-trip ungraded YUV frames through RGB, changing
    // levels and blurring chroma. Copy those frames from the original branch.
    const chain = 'format=gbrp16le,' + filters.join(',') + ',format=yuv420p'
    const active = enabled(
      passes.flatMap((p) => p.ranges),
      frames,
    )
    const out = `[${label}]`
    if (!active) graph.push(picture + chain + out)
    else {
      const raw = `[${label}Raw]`,
        input = `[${label}In]`,
        graded = `[${label}Graded]`
      graph.push(
        picture + 'split' + raw + input,
        input + chain + graded,
        raw + graded + 'blend=all_opacity=0' + active + out,
      )
    }
    return out
  }
}
