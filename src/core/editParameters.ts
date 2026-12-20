import { effectParameters, effectStep } from './effectParameters'
import { busNames } from './mixer'
import { shape, step, type Definition, type Schema } from './parameters'
import { timedParameters, captionStyleSchema } from './timedParameters'

const id: Schema = {
  type: 'string',
  minLength: 1,
  pattern: '\\S',
  description: '使用 info --full 中的操作 ID',
}
const ids: Schema = { type: 'array', minItems: 1, uniqueItems: true, items: id }
const clip: Schema = { type: 'integer', minimum: 1, description: '当前主轨上从 1 开始的可见片段序号' }
const clips: Schema = { type: 'array', minItems: 1, uniqueItems: true, items: clip }
const bool: Schema = { type: 'boolean' }
const s: Schema = { type: 'number', minimum: 0, 'x-unit': 's' }
const at: Schema = { ...s, description: '当前成片时间' }
const pct: Schema = { type: 'number', minimum: 0, maximum: 100, 'x-unit': '%' }
const gain: Schema = { type: 'number', minimum: 0, maximum: 1, description: '音量系数，1 为原始音量' }
const before: Schema = { ...clip, description: '移至此片段之前，末尾可用片段总数加 1' }
const frames: Schema = {
  type: 'integer',
  not: { const: 0 },
  'x-unit': 'frame',
  description: '非零整数，负值向前，正值向后',
}
const index: Schema = { type: 'integer', minimum: 1, description: '从 1 开始的字词序号' }
function pathKeys(description: string): Schema {
  return {
    type: 'array',
    minItems: 1,
    maxItems: 64,
    items: shape(
      {
        time: { ...s, maximum: Number.MAX_SAFE_INTEGER, description },
        x: pct,
        y: pct,
        auto: bool,
      },
      ['time', 'x', 'y'],
    ),
    description: '按时间严格递增，坐标为中心点',
  }
}
const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: 'null' }] })
const grade = effectParameters.grade.schema.properties!.params
const entries: Record<string, Definition> = { ...timedParameters, effect: effectStep }

function add(
  kind: string,
  title: string,
  description: string,
  minProjectVersion: number,
  properties: Record<string, Schema>,
  required: string[],
  example: Record<string, unknown>,
  constraints: Schema = {},
) {
  entries[kind] = {
    title,
    description,
    minProjectVersion,
    schema: { ...step(kind, properties, required), ...constraints },
    example: { kind, ...example },
  }
}

add(
  'grade',
  '片段调色',
  '按主轨序号应用调色。params 为 null 时移除调色。',
  11,
  { clips, params: nullable(grade) },
  ['clips', 'params'],
  { clips: [1], params: { temperature: 12, mix: 75 } },
)
const dimension = { ...pct, minimum: 2 }
const limit = (key: string) => {
  const { minimum, maximum } =
    effectParameters[key === 'block' ? 'mosaic' : 'blur'].schema.properties!.params.properties![key]
  return { type: 'number' as const, minimum, maximum }
}
add(
  'tracking',
  '跟踪遮挡与贴纸',
  '可成对指定成片起止时间。省略 target 时沿用已有目标，新建时默认马赛克。贴纸沿用原尺寸。',
  10,
  {
    clip,
    id,
    target: { type: 'string', enum: ['mosaic', 'blur', 'sticker'] },
    start: at,
    end: at,
    width: dimension,
    height: dimension,
    strength: { type: 'number', minimum: 1, maximum: 96, description: '马赛克 4 至 96，模糊 1 至 60' },
    keys: pathKeys('相对本次跟踪起点的秒数'),
  },
  ['clip', 'keys'],
  { clip: 1, target: 'blur', strength: 16, keys: [{ time: 0, x: 50, y: 45 }] },
  {
    dependentRequired: { start: ['end'], end: ['start'] },
    allOf: [
      {
        if: { required: ['target'], properties: { target: { const: 'sticker' } } },
        then: {
          required: ['id'],
          not: { anyOf: ['width', 'height', 'strength'].map((key) => ({ required: [key] })) },
          description: '贴纸跟随不接受遮挡参数',
        },
      },
      {
        if: { required: ['target'], properties: { target: { const: 'blur' } } },
        then: { properties: { strength: limit('sigma') } },
      },
      {
        if: {
          anyOf: [
            { required: ['target'], properties: { target: { const: 'mosaic' } } },
            { not: { anyOf: [{ required: ['target'] }, { required: ['id'] }] } },
          ],
        },
        then: { properties: { strength: limit('block') } },
      },
    ],
  },
)
add(
  'reframe',
  '片段构图',
  '坐标相对未裁切原画面，frame 为 null 时恢复默认构图。',
  9,
  {
    clip,
    portrait: { ...bool, description: '同时设为 9:16' },
    frame: nullable(shape({ x: pct, y: pct, keys: pathKeys('原素材文件绝对时间') }, ['x', 'y'])),
  },
  ['clip', 'frame'],
  { clip: 1, frame: { x: 60, y: 50 }, portrait: true },
)
add(
  'mixer',
  '轨道混音',
  '至少修改音量、静音、独听或关键帧中的一项。空数组清除关键帧。',
  8,
  {
    bus: { type: 'string', enum: Object.keys(busNames) },
    gain,
    muted: bool,
    solo: bool,
    keys: {
      type: 'array',
      maxItems: 64,
      description: '按成片时间严格递增',
      items: shape({ time: { ...at, maximum: Number.MAX_SAFE_INTEGER / 48000 }, gain }, ['time', 'gain']),
    },
  },
  ['bus'],
  { bus: 'sound', gain: 0.8 },
  { minProperties: 3 },
)
add(
  'audio-shift',
  '分离音频偏移',
  '分离音频相对画面的位置，0 恢复同步。',
  8,
  { id, seconds: { ...s, minimum: -30, maximum: 30 } },
  ['id', 'seconds'],
  { id: 'audio-1', seconds: -0.2 },
)
add(
  'caption-style',
  '修改字幕样式',
  '指定一条字幕，并选择应用范围。captionStyle 为 null 时重置。',
  7,
  {
    id,
    scope: { type: 'string', enum: ['single', 'speaker', 'all'], default: 'single' },
    captionStyle: nullable(captionStyleSchema),
  },
  ['id', 'captionStyle'],
  { id: 'caption-1', scope: 'all', captionStyle: null },
)
add(
  'insert',
  '插入素材',
  '通过片段编号或成片时间定位，二选一。',
  2,
  { assetId: { ...id, description: '素材 ID、唯一文件名或 @序号' }, before, at },
  ['assetId'],
  { assetId: '@2', before: 1 },
  { oneOf: [{ required: ['before'] }, { required: ['at'] }], description: 'before 和 at 请指定且只指定一个' },
)
add(
  'move',
  '批量移动',
  '主轨片段按目标序号重排，可带关联指令。仅移动指令时按帧偏移。',
  1,
  { clips, before, ids, frames },
  [],
  { clips: [2], before: 1 },
  {
    if: { required: ['clips'] },
    then: { required: ['before'], not: { required: ['frames'] }, 'x-projectVersion': 2 },
    else: { required: ['ids', 'frames'], not: { required: ['before'] } },
  },
)
for (const [kind, title] of Object.entries({ trim: '向内裁剪', extend: '向外恢复', roll: '联动切点' })) {
  add(
    kind,
    title,
    kind === 'roll' ? '调整相邻片段的公共切点。' : '从指定边缘按正帧数调整时长。',
    1,
    {
      clip,
      edge: { type: 'string', enum: ['start', 'end'] },
      frames: kind === 'roll' ? frames : { type: 'integer', minimum: 1, 'x-unit': 'frame' },
    },
    ['clip', 'edge', 'frames'],
    { clip: 1, edge: 'end', frames: 3 },
  )
}
for (const [kind, title] of Object.entries({ enable: '启用指令', disable: '停用指令', remove: '删除指令' })) {
  add(kind, title, '按工程中已有的剪辑指令 ID 操作。', 1, { id }, ['id'], { id: 'caption-1' })
}
for (const [kind, title] of Object.entries({ 'cut-lines': '删除语句', 'keep-lines': '保留语句' })) {
  add(
    kind,
    title,
    '按逐字稿中的语句 ID 选择范围。',
    1,
    { cueIds: { ...ids, items: { ...id, description: '逐字稿语句 ID' } } },
    ['cueIds'],
    { cueIds: ['cue-1'] },
  )
}
add(
  'cut-words',
  '删除字词',
  '使用原序列时间微调范围，省略 last 时仅删除一个字词。',
  5,
  {
    cueId: { ...id, description: '逐字稿语句 ID' },
    first: index,
    last: index,
    start: s,
    end: s,
  },
  ['cueId', 'first'],
  { cueId: 'cue-1', first: 2, last: 3 },
)
add(
  'command',
  '本地剪辑指令',
  '在成片指定位置解析本地指令。',
  1,
  { text: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' }, at: { ...at, default: 0 } },
  ['text'],
  { text: '剪掉开头 1 秒' },
)
export const editParameters = entries
export const stepKinds = Object.keys(editParameters)
