import { useLayoutEffect, useRef } from 'react'
import type { Asset, Overlay } from '../core/types'
import type { Transport } from './common'
import { gifFrameAt, watchGif } from './gifFrames'

export function GifPreview({
  shot,
  clock,
  fail,
}: {
  shot: Overlay & { asset: Asset }
  clock: Transport
  fail: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { asset, start, end, mediaOffset = 0, layer } = shot
  const repeat = !!layer?.sticker
  useLayoutEffect(() => {
    const el = canvas.current!
    const context = el.getContext('2d')
    const starts = asset.gifFrameTimes
    if (!context || !starts?.length) return fail()
    // Replace all pixels including transparent areas left behind by a
    // preceding pose. CSS applies the same transform as all other layers.
    context.globalCompositeOperation = 'copy'
    const view = watchGif(
      asset,
      (image, index) => {
        context.drawImage(image, 0, 0, el.width, el.height)
        el.dataset.gifFrame = String(index)
      },
      fail,
    )
    const stop = clock.subscribe((now) => {
      if (now < start || now >= end) return
      view.seek(gifFrameAt(starts, asset.duration, now - start + mediaOffset, repeat))
    })
    return () => {
      stop()
      view.release()
    }
  }, [asset.id, start, end, mediaOffset, repeat, clock])
  return <canvas className="gif-preview" ref={canvas} width={asset.width} height={asset.height} aria-hidden />
}
