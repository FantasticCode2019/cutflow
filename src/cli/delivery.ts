import { basename, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { validSegmentSeconds, type SegmentProgress } from '../core/segments'
import { segmentFolder } from '../desktop/segmentCache'
import { batchAssets } from '../core/mediaRoles'
import { delivery } from '../core/delivery'
import { exportWindow } from '../core/exportRange'
import { exportPreflight } from '../core/exportPreflight'
import { defaultEncoding, validateEncoding, type Encoding } from '../core/encoding'
import { frameSize, checkQuality, type Quality } from '../core/frameSize'
import { checkProject } from '../core/document'
import { prepareRecipe } from '../core/interchange'
import type { Project } from '../core/types'
import { batchExport } from '../desktop/delivery'
import { checkSources } from '../desktop/projectMedia'
import { exportWarning } from '../desktop/exportSpace'
import { renderDelivery } from '../desktop/segmentedExport'
import { movieSources } from '../desktop/media/renderInputs'
import { qualityVersion } from '../desktop/qualityScan'
import { inspectMovies, type InspectionTarget } from './inspection'
import { cliFrames } from './frames'
import { CliError, fileName, invalid, object, text, type Outputs } from './io'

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
function deliveryOptions(p: Project, input: unknown) {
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
  return { id, ...delivery(p, id), quality, encoding, o }
}
export function exportOptions(p: Project, input: unknown) {
  const settings = deliveryOptions(p, input)
  const { o } = settings
  if (
    (typeof o.start === 'number' && o.start < 0) ||
    (typeof o.end === 'number' && o.end <= Number(o.start ?? 0))
  )
    invalid('导出时间范围无效')
  return settings
}
function planned(settings: ReturnType<typeof deliveryOptions>) {
  const { id, template, project, quality, encoding, o } = settings
  const timeline = checkProject(project)
  const size = frameSize(project, quality)
  const selection =
    o.start !== undefined || o.end !== undefined
      ? ([o.start ?? 0, o.end ?? timeline.duration] as [number, number])
      : undefined
  return { id, template, project, timeline, quality, encoding, size, selection }
}
export function renderSettings(p: Project, input: unknown) {
  const settings = planned(exportOptions(p, input))
  if (settings.selection) exportWindow(settings.timeline.duration, settings.encoding.fps, settings.selection)
  return settings
}
export function preflight(p: Project, input: unknown) {
  // Bad ranges belong in the checklist too, including a valid time interval
  // that contains no frames at the selected export rate.
  const { id, project, timeline, encoding, size, selection } = planned(deliveryOptions(p, input))
  const issues = exportPreflight(project, timeline, size, encoding.fps, selection)
  return {
    revision: p.revision,
    template: id,
    size,
    encoding,
    duration: timeline.duration,
    selection,
    issues,
    canExport: !issues.some((issue) => issue.blocking),
    needsReview: issues.length > 0,
  }
}
function segmentDirectory() {
  const custom = process.env.CUTFLOW_SEGMENT_DIR?.trim()
  if (custom) return resolve(custom)
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : join(homedir(), 'Library', 'Application Support')
  return join(base, 'Cutflow', 'export-queue-v1', segmentFolder)
}

export async function movie(
  p: Project,
  path: string,
  options: unknown,
  out: Outputs,
  signal: AbortSignal,
  progress: (v: number) => void,
  {
    batch = false,
    inputs,
    inspect = false,
    segmentSeconds,
  }: { batch?: boolean; inputs?: string[]; inspect?: boolean; segmentSeconds?: number } = {},
) {
  const { id, template, project, timeline, quality, encoding, size, selection } = renderSettings(p, options)
  if (segmentSeconds !== undefined && (batch || !validSegmentSeconds(segmentSeconds)))
    invalid('--segment-seconds 需为 10 至 600 的整数秒，仅支持单个成片', 'segment-seconds')
  if (!batch && !timeline.duration) throw Error('没有可导出的画面')
  if (batch && selection) invalid('批量导出不能使用选区')
  const file = batch ? resolve(path) : fileName(path, '.mp4')
  // The CLI renderer sees only a staging path. An unused offline original
  // must not become the target of the final publication in its absence.
  const key = (path: string) => resolve(path).normalize('NFC').toLowerCase()
  if (!batch && project.assets.some((asset) => asset.offline && key(file) === key(asset.path)))
    throw new CliError('CONFLICT', '导出位置与离线原片路径相同，请选择新文件', 3)
  const assets = batch
    ? batchAssets(project, inputs)
    : movieSources(project.assets, timeline, encoding.fps, selection)
  await checkSources({ ...project, assets }, true, signal)
  const warning = await exportWarning(file, batch, project, quality, encoding, selection, inputs)
  if (warning) throw Error('请检查导出位置和磁盘余量 · ' + warning)
  const rendered = (v: number) => progress(inspect ? v * 0.8 : v)
  const inspected = async (targets: InspectionTarget[]) =>
    inspect
      ? {
          inspection: await inspectMovies(targets, signal, (v) => progress(0.8 + 0.2 * v), {
            afterExport: true,
          }),
        }
      : {}
  if (batch) {
    const files: InspectionTarget[] = []
    // Capture each movie at publication. A later render may take hours.
    const dir = await batchExport(
      p,
      file,
      quality,
      id,
      rendered,
      signal,
      false,
      encoding,
      inputs,
      inspect ? (path) => files.push({ file: path, published: qualityVersion(path) }) : undefined,
    )
    return { directory: dir, encoding, ...(await inspected(files)) }
  }
  const temp = await out.stage(file)
  const frames = await cliFrames(timeline, size, signal)
  let segments: SegmentProgress | undefined
  const encoder = await renderDelivery(
    project,
    timeline,
    temp,
    size,
    frames,
    rendered,
    signal,
    {
      ...template,
      encoding,
      selection,
    },
    segmentSeconds
      ? {
          seconds: segmentSeconds,
          directory: segmentDirectory(),
          report: (state) => {
            segments = state
          },
        }
      : undefined,
  )
  if (segments?.stage === 'join') segments.stage = 'complete'
  const inspection = await inspected([{ file, staged: temp }])
  await checkSources({ ...project, assets }, true, signal)
  return {
    file,
    size,
    encoding,
    encoder,
    selection,
    duration: selection ? selection[1] - selection[0] : timeline.duration,
    ...(segments ? { segments } : {}),
    ...inspection,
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
