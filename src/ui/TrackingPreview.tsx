import { useLayoutEffect, useRef } from 'react'
import { frameSize } from '../core/frameSize'
import { pictureRect, trackingAt } from '../core/tracking'
import { clipAt } from '../core/timeline'
import type { Project, Timeline } from '../core/types'
import type { Transport } from './common'
import type { PreviewFrames } from './previewFrames'

// Draw only the visible mask area. Reuse the player's decoder, including
// paused seeks. Composite previews and exports use the FFmpeg filter itself.
export function TrackingPreview({
  project,
  timeline,
  clock,
  frames,
}: {
  project: Project
  timeline: Timeline
  clock: Transport
  frames: PreviewFrames
}) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = root.current!
    const masks = timeline.effects?.filter((o) => o.tracking) ?? []
    const size = frameSize(project, 1080)
    const slots = masks.map((mask) => {
      const el = document.createElement('div')
      const canvas = document.createElement('canvas')
      const width = Number(mask.params!.width),
        height = Number(mask.params!.height)
      el.style.width = width + '%'
      el.style.height = height + '%'
      el.dataset.mask = mask.effect
      el.hidden = true
      if (mask.effect === 'mosaic') {
        const block = Number(mask.params!.block)
        canvas.width = Math.max(1, Math.round((size.width * width) / 100 / block))
        canvas.height = Math.max(1, Math.round((size.height * height) / 100 / block))
        el.append(canvas)
      }
      host.append(el)
      return { el, canvas, mask, width, height }
    })
    let source: HTMLVideoElement | undefined
    let previous = -1
    function draw(time: number) {
      const index = clipAt(timeline, time)
      const clip = timeline.clips[index]
      for (const { el, canvas, mask, width, height } of slots) {
        const active =
          clip &&
          time >= mask.start &&
          (time < mask.end || (mask.end === timeline.duration && time === mask.end))
        if (!active) {
          if (!el.hidden) el.hidden = true
          continue
        }
        if (el.hidden) el.hidden = false
        const track = mask.tracking!
        const p = trackingAt(track.keys, time - mask.start + (track.offset ?? 0))
        const x = Math.min(100 - width, Math.max(0, p.x - width / 2))
        const y = Math.min(100 - height, Math.max(0, p.y - height / 2))
        el.style.left = x + '%'
        el.style.top = y + '%'
        if (mask.effect === 'blur') {
          el.style.backdropFilter = 'blur(' + Math.max(2, Number(mask.params!.sigma) / 2) + 'px)'
          continue
        }
        // Never reveal the underlying shot through a supplemental picture.
        const composite =
          timeline.overlays?.some((o) => time >= o.start && time < o.end) ||
          timeline.effects?.some((o) => o.assetId && time >= o.start && time < o.end)
        const v = source
        canvas.hidden = !!composite || !v || v.seeking || v.readyState < 2 || previous !== index
        if (canvas.hidden || !v) continue
        const r = pictureRect(project, clip, time - clip.start)
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = 'black'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(
          v,
          ((r.x - x) * canvas.width) / width,
          ((r.y - y) * canvas.height) / height,
          (r.width * canvas.width) / width,
          (r.height * canvas.height) / height,
        )
      }
    }
    const stop = clock.subscribe(draw)
    const detach = frames.subscribe((v) => {
      source = v
      previous = clipAt(timeline, clock.time)
      draw(clock.time)
    })
    return () => {
      stop()
      detach()
      host.replaceChildren()
    }
  }, [project, timeline, clock, frames])
  return <div ref={root} className="tracking-preview" aria-hidden />
}
