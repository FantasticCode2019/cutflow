import { descriptions, keyWidth, keyHeight, type KeyFrame, type Shot } from '../core/creative'

function jpeg(frame: KeyFrame) {
  const canvas = document.createElement('canvas')
  canvas.width = keyWidth
  canvas.height = keyHeight
  const ctx = canvas.getContext('2d')!
  const image = ctx.createImageData(keyWidth, keyHeight)
  image.data.set(frame.pixels)
  ctx.putImageData(image, 0, 0)
  return canvas.toDataURL('image/jpeg', 0.84)
}

export async function buildSceneIndex(assetId: string, part: number, progress: (text?: string) => void) {
  const { frames, token } = await window.cutflow.storyboard(assetId, part)
  progress()
  const next: Shot[] = []
  const batchId = crypto.randomUUID()
  for (let i = 0; i < frames.length; i += 8) {
    progress('正在理解镜头 · ' + (i + 1) + ' – ' + Math.min(i + 8, frames.length) + ' / ' + frames.length)
    const batch = frames.slice(i, i + 8)
    const result = await window.cutflow.intelligence('scenes', {
      frames: batch.map(({ time }, k) => ({ id: i + k + 1, time })),
      images: batch.map(jpeg),
      batchId,
      totalFrames: frames.length,
    })
    progress()
    next.push(...descriptions(result, batch, i + 1))
  }
  progress()
  const saved = await window.cutflow.sceneIndex(assetId, part, { token, shots: next })
  progress()
  return saved.shots
}
