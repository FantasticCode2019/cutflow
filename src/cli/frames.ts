import { graphicCues } from '../core/graphics'
import type { Timeline } from '../core/types'
import { paintCaptions } from '../ui/captionPaint'
import { graphicFrames } from '../ui/graphics'

// The renderer's sparse PNG manifests can consume the same drawing functions
// in a native Node canvas. Keep one surface live and yield between encodes so
// a Ctrl-C can cancel before FFmpeg starts.
export async function cliFrames(
  t: Timeline,
  size: { width: number; height: number },
  signal: AbortSignal,
): Promise<Record<string, string>> {
  signal.throwIfAborted()
  if (!t.captions.length && !graphicCues(t).length) return {}
  const { createCanvas } = await import('@napi-rs/canvas')
  signal.throwIfAborted()
  const canvas = createCanvas(size.width, size.height)
  // The painters use only Canvas 2D drawing APIs, no document or DOM events.
  const surface = canvas as unknown as HTMLCanvasElement
  const encode = async () => {
    signal.throwIfAborted()
    const bytes = await canvas.encode('png')
    signal.throwIfAborted()
    return 'data:image/png;base64,' + bytes.toString('base64')
  }
  const images = await paintCaptions(t.captions, surface, encode, signal)
  const graphics = await graphicFrames(t, size, encode, signal, undefined, surface)
  return Object.assign(images, graphics)
}
