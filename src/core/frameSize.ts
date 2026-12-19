import type { Project } from './types'

export type Quality = 720 | 1080 | 2160
export function checkQuality(value: Quality) {
  if (value !== 720 && value !== 1080 && value !== 2160) throw Error('无效的画面尺寸')
}

export function frameSize(project: Project, quality: Quality | 360) {
  const first = project.assets.find((a) => a.id === project.sequence[0])
  const ratio =
    project.ratio === 'original' && first
      ? first.width / first.height
      : project.ratio === '1:1'
        ? 1
        : project.ratio === '9:16'
          ? 9 / 16
          : 16 / 9
  const side = Math.round((quality * 16) / 9)
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
  return ratio >= 1
    ? { width: even(Math.min(side, quality * ratio)), height: even(Math.min(side / ratio, quality)) }
    : { width: even(Math.min(side * ratio, quality)), height: even(Math.min(side, quality / ratio)) }
}
