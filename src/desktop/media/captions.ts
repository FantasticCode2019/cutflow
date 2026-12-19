import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Cue } from '../../core/types'
import type { FrameClock } from '../../core/encoding'
import { run } from './runtime'

// One sparse image stream, regardless of caption count. The topmost active
// cue replaces earlier cues (as in Preview), which resume when it ends.
export async function captionTrack(
  cues: Cue[],
  captions: Record<string, string>,
  dir: string,
  width: number,
  height: number,
  signal: AbortSignal,
  clock: FrameClock,
) {
  const { fps, first: frameAtOrAfter, rate } = clock
  // Intro poses are authored at 30 fps. Sample those poses at output time.
  const introFrames = 9
  const changes = new Map<number, Array<{ index: number; on: boolean }>>()
  const at = (frame: number) => {
    if (!changes.has(frame)) changes.set(frame, [])
    return changes.get(frame)!
  }
  at(0)
  cues.forEach((cue, i) => {
    const first = frameAtOrAfter(cue.start)
    const after = frameAtOrAfter(cue.end)
    if (after <= first) return
    at(first).push({ index: i, on: true })
    at(after).push({ index: i, on: false })
    if (cue.emphasis) {
      // Re-evaluate the topmost cue for each animated frame and the first
      // still frame, without expanding the rest of the timeline.
      for (let n = 1; n <= Math.ceil((introFrames * fps) / 30) && first + n < after; n++) at(first + n)
    }
  })
  const active = new Set<number>()
  const written = new Set<string>()
  const list: string[] = []
  let previous: string | undefined
  let lastTimeUs = 0
  for (const [frame, events] of [...changes].sort(([a], [b]) => a - b)) {
    signal.throwIfAborted()
    for (const event of events) {
      if (event.on) active.add(event.index)
      else active.delete(event.index)
    }
    let index = -1
    for (const i of active) if (i > index) index = i
    // A cue hidden by a later caption resumes at its own elapsed frame.
    const cue = cues[index]
    const n = cue?.emphasis
      ? Math.floor(((frame - frameAtOrAfter(cue.start)) * 30) / fps + 1e-7)
      : introFrames
    const file = index === -1 ? 'blank.png' : n < introFrames ? `${index}-${n}.png` : `${index}.png`
    if (previous === file) continue
    if (!written.has(file)) {
      if (index === -1) {
        await run(
          'ffmpeg',
          [
            '-f',
            'lavfi',
            '-i',
            `color=black@0:s=${width}x${height},format=rgba`,
            '-frames:v',
            '1',
            '-threads:v',
            '1',
            join(dir, file),
          ],
          { signal },
        )
      } else {
        const png = captions[n < introFrames ? `${cue.id}@${n}` : cue.id]
        if (typeof png !== 'string' || !png.startsWith('data:image/png;base64,'))
          throw new Error('缺少字幕图像')
        const bytes = Buffer.from(png.slice('data:image/png;base64,'.length), 'base64')
        if (
          bytes.length < 26 ||
          bytes.readUInt32BE(0) !== 0x89504e47 ||
          bytes.readUInt32BE(16) !== width ||
          bytes.readUInt32BE(20) !== height
        )
          throw new Error('字幕图像尺寸或格式不正确')
        // Keep the entire sequence RGBA. A pixel format switch resets FFmpeg's
        // filter graph mid-render and can discard already buffered frames.
        if (bytes[24] === 8 && bytes[25] === 6) await writeFile(join(dir, file), bytes, { signal })
        else
          await run(
            'ffmpeg',
            [
              '-f',
              'image2pipe',
              '-c:v',
              'png',
              '-i',
              'pipe:0',
              '-vf',
              'format=rgba',
              '-frames:v',
              '1',
              '-threads:v',
              '1',
              join(dir, file),
            ],
            { signal, stdin: bytes },
          )
      }
      written.add(file)
    }
    // FFconcat stores durations as integer microseconds. Round boundaries
    // before subtracting so a long series of single frames cannot drift.
    const timeUs = Math.round((frame * 1e6) / fps)
    if (previous != null) list.push(`duration ${timeUs - lastTimeUs}us`)
    list.push('file ' + file, 'option framerate ' + rate)
    previous = file
    lastTimeUs = timeUs
  }
  const manifest = join(dir, 'captions.ffconcat')
  await writeFile(manifest, list.join('\n') + '\n', { signal })
  return manifest
}
