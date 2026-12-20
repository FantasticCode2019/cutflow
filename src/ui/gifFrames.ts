import type { Asset } from '../core/types'

// Use the same source timestamps as the exporter. Browser GIF playback has
// its own minimum delay and loop policy and cannot follow a paused playhead.
export function gifFrameAt(starts: readonly number[], duration: number, time: number, repeat: boolean) {
  const seconds = Math.max(0, time) + 1e-8
  const phase = repeat ? seconds % duration : seconds
  let lo = 0,
    hi = starts.length
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1
    if (starts[mid] <= phase) lo = mid
    else hi = mid
  }
  return lo
}

type Decoder = Pick<ImageDecoder, 'decode' | 'close'>
type Paint = (frame: VideoFrame, index: number) => void
type View = { index: number; paint: Paint; fail: () => void }

// One source per visible GIF, including when two tracks have different offsets.
// Keep only the latest request per canvas during a scrub, and close native
// frames as soon as they leave the LRU or the last visible layer goes away.
export class GifFrames {
  private readonly frames = new Map<number, VideoFrame>()
  private readonly waiting = new Set<View>()
  private decoder?: Decoder
  private reading = false
  private closed = false

  constructor(
    private open: () => Promise<Decoder>,
    private capacity: number,
  ) {}

  subscribe(paint: Paint, fail: () => void) {
    const view: View = { index: -1, paint, fail }
    return {
      seek: (index: number) => {
        if (this.closed || index === view.index) return
        view.index = index
        this.waiting.delete(view)
        const cached = this.frames.get(index)
        if (cached) {
          this.frames.delete(index)
          this.frames.set(index, cached)
          this.draw(view, cached)
        } else {
          this.waiting.add(view)
          void this.read()
        }
      },
      remove: () => this.waiting.delete(view),
    }
  }

  private draw(view: View, frame: VideoFrame) {
    try {
      view.paint(frame, view.index)
    } catch {
      view.fail()
    }
  }

  private async read() {
    if (this.reading) return
    this.reading = true
    try {
      if (!this.decoder) {
        this.decoder = await this.open()
        if (this.closed) return this.decoder.close()
      }
      while (this.waiting.size) {
        const index = this.waiting.values().next().value!.index
        const { image } = await this.decoder.decode({ frameIndex: index })
        if (this.closed) return image.close()
        if (this.frames.size >= this.capacity) {
          const [old, frame] = this.frames.entries().next().value!
          this.frames.delete(old)
          frame.close()
        }
        this.frames.set(index, image)
        for (const view of this.waiting) {
          if (view.index !== index) continue
          this.waiting.delete(view)
          this.draw(view, image)
        }
      }
    } catch {
      for (const view of this.waiting) view.fail()
      this.waiting.clear()
    } finally {
      this.reading = false
    }
  }

  close() {
    this.closed = true
    this.waiting.clear()
    this.decoder?.close()
    for (const frame of this.frames.values()) frame.close()
    this.frames.clear()
  }
}

const active = new Map<string, { frames: GifFrames; refs: number }>()

export function watchGif(asset: Asset, paint: Paint, fail: () => void) {
  const { id, width, height } = asset
  let source = active.get(id)
  if (!source) {
    // Up to 16 MiB of decoded RGBA per source. The importer bounds a single
    // frame to that size. Chromium does disposal and delta compositing.
    const capacity = Math.max(1, Math.min(64, Math.floor((4 * 1024 * 1024) / (width * height))))
    const frames = new GifFrames(async () => {
      const data = await window.cutflow.gifBytes(id)
      return new ImageDecoder({ type: 'image/gif', data, preferAnimation: true })
    }, capacity)
    source = { frames, refs: 0 }
    active.set(id, source)
  }
  source.refs++
  const view = source.frames.subscribe(paint, fail)
  return {
    seek: view.seek,
    release() {
      view.remove()
      if (--source.refs === 0) {
        source.frames.close()
        active.delete(id)
      }
    },
  }
}
