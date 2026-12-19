import { memo, useLayoutEffect, useRef } from 'react'
import type { Asset, Clip } from '../core/types'

// One pair of observers per scroll view. Entering the overscan margin
// warms the canvas before scrolling reveals it. Leaving it releases pixels.
function viewport(root: Element) {
  const draws = new Map<Element, (w: number, h: number) => void>()
  const resize = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) draws.get(target)?.(contentRect.width, contentRect.height)
  })
  const visible = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!draws.has(target)) continue
        const canvas = target as HTMLCanvasElement
        if (isIntersecting) resize.observe(canvas)
        else {
          resize.unobserve(canvas)
          canvas.width = canvas.height = 0
        }
      }
    },
    { root, rootMargin: '0px 240px' },
  )
  return { draws, resize, visible }
}
const views = new WeakMap<Element, ReturnType<typeof viewport>>()
function observe(canvas: HTMLCanvasElement, draw: (w: number, h: number) => void) {
  const root = canvas.closest('.scrubber')!
  const group = views.get(root) ?? viewport(root)
  views.set(root, group)
  group.draws.set(canvas, draw)
  group.visible.observe(canvas)
  return () => {
    group.draws.delete(canvas)
    group.visible.unobserve(canvas)
    group.resize.unobserve(canvas)
    if (!group.draws.size) {
      group.visible.disconnect()
      group.resize.disconnect()
      views.delete(root)
    }
  }
}

type Source = { asset: Asset; clip: Clip }
const strips = new WeakMap<Asset, HTMLImageElement>()
export const Thumbnails = memo(function Thumbnails({ strip, asset, clip }: Source & { strip: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    const bitmap = strips.get(asset) ?? new Image()
    if (bitmap.src !== strip) bitmap.src = strip
    strips.set(asset, bitmap)
    const draw = () => {
      if (!bitmap.naturalWidth || !canvas.width) return
      const ctx = canvas.getContext('2d')!
      const count = canvas.width / 128
      for (let i = 0; i < count; i++) {
        const point = clip.in + ((clip.out - clip.in) * (i + 0.5)) / count
        const tile = Math.max(0, Math.min(7, Math.floor((point / asset.duration) * 8)))
        ctx.drawImage(bitmap, tile * 128, 0, 128, 72, i * 128, 0, 128, 72)
      }
    }
    const stop = observe(canvas, (width, height) => {
      const count = Math.max(1, Math.min(96, Math.ceil(width / Math.max(1, (height * 16) / 9))))
      canvas.width = count * 128
      canvas.height = 72
      draw()
    })
    bitmap.addEventListener('load', draw)
    return () => {
      stop()
      bitmap.removeEventListener('load', draw)
    }
  }, [asset, clip, strip])
  return <canvas width="0" height="0" ref={ref} />
})

export const Wave = memo(function Wave({
  asset,
  clip,
  peaks,
  width,
}: Source & { peaks?: number[]; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const tiny = width < 8
  useLayoutEffect(() => {
    if (tiny || !peaks?.length) return
    const canvas = ref.current!
    return observe(canvas, (w) => {
      canvas.width = Math.max(1, Math.min(Math.round(w * 2), 8192))
      canvas.height = 72
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = getComputedStyle(canvas).color
      const start = (clip.in / asset.duration) * peaks.length
      const span = ((clip.out - clip.in) / asset.duration) * peaks.length
      for (let x = 0; x < canvas.width; x += 5) {
        const begin = Math.floor(start + (span * x) / canvas.width)
        const end = Math.ceil(start + (span * Math.min(x + 5, canvas.width)) / canvas.width)
        let peak = 0
        for (let i = begin; i < end; i++) peak = Math.max(peak, peaks[i] ?? 0)
        const h = Math.min(34, Math.max(1, Math.sqrt(peak) * 32 * clip.volume))
        ctx.fillRect(x, 36 - h, 3, 2 * h)
      }
    })
  }, [asset, clip, peaks, tiny])
  if (!peaks?.length) return null
  // At overview scale a whole cut may be only one display pixel.
  if (tiny) {
    const begin = Math.floor((clip.in / asset.duration) * peaks.length)
    const end = Math.ceil((clip.out / asset.duration) * peaks.length)
    let peak = 0
    for (let i = begin; i < end; i++) peak = Math.max(peak, peaks[i] ?? 0)
    const height = Math.max(2, Math.sqrt(peak) * 90 * clip.volume)
    return (
      <span
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          background: 'currentColor',
          top: 50 - height / 2 + '%',
          height: height + '%',
        }}
      />
    )
  }
  return <canvas width="0" height="0" ref={ref} />
})
