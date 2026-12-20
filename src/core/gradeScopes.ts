// Scopes use the full-range display RGB of the graded frame. For Rec. 709
// Y'CbCr, the furthest primaries reach a chroma radius just under 0.6.
// Share the projection between sampled pixels and vectorscope targets.
export function scopePoint(r: number, g: number, b: number) {
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return {
    luma: y / 255,
    x: 0.5 + (b - y) / (255 * 2 * 0.9278 * 1.2),
    y: 0.5 - (r - y) / (255 * 2 * 0.7874 * 1.2),
  }
}

function bins(width: number, height: number) {
  return { width, height, counts: new Uint32Array(width * height) }
}

export function gradeScopes({ width, height, data }: Pick<ImageData, 'width' | 'height' | 'data'>) {
  // Keep odd heights so neutral grey falls on the exact centre line.
  const wave = bins(Math.min(width, 320), 129)
  const vector = bins(161, 161)
  let low = 1,
    high = 0
  for (let row = 0, i = 0; row < height; row++) {
    for (let col = 0; col < width; col++, i += 4) {
      if (!data[i + 3]) continue
      const { luma, x, y } = scopePoint(data[i], data[i + 1], data[i + 2])
      low = Math.min(low, luma)
      high = Math.max(high, luma)
      const column = Math.floor((col * wave.width) / width)
      wave.counts[Math.round((1 - luma) * (wave.height - 1)) * wave.width + column]++
      vector.counts[Math.round(y * (vector.height - 1)) * vector.width + Math.round(x * (vector.width - 1))]++
    }
  }
  if (low > high) return
  return { wave, vector, min: Math.round(low * 100), max: Math.round(high * 100) }
}
