import { compileGrade, gradeLevels, type Grade } from './grade'

// FFmpeg's lut3d uses the same 33^3 lattice and tetrahedral interpolation.
// A given source pixel always uses the same four vertices. Locate those
// vertices once, then recompute only colors used by this frame on each drag.
const side = gradeLevels,
  cells = side - 1,
  plane = side * side
const lower = Uint8Array.from({ length: 256 }, (_, n) => Math.min(cells - 1, Math.floor((n * cells) / 255)))
const fraction = Uint8Array.from(lower, (lo, n) => n * cells - lo * 255)

export function prepareDraft(data: Uint8ClampedArray) {
  const nodes = new Uint16Array(data.length)
  const weights = new Uint8Array(data.length)
  const visited = new Uint8Array(plane * side)
  const active: number[] = []
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2]
    const origin = lower[r] + side * lower[g] + plane * lower[b]
    let x = fraction[r],
      y = fraction[g],
      z = fraction[b]
    let dx = 1,
      dy = side,
      dz = plane
    // Sort the three fractional coordinates to find the tetrahedron.
    if (x < y) {
      ;[x, y] = [y, x]
      ;[dx, dy] = [dy, dx]
    }
    if (y < z) {
      ;[y, z] = [z, y]
      ;[dy, dz] = [dz, dy]
    }
    if (x < y) {
      ;[x, y] = [y, x]
      ;[dx, dy] = [dy, dx]
    }
    nodes[i] = origin
    nodes[i + 1] = origin + dx
    nodes[i + 2] = origin + dx + dy
    nodes[i + 3] = origin + dx + dy + dz
    weights[i] = 255 - x
    weights[i + 1] = x - y
    weights[i + 2] = y - z
    weights[i + 3] = z
    for (let j = i; j < i + 4; j++) {
      const id = nodes[j]
      if (!visited[id]) {
        active.push(id)
        visited[id] = 1
      }
    }
  }
  const palette = new Float32Array(plane * side * 3)
  return (value: Grade) => {
    const sample = compileGrade(value)
    const pixels = new Uint8ClampedArray(data.length)
    const step = 255 / cells
    for (const id of active) {
      const rgb = sample(
        (id % side) * step,
        (Math.floor(id / side) % side) * step,
        Math.floor(id / plane) * step,
      )
      palette[id * 3] = rgb[0]
      palette[id * 3 + 1] = rgb[1]
      palette[id * 3 + 2] = rgb[2]
    }
    for (let i = 0; i < data.length; i += 4) {
      const a = 3 * nodes[i],
        b = 3 * nodes[i + 1],
        c = 3 * nodes[i + 2],
        d = 3 * nodes[i + 3]
      for (let j = 0; j < 3; j++) {
        pixels[i + j] =
          (palette[a + j] * weights[i] +
            palette[b + j] * weights[i + 1] +
            palette[c + j] * weights[i + 2] +
            palette[d + j] * weights[i + 3]) /
          255
      }
      pixels[i + 3] = data[i + 3]
    }
    return pixels
  }
}
