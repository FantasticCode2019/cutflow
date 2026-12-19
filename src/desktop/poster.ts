import { nativeImage } from 'electron'
import { describePoster, posterSize } from '../core/visual'

// Reuse the cached JPEG, never open another video decoder or persist the descriptor.
export function analyzePoster(poster?: string) {
  if (!poster) return
  try {
    const image = nativeImage.createFromDataURL(poster)
    if (image.isEmpty()) return
    return describePoster(image.resize({ ...posterSize, quality: 'good' }).toBitmap())
  } catch {
    // Failure to decode an optional thumbnail must not prevent an import.
    return
  }
}
