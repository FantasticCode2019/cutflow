import { ParameterError, validateParameters } from '../core/parameters'
import { creativeParameters, reviewedFields } from './creativeParameters'
import { taskParameters } from './taskParameters'
import { CliError, invalid } from './io'

type Input = Record<string, unknown>

// Match the existing length checks on normalized user text, without altering
// the manifest that gets hashed, reviewed or executed.
function trimmed(data: Input, key: string) {
  const value = data[key]
  return typeof value === 'string' ? { ...data, [key]: value.trim() } : data
}

export function checkCreative(kind: string, data: Input, path = 'params', reviewed = false) {
  if (!Object.hasOwn(creativeParameters, kind))
    invalid('创作任务支持 ' + Object.keys(creativeParameters).join('、'), 'kind')
  const { schema, title } = creativeParameters[kind]
  if (reviewed) {
    const field = reviewedFields[kind]
    if (!Object.hasOwn(reviewedFields, kind)) invalid('任务仅支持已审阅的创作结果', path)
    if (data[field] === undefined) invalid('请提供已审阅的' + title + '参数 ' + field, path + '.' + field)
    if (schema.properties?.source && data.source === undefined)
      invalid('请提供已审阅的' + title + '参数 source', path + '.source')
  }
  const value =
    kind === 'montage'
      ? trimmed(data, 'prompt')
      : kind === 'search'
        ? trimmed(data, 'query')
        : kind === 'animation'
          ? trimmed(data, 'script')
          : data
  try {
    validateParameters(schema, value, path)
  } catch (error) {
    if (!(error instanceof ParameterError)) throw error
    // The direct commands treat a damaged approval token as a conflict, just
    // like a token whose format is valid but belongs to a different edit.
    if (
      !reviewed &&
      ((schema.properties?.source &&
        error.path === path + '.source' &&
        (kind !== 'shorts' || typeof data.source === 'string')) ||
        (kind === 'find' && error.path.endsWith('.id')))
    ) {
      throw new CliError('CONFLICT', error.message, 3, error.path)
    }
    invalid((reviewed ? '请检查已审阅的' + title + '参数 · ' : '') + error.message, error.path)
  }
}

export function checkTask(row: Input, path: string) {
  const task = row.task
  if (typeof task !== 'string' || !Object.hasOwn(taskParameters, task))
    invalid('未知的助手任务', path + '.task')
  const value = task === 'plan' || task === 'rough' ? trimmed(row, 'prompt') : row
  try {
    validateParameters(taskParameters[task].schema, value, path)
  } catch (error) {
    if (!(error instanceof ParameterError)) throw error
    const nested = /\.steps\[(\d+)\]/.exec(error.path)
    if (nested) {
      const step = Number(nested[1]) + 1
      invalid('第 ' + step + ' 步 · ' + error.message, error.path, step)
    }
    invalid(error.message, error.path)
  }
  if (task === 'creative') checkCreative(row.kind as string, row.params as Input, path + '.params', true)
}
