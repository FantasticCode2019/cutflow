import type { Asset } from '../types'

type Field =
  | { type: 'number'; label: string; initial: number; min: number; max: number; step: number }
  | { type: 'choice'; label: string; initial: string; choices: Record<string, string> }
  | { type: 'text'; label: string; initial: string; max: number; multiline: boolean }
  | { type: 'color'; label: string; initial: string }

export const num = (label: string, initial: number, min: number, max: number, step = 1): Field => ({
  type: 'number',
  label,
  initial,
  min,
  max,
  step,
})
export const choice = (label: string, choices: Record<string, string>, initial: string): Field => ({
  type: 'choice',
  label,
  initial,
  choices,
})
export const text = (label: string, initial = '', max = 200, multiline = false): Field => ({
  type: 'text',
  label,
  initial,
  max,
  multiline,
})
export const color = (label: string, initial = '#225588'): Field => ({ type: 'color', label, initial })

export type SkillDefinition = {
  title: string
  info: string
  group: string
  fields: Record<string, Field>
  minInputs: number
  maxInputs: number
  output: 'video' | 'html' | 'analysis' | 'png'
  allowAudio?: boolean
  allowStill?: boolean
}
export type SkillParams = Record<string, string | number>
export type SkillTask = {
  tool: string
  inputs: Asset[]
  params: SkillParams
  output: string
  signal: AbortSignal
}
export type SkillFinding = {
  message: string
  rect?: { x: number; y: number; width: number; height: number }
}
export type SkillRequest = { tool: string; ids: string[]; params: SkillParams; previewAt?: number }
export type SkillResult = SkillFinding & { file?: string; asset?: Asset; frame?: string }

export function validateSkill(def: SkillDefinition, params: unknown): SkillParams {
  if (
    !params ||
    typeof params !== 'object' ||
    Object.getPrototypeOf(params) !== Object.prototype ||
    Object.keys(params).some((key) => !Object.hasOwn(def.fields, key))
  )
    throw Error('无法识别的工具参数')
  const values: SkillParams = {}
  for (const [key, field] of Object.entries(def.fields)) {
    const value: unknown = Object.hasOwn(params, key) ? (params as SkillParams)[key] : field.initial
    const error = () => Error('请检查' + field.label + '的参数')
    if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < field.min || value > field.max)
        throw error()
      const ticks = (value - field.min) / field.step
      if (Math.abs(ticks - Math.round(ticks)) > 1e-6) throw error()
    } else {
      if (typeof value !== 'string') throw error()
      if (field.type === 'choice' && !Object.hasOwn(field.choices, value)) throw error()
      if (field.type === 'color' && !/^#[\da-f]{6}$/i.test(value)) throw error()
      if (
        field.type === 'text' &&
        (value.length > field.max ||
          /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) ||
          (!field.multiline && /[\n\r]/.test(value)))
      )
        throw error()
    }
    values[key] = value
  }
  return values
}
