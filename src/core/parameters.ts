/** JSON Schema subset shared by the editor, CLI and MCP. */
export type Schema = {
  type?: 'number' | 'string' | 'integer' | 'array' | 'object' | 'boolean' | 'null'
  properties?: Record<string, Schema>
  required?: readonly string[]
  additionalProperties?: boolean
  items?: Schema
  const?: unknown
  enum?: readonly unknown[]
  anyOf?: readonly Schema[]
  oneOf?: readonly Schema[]
  allOf?: readonly Schema[]
  default?: unknown
  description?: string
  minimum?: number
  maximum?: number
  multipleOf?: number
  dependentRequired?: Record<string, readonly string[]>
  not?: Schema
  if?: Schema
  then?: Schema
  else?: Schema
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  minLength?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
  minProperties?: number
  uniqueItems?: boolean
  pattern?: string
  'x-unit'?: string
  'x-projectVersion'?: number
}
export type Definition = {
  title: string
  description: string
  minProjectVersion: number
  schema: Schema
  example: Record<string, unknown>
}

export function shape(properties: Record<string, Schema>, required: string[] = []): Schema {
  return { type: 'object', additionalProperties: false, properties, required }
}
export function step(kind: string, properties: Record<string, Schema>, required: string[] = []): Schema {
  return shape({ kind: { type: 'string', const: kind }, ...properties }, ['kind', ...required])
}
export class ParameterError extends Error {
  constructor(
    public readonly path: string,
    public readonly reason: string,
  ) {
    super(path + ' · ' + reason)
  }
}

const fieldPath = (path: string, key: string) =>
  /^[a-zA-Z_][\w-]{0,79}$/.test(key) ? (path ? path + '.' : '') + key : path

function matches(schema: Schema, value: unknown, path: string) {
  try {
    validateParameters(schema, value, path)
    return true
  } catch (error) {
    if (error instanceof ParameterError) return false
    throw error
  }
}

/** Validate trusted built-in definitions, never schemas supplied by a client. */
export function validateParameters(s: Schema, value: unknown, path: string): void {
  function fail(reason: string): never {
    throw new ParameterError(path, reason + (s.description ? ' · ' + s.description : ''))
  }
  if (s.type) {
    const valid =
      s.type === 'null'
        ? value === null
        : s.type === 'integer'
          ? Number.isSafeInteger(value)
          : s.type === 'array'
            ? Array.isArray(value)
            : s.type === 'object'
              ? !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
              : typeof value === s.type
    if (!valid)
      fail(
        '需要' +
          {
            integer: '安全整数',
            array: '数组',
            object: ' JSON 对象',
            string: '字符串',
            number: '数值',
            boolean: '布尔值',
            null: ' null',
          }[s.type],
      )
  }
  if (s.const !== undefined && s.const !== value) fail('必须为 ' + s.const)
  if (s.enum && !s.enum.includes(value)) fail('仅支持 ' + s.enum.join('、'))
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('需要有限数值')
    if ((s.minimum !== undefined && value < s.minimum) || (s.maximum !== undefined && value > s.maximum))
      fail(
        s.minimum !== undefined && s.maximum !== undefined
          ? '应在 ' + s.minimum + ' 至 ' + s.maximum + ' 之间'
          : s.minimum !== undefined
            ? '不能小于 ' + s.minimum
            : '不能大于 ' + s.maximum,
      )
    if (s.exclusiveMinimum !== undefined && value <= s.exclusiveMinimum)
      fail('必须大于 ' + s.exclusiveMinimum)
    if (s.exclusiveMaximum !== undefined && value >= s.exclusiveMaximum)
      fail('必须小于 ' + s.exclusiveMaximum)
    if (s.multipleOf !== undefined && value % s.multipleOf !== 0) fail('需为 ' + s.multipleOf + ' 的倍数')
  }
  if (typeof value === 'string') {
    if (s.minLength !== undefined && value.length < s.minLength) fail('至少 ' + s.minLength + ' 个字符')
    if (s.maxLength !== undefined && value.length > s.maxLength) fail('最多 ' + s.maxLength + ' 个字符')
    if (s.pattern && !new RegExp(s.pattern).test(value)) fail('格式无效')
  }
  if (Array.isArray(value)) {
    if (s.minItems !== undefined && value.length < s.minItems) fail('请至少提供 ' + s.minItems + ' 项')
    if (s.maxItems !== undefined && value.length > s.maxItems) fail('最多 ' + s.maxItems + ' 项')
    if (s.uniqueItems && new Set(value).size !== value.length) fail('数组元素不能重复')
    if (s.items)
      for (let i = 0; i < value.length; i++) validateParameters(s.items, value[i], path + '[' + i + ']')
  } else if (value && typeof value === 'object') {
    const data = value as Record<string, unknown>
    const has = (key: string) => Object.hasOwn(data, key) && data[key] !== undefined
    const required = (key: string) => {
      if (!has(key))
        throw new ParameterError(
          fieldPath(path, key),
          '请提供 ' + key + (s.properties?.[key]?.description ? ' · ' + s.properties[key].description : ''),
        )
    }
    s.required?.forEach(required)
    for (const [key, deps] of Object.entries(s.dependentRequired ?? {})) if (has(key)) deps.forEach(required)
    const keys = Object.keys(data).filter(has)
    if (s.minProperties !== undefined && keys.length < s.minProperties)
      fail('请至少指定 ' + s.minProperties + ' 个字段')
    for (const key of keys) {
      if (s.properties && Object.hasOwn(s.properties, key))
        validateParameters(s.properties[key], data[key], fieldPath(path, key))
      else if (s.additionalProperties === false)
        throw new ParameterError(path, '不支持字段' + (fieldPath(path, key) === path ? '' : ' ' + key))
    }
  }
  if (s.not && matches(s.not, value, path)) fail('不允许此取值或字段组合')
  if (s.if) {
    const branch = matches(s.if, value, path) ? s.then : s.else
    if (branch) validateParameters(branch, value, path)
  }
  for (const part of s.allOf ?? []) validateParameters(part, value, path)
  for (const alternatives of [s.anyOf, s.oneOf]) {
    if (!alternatives) continue
    let first: ParameterError | undefined
    let count = 0
    for (const part of alternatives) {
      try {
        validateParameters(part, value, path)
        count++
        if (alternatives === s.anyOf) break
      } catch (e) {
        if (!(e instanceof ParameterError)) throw e
        if (!first || e.path.length > first.path.length) first = e
      }
    }
    if (count !== 1) {
      if (!count && first && (first.path !== path || !s.description)) throw first
      fail('请检查字段组合')
    }
  }
}
