// A single callback fans out a decoded video frame. Only visible mirrors
// subscribe. An idle track has no callbacks, timers or drawing work.
type Paint = (source: HTMLVideoElement) => void
export class PreviewFrames {
  private source?: HTMLVideoElement
  private listeners = new Set<Paint>()
  private pending?: number

  setSource(source?: HTMLVideoElement) {
    if (this.source === source) return
    this.detach()
    this.source = source
    if (this.listeners.size) this.attach()
  }

  subscribe(paint: Paint) {
    this.listeners.add(paint)
    if (this.listeners.size === 1) this.attach()
    else {
      const v = this.ready()
      if (v) paint(v)
    }
    return () => {
      this.listeners.delete(paint)
      if (!this.listeners.size) this.detach()
    }
  }

  private ready() {
    const v = this.source
    return v && v.readyState >= 2 && !v.seeking && v.currentSrc === v.src ? v : undefined
  }

  private paint = () => {
    const v = this.ready()
    if (v) for (const draw of this.listeners) draw(v)
  }

  private attach() {
    const video = this.source
    if (!video) return
    // A paused seek can finish without a subsequent animation tick.
    video.addEventListener('loadeddata', this.paint)
    video.addEventListener('seeked', this.paint)
    this.paint()
    const draw = () => {
      if (this.source !== video || !this.listeners.size) return
      this.paint()
      this.pending = video.requestVideoFrameCallback(draw)
    }
    this.pending = video.requestVideoFrameCallback(draw)
  }

  private detach() {
    const video = this.source
    if (!video) return
    video.removeEventListener('loadeddata', this.paint)
    video.removeEventListener('seeked', this.paint)
    if (this.pending !== undefined) video.cancelVideoFrameCallback(this.pending)
    this.pending = undefined
  }
}
