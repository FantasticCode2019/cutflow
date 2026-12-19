import type { Asset } from '../types'
import { pictureSkills } from './picture'
import { motionSkills } from './motion'
import { inspectionSkills } from './inspection'
import { validateSkill, type SkillDefinition, type SkillRequest } from './schema'

export const skills: Record<string, SkillDefinition> = {
  ...motionSkills,
  ...pictureSkills,
  ...inspectionSkills,
}

export function skillDefinition(name: string) {
  if (!Object.hasOwn(skills, name)) throw Error('未注册的 FFmpeg 工具')
  return skills[name]
}

export function acceptsInput(tool: string, a: Asset) {
  const def = skillDefinition(tool)
  if (!def.maxInputs) return false
  if (tool === 'sequence') return !!a.still
  if (a.kind === 'audio') return !!def.allowAudio
  return !a.still || !!def.allowStill
}

export function skillInputs(tool: string, inputs: Asset[]) {
  const def = skillDefinition(tool)
  if (inputs.length < def.minInputs || inputs.length > def.maxInputs) throw Error('请检查素材数量')
  if (inputs.some((a) => !acceptsInput(tool, a))) throw Error('素材类型不适用，请重新选择')
}

// A tool command opens its parameter panel. It cannot start a write or
// supply paths, executable names or FFmpeg switches.
const aliases: Record<string, string> = {
  定格: 'freeze',
  倒放: 'reverse',
  片头补黑: 'pad',
  片尾补黑: 'pad',
  补黑: 'pad',
  生成渐变背景: 'background',
  纯色背景: 'background',
  渐变背景: 'background',
  拼接网格: 'grid',
  网格拼接: 'grid',
  多画面拼接: 'grid',
  自动去黑边: 'cropdetect',
  去黑边: 'cropdetect',
  自动检测黑边: 'cropdetect',
  矩形裁切: 'crop',
  区域裁切: 'crop',
  图片序列: 'sequence',
  全景展开: 'sphere',
  视频标签: 'metadata',
  封装章节: 'metadata',
  媒体元数据: 'metadata',
  生成交付报告: 'report',
  验证工具链: 'verify',
  媒体信息: 'probe',
  检查成片: 'check',
  生成联系表: 'look',
}
export function skillCommand(command: string): Pick<SkillRequest, 'tool' | 'params'> | undefined {
  const value = command
    .trim()
    .replace(/[。！!]+$/, '')
    .replace(/^(?:(?:请|帮我|打开|使用|添加|运行|工具(?!链)|技能|FFmpeg)[ ：:]*)+/i, '')
    .trim()
  const match = /^(?:画面)?定格\s*(\d+(?:\.\d+)?)\s*秒$/.exec(value)
  if (match)
    return { tool: 'freeze', params: { hold: validateSkill(skills.freeze, { hold: Number(match[1]) }).hold } }
  const tool = Object.hasOwn(aliases, value)
    ? aliases[value]
    : Object.keys(skills).find((id) => id === value.toLowerCase() || skills[id].title === value)
  if (!tool) return
  if (value === '片尾补黑') return { tool, params: { start: 0, end: 1 } }
  if (value === '片头补黑') return { tool, params: { start: 1, end: 0 } }
  if (value.includes('渐变')) return { tool, params: { mode: 'gradient' } }
  return { tool, params: {} }
}
