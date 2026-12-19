import type { Asset } from './types'

export type Visual = {
  tags: string[]
  // 4 × 3 regional RGB means and a normalized distribution of broad colors.
  cells: number[]
  palette: number[]
}

export const posterSize = { width: 32, height: 18 }
const colors = ['红色', '橙色', '黄色', '绿色', '青色', '蓝色', '紫色', '粉色', '黑色', '灰色', '白色']
const hueLimits = [16, 43, 70, 159, 195, 257, 294, 345, 360]
export const visualTags = ['暖色', '冷色', '明亮', '昏暗', '鲜艳', '黑白', '高反差', ...colors]

function color(r: number, g: number, b: number) {
  const peak = Math.max(r, g, b)
  const chroma = peak - Math.min(r, g, b)
  if (chroma < 22 || peak < 36) return peak < 55 ? 8 : peak < 200 ? 9 : 10
  const hue = peak === r ? (g - b) / chroma : peak === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma
  const degrees = (360 + hue * 60) % 360
  return hueLimits.findIndex((limit) => degrees < limit) % 8
}

/** Electron's native bitmap on the two supported platforms is BGRA. */
export function describePoster(bitmap: Uint8Array): Visual | undefined {
  const { width, height } = posterSize
  if (bitmap.length !== width * height * 4) return
  // Trim only paired, almost-black borders. A dark sky or foreground alone is part of the picture.
  function border(count: number, length: number, step: number, stride: number) {
    function black(line: number) {
      for (let i = 0; i < length; i++) {
        const pos = (line * step + i * stride) * 4
        if (Math.max(bitmap[pos], bitmap[pos + 1], bitmap[pos + 2]) > 18) return false
      }
      return true
    }
    let n = 0
    while (n < Math.floor(count / 3) && black(n) && black(count - n - 1)) n++
    return n
  }
  const x0 = border(width, height, 1, width)
  const y0 = border(height, width, width, 1)
  const w = width - x0 * 2,
    h = height - y0 * 2,
    count = w * h
  const palette = Array<number>(colors.length).fill(0)
  const cells = Array<number>(36).fill(0)
  const sizes = Array<number>(12).fill(0)
  let light = 0,
    square = 0,
    warmth = 0,
    chroma = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = ((y + y0) * width + x + x0) * 4
      const b = bitmap[i],
        g = bitmap[i + 1],
        r = bitmap[i + 2]
      const luma = r * 0.299 + g * 0.587 + b * 0.114
      light += luma
      square += luma * luma
      warmth += r - b
      chroma += Math.max(r, g, b) - Math.min(r, g, b)
      palette[color(r, g, b)]++
      const cell = Math.floor((y * 3) / h) * 4 + Math.floor((x * 4) / w)
      cells[cell * 3] += r
      cells[cell * 3 + 1] += g
      cells[cell * 3 + 2] += b
      sizes[cell]++
    }
  }
  const tags: string[] = []
  if (warmth / count >= 15) tags.push('暖色')
  if (warmth / count <= -15) tags.push('冷色')
  if (light / count >= 155) tags.push('明亮')
  if (light / count <= 85) tags.push('昏暗')
  if (chroma / count >= 85) tags.push('鲜艳')
  if (chroma / count <= 9) tags.push('黑白')
  if (square / count - (light / count) ** 2 >= 65 ** 2) tags.push('高反差')
  // Ignore isolated accents and avoid labelling a whole shot black for moderate shadows.
  colors.forEach((name, i) => {
    if (palette[i] / count >= (i < 8 ? 0.18 : 0.42)) tags.push(name)
  })
  return {
    tags,
    cells: cells.map((v, i) => Math.round(v / sizes[Math.floor(i / 3)])),
    palette: palette.map((v) => Math.round((v * 255) / count)),
  }
}

/** Lower means closer. Weight spatial layout more than hue classification near bin boundaries. */
export function visualDistance(a: Visual, b: Visual) {
  const delta = (x: number[], y: number[]) => x.reduce((sum, n, i) => sum + Math.abs(n - y[i]), 0)
  return (0.8 * delta(a.cells, b.cells)) / a.cells.length + (0.2 * delta(a.palette, b.palette)) / 2
}

const aliases: Record<string, string> = {
  暗色: '昏暗',
  偏暗: '昏暗',
  偏亮: '明亮',
  鲜亮: '鲜艳',
  暖调: '暖色',
  冷调: '冷色',
  高对比度: '高反差',
  高饱和: '鲜艳',
  warm: '暖色',
  cool: '冷色',
  bright: '明亮',
  dark: '昏暗',
  vivid: '鲜艳',
  monochrome: '黑白',
  red: '红色',
  orange: '橙色',
  yellow: '黄色',
  green: '绿色',
  cyan: '青色',
  blue: '蓝色',
  purple: '紫色',
  pink: '粉色',
  black: '黑色',
  gray: '灰色',
  grey: '灰色',
  white: '白色',
}
const chinese = [...visualTags, ...Object.keys(aliases).filter((word) => !/^[a-z]/.test(word))]
const term = new RegExp('(?:' + chinese.join('|') + ')(?:调|系)?|[a-z]+', 'gi')

function readTags(text: string) {
  const result = new Set<string>()
  const rest = text.toLowerCase().replace(term, (word) => {
    const tag = Object.hasOwn(aliases, word) ? aliases[word] : word.replace(/[调系]$/, '')
    if (!visualTags.includes(tag)) return word
    result.add(tag)
    return ''
  })
  return { tags: [...result], rest }
}

/** Match broad visual cues in a transcript, never infer objects or locations. */
export function visualMentions(text: string): string[] {
  return readTags(text).tags
}

// Only consume a complete visual phrase. Never turn an unrecognized edit into an automatic overlay.
export function visualPhrase(text: string) {
  const { tags, rest } = readTags(text.trim().replace(/的$/, ''))
  return tags.length && !rest.trim() ? tags : undefined
}

export function searchAssets(assets: Asset[], query: string, filter: string, tag: string, reference?: Asset) {
  const needle = query.trim().toLowerCase()
  const tokens = needle.split(/\s+/).map((word) => ({ word, tags: visualPhrase(word) }))
  const result = assets.filter((asset) => {
    if (filter !== '全部' && filter !== (asset.still ? '图片' : asset.kind === 'video' ? '视频' : '音频'))
      return false
    if (reference?.visual && (asset.id === reference.id || !asset.visual)) return false
    if (tag && !asset.visual?.tags.includes(tag)) return false
    const name = asset.name.toLowerCase()
    return (
      name.includes(needle) ||
      tokens.every(
        ({ word, tags }) => name.includes(word) || tags?.every((t) => asset.visual?.tags.includes(t)),
      )
    )
  })
  if (!reference?.visual) return result
  const source = reference.visual
  return result
    .map((asset) => ({ asset, distance: visualDistance(source, asset.visual!) }))
    .sort((a, b) => a.distance - b.distance)
    .map(({ asset }) => asset)
}
