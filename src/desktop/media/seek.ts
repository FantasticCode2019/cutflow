import type { Asset } from '../../core/types'
import { input, run } from './runtime'

// Skip long unused introductions on indexed movie inputs. A seek into a
// variable-rate gap can land on a keyframe whose DTS precedes the cut but
// whose picture belongs *after* it. Keep full decoding in ambiguous cases.
export async function seekStart(asset: Asset, from: number, signal: AbortSignal) {
  if (from < 30 || !/\.(mp4|m4v|mov)$/i.test(asset.path)) return 0
  const start = Math.floor(from) - 2
  try {
    const result = await run(
      'ffprobe',
      [
        '-select_streams',
        'V:0',
        '-read_intervals',
        start + '%+#1',
        '-show_entries',
        'packet=pts_time,flags:format=start_time,format_name',
        '-of',
        'json',
        ...input(asset.path),
      ],
      { signal },
    )
    const { packets, format } = JSON.parse(result.toString())
    const first = packets?.[0]
    if (
      format?.format_name?.startsWith('mov,') &&
      Number(format.start_time) === 0 &&
      first?.flags?.startsWith('K') &&
      !first.flags.includes('D') &&
      Number(first.pts_time) > 0 &&
      Number(first.pts_time) <= start
    )
      return start
  } catch {
    signal.throwIfAborted()
  }
  return 0
}
