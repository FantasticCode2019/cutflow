import { basename, resolve } from 'node:path'
import { batchAssets } from '../core/mediaRoles'
import { delivery } from '../core/delivery'
import { exportWindow } from '../core/exportRange'
import { defaultEncoding, validateEncoding, type Encoding } from '../core/encoding'
import { frameSize, checkQuality, type Quality } from '../core/frameSize'
import { checkProject } from '../core/document'
import { prepareRecipe } from '../core/interchange'
import type { Project } from '../core/types'
import { batchExport } from '../desktop/delivery'
import { checkSources } from '../desktop/projectMedia'
import { exportWarning } from '../desktop/exportSpace'
import { render } from '../desktop/media/render'
import { cliFrames } from './frames'
import { fileName, invalid, object, text, type Outputs } from './io'

export const exportKeys = [
  'height',
  'fps',
  'codec',
  'quality',
  'bitrate',
  'hardware',
  'template',
  'start',
  'end',
]
export function exportOptions(p: Project, input: unknown) {
  const o = object(input, 'export', exportKeys)
  for (const k of ['height', 'fps', 'bitrate', 'start', 'end'])
    if (o[k] !== undefined && !Number.isFinite(o[k])) invalid(k + ' 应为数值')
  if (o.hardware !== undefined && typeof o.hardware !== 'boolean') invalid('hardware 应为布尔值')
  const quality = (o.height ?? 1080) as Quality
  checkQuality(quality)
  const encoding = validateEncoding({
    ...defaultEncoding,
    fps: o.fps ?? p.fps ?? defaultEncoding.fps,
    ...(o.codec !== undefined ? { codec: text(o.codec, 'codec') } : {}),
    ...(o.quality !== undefined ? { quality: text(o.quality, 'quality') } : {}),
    bitrate: o.bitrate,
    macHardware: o.hardware,
  } as Encoding)
  const id = o.template === undefined ? 'current' : text(o.template, 'template')
  if (
    (typeof o.start === 'number' && o.start < 0) ||
    (typeof o.end === 'number' && o.end <= Number(o.start ?? 0))
  )
    invalid('导出时间范围无效')
  return { id, ...delivery(p, id), quality, encoding, o }
}
export function renderSettings(p: Project, input: unknown) {
  const { id, template, project, quality, encoding, o } = exportOptions(p, input)
  const timeline = checkProject(p)
  const size = frameSize(project, quality)
  const selection =
    o.start !== undefined || o.end !== undefined
      ? ([o.start ?? 0, o.end ?? timeline.duration] as [number, number])
      : undefined
  if (selection) exportWindow(timeline.duration, encoding.fps, selection)
  return { id, template, project, timeline, quality, encoding, size, selection }
}
export async function movie(
  p: Project,
  path: string,
  options: unknown,
  out: Outputs,
  signal: AbortSignal,
  progress: (v: number) => void,
  batch = false,
  inputs?: string[],
) {
  const { id, template, project, timeline, quality, encoding, size, selection } = renderSettings(p, options)
  if (!batch && !timeline.duration) throw Error('没有可导出的画面')
  if (batch && selection) invalid('批量导出不能使用选区')
  const file = batch ? resolve(path) : fileName(path, '.mp4')
  await checkSources(batch ? { ...project, assets: batchAssets(project, inputs) } : project, batch, signal)
  const warning = await exportWarning(file, batch, project, quality, encoding, selection, inputs)
  if (warning) throw Error('请检查导出位置和磁盘余量 · ' + warning)
  if (batch) {
    const dir = await batchExport(p, file, quality, id, progress, signal, false, encoding, inputs)
    return { directory: dir, encoding }
  }
  const temp = await out.stage(file)
  const frames = await cliFrames(timeline, size, signal)
  const encoder = await render(project, timeline, temp, size, frames, progress, signal, {
    ...template,
    encoding,
    selection,
  })
  await checkSources(project, false, signal)
  return {
    file,
    size,
    encoding,
    encoder,
    selection,
    duration: selection ? selection[1] - selection[0] : timeline.duration,
  }
}
export async function recipe(p: Project, destination: string, out: Outputs) {
  const file = fileName(destination, '.json')
  const subtitle = file.slice(0, -5) + '.srt'
  const { conflicts, json, srt } = prepareRecipe(p, checkProject(p), basename(subtitle))
  if (!json) throw Error(conflicts.map((v) => v.reason).join('。'))
  if (srt) await out.write(subtitle, srt)
  await out.write(file, JSON.stringify(json, null, 2))
  return { file, subtitle: srt ? subtitle : undefined }
}
