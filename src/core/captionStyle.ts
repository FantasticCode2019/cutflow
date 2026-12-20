import type { Operation, Project } from './types'

export const captionFonts = { sans: '黑体', serif: '宋体', mono: '等宽' }
export type CaptionScope = 'single' | 'speaker' | 'all'
// Sizes in pixels on a 1080px short edge. Positions describe the text block's
// center before fitting into the title-safe area, as percentages of the frame.
export const captionRanges = {
  size: [16, 180],
  strokeWidth: [0, 18],
  backgroundOpacity: [0, 100],
  lineHeight: [1, 2],
  x: [0, 100],
  y: [0, 100],
  safeArea: [0, 25],
} as const
export type CaptionStyle = Record<keyof typeof captionRanges, number> & {
  font: keyof typeof captionFonts
  color: string
  strokeColor: string
  backgroundColor: string
}

const classic: CaptionStyle = {
  font: 'sans',
  color: '#ffffff',
  size: 64,
  strokeWidth: 8,
  strokeColor: '#000000',
  backgroundColor: '#101114',
  backgroundOpacity: 0,
  lineHeight: 1.35,
  x: 50,
  y: 87,
  safeArea: 6,
}
const emphasis: CaptionStyle = {
  ...classic,
  color: '#d0faa5',
  size: 90,
  strokeWidth: 11,
  lineHeight: 1.22,
  y: 50,
}
export const defaultCaptionStyle = (pop?: boolean) => (pop ? emphasis : classic)

export type CaptionPreset = { name: string; style: CaptionStyle }
export const captionPresets: CaptionPreset[] = [
  { name: '经典白字', style: classic },
  {
    name: '电影对白',
    style: { ...classic, font: 'serif', size: 56, color: '#fff1bf', strokeWidth: 4, y: 89 },
  },
  { name: '访谈黑底', style: { ...classic, strokeWidth: 0, backgroundOpacity: 76, y: 83 } },
  { name: '醒目大字', style: { ...emphasis, color: '#ffdc48', strokeWidth: 14 } },
]

export function validateCaptionStyle(value: unknown): asserts value is CaptionStyle {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== Object.keys(classic).length ||
    Object.keys(value).some((k) => !Object.hasOwn(classic, k))
  )
    throw Error('字幕样式字段无效')
  const style = value as CaptionStyle
  if (typeof style.font !== 'string' || !Object.hasOwn(captionFonts, style.font)) throw Error('字幕字体无效')
  for (const color of [style.color, style.strokeColor, style.backgroundColor])
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw Error('字幕颜色应为 #RRGGBB')
  for (const key of Object.keys(captionRanges) as (keyof typeof captionRanges)[]) {
    const [min, max] = captionRanges[key]
    if (!Number.isFinite(style[key]) || style[key] < min || style[key] > max)
      throw Error(`字幕样式 ${key} 应在 ${min} 到 ${max} 之间`)
  }
}

export function captionSpeaker(p: Project, op: Operation) {
  return op.cueId ? p.transcript?.find((cue) => cue.id === op.cueId)?.speaker : undefined
}

// Update the edited operation once. Only visual attributes are shared with
// other captions, leaving links, words, time ranges and pop animations intact.
export function applyCaptionStyle(p: Project, edit: Operation, scope: CaptionScope = 'single'): Operation[] {
  const speaker = scope === 'speaker' ? captionSpeaker(p, edit) : undefined
  if (scope === 'speaker' && !speaker) throw Error('这句字幕没有关联说话人')
  const cues = speaker
    ? new Set(p.transcript?.filter((c) => c.speaker === speaker).map((c) => c.id))
    : undefined
  let exists = false
  const operations = p.operations.map((op) => {
    if (op.id === edit.id) {
      exists = true
      return edit
    }
    if (
      edit.kind !== 'caption' ||
      op.kind !== 'caption' ||
      (scope !== 'all' && !(op.cueId && cues?.has(op.cueId)))
    )
      return op
    const next = { ...op }
    if (edit.captionStyle) next.captionStyle = edit.captionStyle
    else delete next.captionStyle
    return next
  })
  if (!exists) operations.push(edit)
  return operations
}
