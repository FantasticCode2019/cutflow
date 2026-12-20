import { resolve } from 'node:path'
import { needsReview, qualityThresholds, setIntentional } from '../core/quality'
import { ParameterError, shape, validateParameters } from '../core/parameters'
import { validMedia } from '../desktop/assetRegistry'
import { qualityVersion, scanQuality } from '../desktop/qualityScan'
import { CliError, invalid } from './io'

export type InspectionTarget = {
  file: string
  staged?: string
  published?: ReturnType<typeof qualityVersion>
}
type Mark = { file?: string; kind: 'black' | 'silence'; start: number; end: number }

// Require exact times from a report. A range that merely overlaps a known
// pause must not hide a new dropout or suppress an issue in another movie.
function confirmations(files: string[], input?: unknown) {
  const marks = new Map(files.map((file) => [file, [] as (Mark & { path: string })[]]))
  if (marks.size !== files.length) invalid('请勿重复指定同一文件')
  if (input === undefined) return marks
  const item = shape(
    {
      file: { type: 'string', minLength: 1 },
      kind: { type: 'string', enum: ['black', 'silence'] },
      start: { type: 'number', minimum: 0 },
      end: { type: 'number', exclusiveMinimum: 0 },
    },
    ['kind', 'start', 'end', ...(files.length > 1 ? ['file'] : [])],
  )
  try {
    validateParameters({ type: 'array', items: item, maxItems: 4096 }, input, 'intentional')
  } catch (error) {
    if (error instanceof ParameterError) invalid(error.message, error.path)
    throw error
  }
  for (const [i, mark] of (input as Mark[]).entries()) {
    const path = 'intentional[' + i + ']'
    const list = marks.get(mark.file === undefined ? files[0] : resolve(mark.file))
    if (!list) invalid(path + '.file 必须是本次检查的成片', path + '.file')
    if (mark.end <= mark.start) invalid(path + '.end 必须晚于开始时间', path + '.end')
    list.push({ ...mark, path })
  }
  return marks
}

export async function inspectMovies(
  targets: InspectionTarget[],
  signal: AbortSignal,
  progress: (value: number) => void,
  options: { intentional?: unknown; afterExport?: boolean } = {},
) {
  const marks = confirmations(
    targets.map((t) => t.file),
    options.intentional,
  )
  const reports = []
  for (const [index, { file, staged, published }] of targets.entries()) {
    signal.throwIfAborted()
    const source = staged ?? file
    let report
    try {
      const before = await qualityVersion(source)
      if (!before) throw new CliError('NOT_FOUND', '找不到成片或文件不可读取 · ' + file)
      if (published && before !== (await published))
        throw new CliError('CONFLICT', '导出后成片已改变，请重新检查 · ' + file, 3)
      report = await scanQuality(source, signal, (v) => progress((index + v) / targets.length))
      if (before !== (await qualityVersion(source)))
        throw new CliError('CONFLICT', '质检时成片已改变，请重新检查 · ' + file, 3)
    } catch (error) {
      signal.throwIfAborted()
      // A scan failure should not discard an export or the rest of a batch.
      if (targets.length === 1 && !options.afterExport) throw error
      const message = error instanceof Error ? error.message : '检查失败'
      reports.push({ file, needsReview: true, error: staged ? message.replaceAll(staged, file) : message })
      progress((index + 1) / targets.length)
      continue
    }
    for (const mark of marks.get(file)!) {
      const i = report.issues.findIndex(
        (row) =>
          row.kind === mark.kind && row.start === mark.start && row.end === mark.end && !row.intentional,
      )
      if (i < 0) invalid(mark.path + ' 没有匹配的未确认问题，请核对文件及检测时间', mark.path)
      report = setIntentional(report, i, true)
    }
    reports.push({ file, ...report, needsReview: needsReview(report) })
    progress((index + 1) / targets.length)
  }
  return {
    thresholds: qualityThresholds,
    reports,
    reviewFiles: reports.filter((row) => row.needsReview).map((row) => row.file),
  }
}

export function inspectionTargets(files: string[]) {
  return files.map((path, i) => {
    const file = resolve(path)
    if (/^[\\/]{2}/.test(path) || path.includes('\0') || !validMedia(file))
      invalid('请指定支持的本地视频文件 · ' + path, 'files[' + i + ']')
    return { file }
  })
}
