import { busNames, validateMixer, type AudioBus, type Mixer } from './mixer'
import type { Project } from './types'
import { compile } from './timeline'
const buses = Object.keys(busNames) as AudioBus[]
export function applyMix(p: Project, mixer: Mixer | undefined, shifts: Record<string, number>) {
  if (mixer) validateMixer(mixer)
  const pending = new Set(Object.keys(shifts))
  const operations = p.operations.map((op) => {
    if (!pending.has(op.id) || !op.detached || op.kind !== 'music') return op
    pending.delete(op.id)
    const seconds = shifts[op.id]
    if (!Number.isFinite(seconds) || Math.abs(seconds) > 30) throw Error('分离音频时间偏移须在正负 30 秒内')
    const next = { ...op }
    if (seconds) next.audioShift = seconds
    else delete next.audioShift
    return next
  })
  if (pending.size) throw Error('找不到分离音频')
  const clean: Mixer = {}
  for (const bus of buses) {
    const c = mixer?.[bus]
    if (c && (c.gain !== 1 || c.muted || c.solo || c.keys.length)) clean[bus] = c
  }
  const next = { ...p, operations, mixer: Object.keys(clean).length ? clean : undefined }
  const shifted = Object.keys(shifts).filter((id) => shifts[id] !== 0)
  if (shifted.length) {
    const visible = new Set(compile(next).music.map((take) => take.id))
    if (shifted.some((id) => !visible.has(id))) throw Error('分离音频已超出成片范围，请减小偏移')
  }
  return next
}
