import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { graphicCues } from '../core/graphics'
import type { Cue, Timeline } from '../core/types'

// Separate staging keeps filenames and the transparent sentinel independent
// of ordinary captions, while sharing their PNG validation and FFconcat clock.
export async function graphicTrack(
  timeline: Timeline,
  captions: Record<string, string>,
  staging: string,
  width: number,
  height: number,
  signal: AbortSignal,
  captionTrack: (
    cues: Cue[],
    frames: Record<string, string>,
    dir: string,
    w: number,
    h: number,
    signal: AbortSignal,
  ) => Promise<string>,
): Promise<string | undefined> {
  signal.throwIfAborted()
  const cues = graphicCues(timeline)
  if (!cues.length) return
  for (const cue of cues) if (!Object.hasOwn(captions, cue.id)) throw Error('缺少动态图形帧，请重新导出')
  const dir = join(staging, 'graphics')
  await mkdir(dir)
  return captionTrack(cues, captions, dir, width, height, signal)
}
