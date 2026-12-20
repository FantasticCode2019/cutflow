import { defaults, effects } from './effects'
import { shape, type Definition, type Schema } from './parameters'
import { timedParameters } from './timedParameters'

// Keep the command contract tied to the same fields as the effects panel.
// Slider increments are UI hints. Only stabilization requires an exact multiple.
const units = ['%', 'dBTP', 'dB', 'LUFS']
function fieldsFor(id: string) {
  const fields: Record<string, Schema> = {}
  for (const [key, f] of Object.entries(effects[id].fields)) {
    const base = { description: f.label, default: f.initial }
    if ('choices' in f) {
      fields[key] = { ...base, type: 'string', enum: Object.keys(f.choices) }
    } else {
      const unit = f.label.endsWith('（秒）')
        ? 's'
        : key === 'block' || key === 'radius'
          ? 'px'
          : units.find((u) => f.label.endsWith(u))
      fields[key] = {
        ...base,
        type: 'number',
        minimum: f.min,
        maximum: f.max,
        ...(unit ? { 'x-unit': unit } : {}),
        ...(id === 'stabilize' && key === 'radius' ? { multipleOf: f.step } : {}),
      }
    }
  }
  if (id === 'graphic')
    fields.from = { type: 'integer', minimum: 1, maximum: 60, description: '倒计时起始值' }
  if (id === 'lut')
    fields.cube = {
      type: 'string',
      minLength: 1,
      maxLength: 5_000_000,
      description: '2 至 49 阶 .cube 文件内容，直接传入文本',
    }
  const schema = shape(fields, id === 'lut' ? ['cube'] : [])
  if (id === 'grade')
    return { ...schema, minProperties: 1, description: '请至少提供一项调色参数', 'x-projectVersion': 11 }
  return schema
}
const identityCube = [
  'LUT_3D_SIZE 2',
  ...Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, (i >> 2) & 1].join(' ')),
].join('\n')
const base = timedParameters.effect
export const effectParameters: Record<string, Definition> = {}
for (const [id, def] of Object.entries(effects)) {
  const properties = {
    ...base.schema.properties,
    effect: { type: 'string', const: id },
    params: fieldsFor(id),
  } as Record<string, Schema>
  const required = [...(base.schema.required ?? [])]
  if (id === 'lut' || id === 'grade') required.push('params')
  if (def.video) required.push('assetId')
  else delete properties.assetId
  if (def.text) {
    properties.text = { ...properties.text, type: 'string', maxLength: 500 }
    if (id !== 'graphic') required.push('text')
  } else delete properties.text
  const schema = shape(properties, required)
  if (id === 'graphic') {
    schema.if = {
      required: ['params'],
      properties: {
        params: { required: ['style'], properties: { style: { enum: ['progress', 'countdown'] } } },
      },
    }
    schema.else = { required: ['text'] }
  }
  effectParameters[id] = {
    title: def.title,
    description:
      def.info +
      (id === 'transition'
        ? ' 区间内需要至少一个可交叠的切点。'
        : id === 'duck'
          ? ' 需有已生效的配乐。'
          : '') +
      (def.whole ? ' 仅支持全片，示例假定片长 2 秒。' : '') +
      (def.video ? ' 示例需要第 2 份素材为视频。' : ''),
    minProjectVersion: id === 'grade' ? 11 : 1,
    schema,
    example: {
      kind: 'effect',
      effect: id,
      start: 0,
      end: 2,
      params: id === 'lut' ? { cube: identityCube } : defaults(id),
      ...(def.video ? { assetId: '@2' } : {}),
      ...(def.text ? { text: '开场' } : {}),
    },
  }
}

// Generic effect steps retain a compact base and dispatch by the effect id.
export const effectStep: Definition = {
  ...base,
  schema: {
    ...base.schema,
    properties: {
      ...base.schema.properties,
      effect: {
        type: 'string',
        enum: Object.keys(effects),
        description: '可通过 schema effect <名称> 查询此效果的完整步骤',
      },
    },
    allOf: Object.entries(effectParameters).map(([id, { schema }]) => ({
      if: { properties: { effect: { const: id } } },
      then: schema,
    })),
  },
}
