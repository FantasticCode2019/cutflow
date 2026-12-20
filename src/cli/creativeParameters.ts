import { storyStyles } from '../core/creative'
import { editParameters } from '../core/editParameters'
import { effectParameters } from '../core/effectParameters'
import { shape, type Definition, type Schema } from '../core/parameters'
import { scenePartSeconds } from '../core/scenes'

// These are the only creative kinds with a reviewed payload supported by
// run/workflow. Querying, indexing and inserting search hits stay standalone.
export const reviewedFields: Record<string, string> = {
  animation: 'layers',
  beats: 'matches',
  grade: 'grades',
  montage: 'ranges',
  reframe: 'frame',
  shorts: 'shorts',
  speakers: 'assignments',
  tracking: 'keys',
}

const text: Schema = { type: 'string', minLength: 1, pattern: '^(?![\\s\\S]*\\u0000)[\\s\\S]*\\S' }
const time: Schema = { type: 'number', minimum: 0, 'x-unit': 's' }
const endTime: Schema = { type: 'number', exclusiveMinimum: 0, 'x-unit': 's' }
const index: Schema = { type: 'integer', minimum: 0 }
const assetId: Schema = { ...text, description: '视频原片 ID、唯一文件名或从 1 开始的 @序号' }
const part: Schema = {
  ...index,
  default: 0,
  description: '每段 ' + scenePartSeconds + ' 秒，从 0 开始。原片按文件时间分段，配乐按配乐片段起点分段',
}
const digest: Schema = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const source: Schema = {
  ...digest,
  description: '已审阅 result.params 中的校验值，保持原样。工程或素材改变后请重新审阅',
}
const subject: Schema = { ...text, maxLength: 100, description: '要跟随的主体，用一行文字描述' }
const clip = editParameters.tracking.schema.properties!.clip
const tracking = editParameters.tracking.schema
const trackingFields = Object.fromEntries(
  Object.entries(tracking.properties!).filter(([key]) => key !== 'kind'),
)
const reframe = editParameters.reframe.schema.properties!
const span = shape(
  {
    start: { ...time, description: '原片起点' },
    end: { ...endTime, description: '原片终点，须晚于起点，起止均在本次分析分段内' },
  },
  ['start', 'end'],
)
const zeroBased: Schema = { ...index, description: '当前成片中完整可见语句的编号，从 0 开始' }
const list = (items: Schema, minimum = 1, maximum?: number): Schema => ({
  type: 'array',
  items,
  minItems: minimum,
  ...(maximum === undefined ? {} : { maxItems: maximum }),
})

// Keep all fields discoverable at the root, with mode-specific requirements
// encoded as JSON Schema conditions instead of duplicated object definitions.
function modes(result: string, reviewOnly: string[], neededForReview: string[] = [], signed = false): Schema {
  const reviewed = signed ? [result, 'source'] : [result]
  return {
    if: { anyOf: reviewed.map((key) => ({ required: [key] })) },
    then: {
      required: reviewed,
      properties: Object.fromEntries(
        reviewOnly.map((key) => [key, { not: {}, description: '应用已审阅参数时不支持字段 ' + key }]),
      ),
    },
    ...(neededForReview.length ? { else: { required: neededForReview } } : {}),
  }
}

export const creativeParameters: Record<string, Definition> = {}
function add(
  kind: string,
  title: string,
  description: string,
  schema: Schema,
  example: Record<string, unknown>,
  minProjectVersion = 1,
) {
  creativeParameters[kind] = { title, description, schema, example, minProjectVersion }
}

add(
  'find',
  '跨素材检索',
  '仅在本机检索逐字稿和已缓存的分析结果。审阅后可删减、重排 result.params.picks，用 --apply 插入主轨。仅独立命令可用。',
  {
    ...shape({
      query: {
        type: 'string',
        maxLength: 2000,
        default: '',
        pattern: '^[^\\u0000]*$',
        description: '省略时浏览全部本地结果',
      },
      kind: {
        type: 'string',
        enum: ['all', 'shot', 'speech'],
        default: 'all',
        description: '全部、镜头或台词',
      },
      assetIds: {
        ...list(assetId),
        uniqueItems: true,
        description: '限定不重复的原片，默认排除静态图片与贴纸',
      },
      offset: { ...index, default: 0, description: '从 0 开始的命中结果偏移量' },
      limit: { type: 'integer', minimum: 1, maximum: 200, default: 50, description: '每页最多返回的结果数' },
      source,
      picks: list(
        shape(
          {
            ...span.properties,
            ref: { type: 'string', pattern: '^@[1-9]\\d*$', description: '原检索结果中的素材序号' },
            id: { ...digest, description: '对应素材和原片起止秒数的结果编号，保持原样' },
            end: { ...endTime, description: '原检索结果中的原片终点' },
          },
          ['ref', 'start', 'end', 'id'],
        ),
        1,
        200,
      ),
      at: { ...time, description: '插入位置，成片秒数。仅应用时可用，省略则追加到主轨末尾' },
    }),
    ...modes('picks', ['query', 'kind', 'assetIds', 'offset', 'limit'], [], true),
    else: { properties: { at: { not: {}, description: '仅审阅结果可指定插入时间 at' } } },
  },
  { query: '讲到登录时展示设置界面', limit: 10 },
  2,
)

add(
  'index',
  '建立本机索引',
  '仅写本机缓存，不修改工程，不可 --apply。shot 发送原画缩略图及时间，需 --allow-remote。speech 可用本机 Whisper，远程识别发送音频也需授权。',
  shape(
    {
      assetId,
      part,
      kind: {
        type: 'string',
        enum: ['shot', 'speech'],
        description: '镜头或台词索引，需已连接的非贴纸视频原片',
      },
    },
    ['assetId', 'kind'],
  ),
  { assetId: '@1', part: 0, kind: 'speech' },
)

add(
  'scenes',
  '描述镜头',
  '只读审阅，不写缓存或工程。需 --allow-remote，发送选定原片区间的缩略图和时间，可能包含已剪掉的画面。',
  shape({ assetId, part }, ['assetId']),
  { assetId: '@1', part: 0 },
)
add(
  'search',
  '单素材镜头检索',
  '只读审阅，不可 --apply。需 --allow-remote，发送原片分段缩略图、时间、镜头描述和搜索词。',
  shape(
    {
      assetId,
      part,
      query: { ...text, maxLength: 2000, description: '镜头搜索词' },
    },
    ['assetId', 'query'],
  ),
  { assetId: '@1', query: '出现产品特写的镜头' },
)

add(
  'grade',
  '镜头调色匹配',
  '本地抽帧并匹配，无需远程授权。先审阅，再用 result.params 和 --apply 离线应用。保留按升序返回的 clips、参考时间和 source，可调整 grades。',
  {
    ...shape(
      {
        reference: { ...clip, description: '主轨参考片段序号，从 1 开始，不能同时选作目标' },
        referenceTime: { ...time, description: '参考片段内的成片时间，省略时使用中间帧' },
        clips: editParameters.grade.schema.properties!.clips,
        source,
        grades: {
          ...list(effectParameters.grade.schema.properties!.params),
          description: '每个目标片段对应一组调色参数，顺序与 clips 一致',
        },
      },
      ['reference', 'clips'],
    ),
    dependentRequired: { source: ['grades'], grades: ['source'] },
  },
  { reference: 1, clips: [2] },
  11,
)

add(
  'tracking',
  '目标跟踪',
  '需 --allow-remote，发送未遮挡的原画缩略图与主体说明。先审阅，再用 result.params 和 --apply 离线应用。起止时间须同时给出，位于同一片段和目标的交集内。',
  {
    ...shape(
      {
        ...trackingFields,
        target: {
          ...trackingFields.target,
          description: '默认沿用已有目标，新建时为 mosaic。sticker 必须提供已放置贴纸的操作 id',
        },
        strength: {
          ...trackingFields.strength,
          description: '马赛克块边长 4 至 96 像素，默认 28。模糊强度 1 至 60，默认 16。已有遮挡沿用原值',
        },
        keys: { ...trackingFields.keys, description: '按相对跟踪起点的时间严格递增，中心坐标按成片画幅计算' },
        subject: { ...subject, default: '人脸' },
        source,
      },
      ['clip'],
    ),
    dependentRequired: tracking.dependentRequired,
    allOf: tracking.allOf,
    ...modes('keys', ['subject'], [], true),
  },
  { clip: 1, target: 'mosaic', subject: '人脸' },
  10,
)

add(
  'reframe',
  '竖版构图',
  '需 --allow-remote，发送未打码原画缩略图及主体说明。可审阅 result.params 后再 --apply 离线应用。坐标相对未裁切原画，关键帧时间为原片绝对秒数。',
  {
    ...shape(
      {
        clip,
        subject: { ...subject, default: '人物' },
        portrait: { ...reframe.portrait, default: false },
        frame: reframe.frame.anyOf![0],
        source,
      },
      ['clip'],
    ),
    ...modes('frame', ['subject'], [], true),
  },
  { clip: 1, portrait: true, subject: '演讲者' },
  9,
)

add(
  'shorts',
  '推荐短片',
  '需 --allow-remote，发送完整可见语句、时间、条数、时长与主题。用 result.params 和 --apply 离线创建短片版本。--select 按从 1 开始的建议序号筛选，每个工程最多 30 个版本。',
  {
    ...shape({
      count: { type: 'integer', minimum: 1, maximum: 10, default: 3, description: '最多推荐的短片条数' },
      seconds: { ...time, minimum: 5, maximum: 180, default: 30, description: '每条短片的时长上限，含停顿' },
      prompt: { type: 'string', maxLength: 500, pattern: '^[^\\u0000]*$', description: '选片要求' },
      shorts: {
        ...list(
          shape(
            {
              first: zeroBased,
              last: { ...zeroBased, description: '含末句，编号不小于 first' },
              title: { ...text, maxLength: 30, description: '单行标题，不可重复' },
              reason: { ...text, maxLength: 200, description: '单行推荐理由' },
            },
            ['first', 'last', 'title', 'reason'],
          ),
          1,
          10,
        ),
        description: '数量不超过 count，保留完整语句，时间不重叠',
      },
      source,
    }),
    ...modes('shorts', ['prompt'], [], true),
  },
  { count: 2, seconds: 30, prompt: '突出实操' },
)

add(
  'speakers',
  '标注说话人',
  '需逐字稿。mixed 和 stereo 在本机分析。cross 在配置模型且 local 为 false 时发送匿名分组和台词示例，需 --allow-remote。用 result.params 和 --apply 离线应用。',
  {
    ...shape({
      mode: {
        type: 'string',
        enum: ['mixed', 'stereo', 'cross'],
        description: '混合语音、左右声道或跨原片校对，跨片至少需要两份可比较的发言',
      },
      local: { type: 'boolean', default: false, description: '跨片校对不调用模型' },
      assignments: {
        ...list(
          shape(
            {
              id: { ...text, description: '逐字稿中的语句 ID' },
              speaker: { ...text, maxLength: 40, description: '单行说话人姓名' },
            },
            ['id', 'speaker'],
          ),
        ),
        description: '每个语句 ID 只能出现一次，不能覆盖已有姓名',
      },
    }),
    ...modes('assignments', ['mode', 'local'], ['mode']),
  },
  { mode: 'mixed', local: true },
)

add(
  'animation',
  '图文动画',
  '脚本审阅需 --allow-remote，发送脚本、时长、模板和可选字幕节选。可用 result.params 或直接提供 layers，再用 --apply 离线应用。',
  {
    ...shape({
      script: { ...text, maxLength: 12000, description: '分镜脚本' },
      includeText: {
        type: 'boolean',
        default: false,
        description: '同时发送最多 200 条成片字幕，每条最多 400 字',
      },
      layers: list(
        shape(
          {
            start: { ...time, description: '成片起点' },
            end: { ...endTime, description: '成片终点，持续至少 0.1 秒' },
            text: { ...text, maxLength: 500, description: '图文内容' },
            style: { type: 'string', enum: storyStyles, description: '图文模板' },
          },
          ['start', 'end', 'text', 'style'],
        ),
        1,
        50,
      ),
    }),
    ...modes('layers', ['script', 'includeText'], ['script']),
  },
  { script: '开场显示标题，介绍主要功能。' },
)

add(
  'beats',
  '配乐卡点',
  '默认在本机检测节拍，仅返回报告。smart 为 true 时发送切点和候选节拍时间，需 --allow-remote。用匹配结果和 --apply 离线应用。',
  {
    ...shape({
      musicId: { ...text, description: '配乐操作 ID，有多段配乐时必填，不支持分离的原声' },
      part,
      radius: { ...endTime, maximum: 0.5, default: 0.3, description: '切点周围的搜索半径' },
      smart: { type: 'boolean', default: false, description: '由模型选择候选节拍，不能同时指定 matches' },
      matches: {
        ...list(
          shape(
            {
              id: { type: 'integer', minimum: 1, description: '检测报告中 cuts 的唯一切点编号' },
              beat: { ...time, description: '对应 nearby 中的成片节拍时间' },
            },
            ['id', 'beat'],
          ),
          0,
        ),
        description: '每个切点仅可指定一次，空数组只返回报告',
      },
    }),
    if: { required: ['matches'] },
    then: { properties: { smart: { const: false } } },
  },
  { part: 0, radius: 0.3 },
)

add(
  'montage',
  '原片蒙太奇',
  '根据 prompt 选片需 --allow-remote，发送原片缩略图、时间、要求和保留区间。提供 ranges 后可 --apply 离线应用。trim 需主轨恰好引用一次，append 追加原片片段并使用工程版本 2。',
  {
    ...shape(
      {
        assetId,
        part,
        mode: {
          type: 'string',
          enum: ['trim', 'append'],
          description: '主轨引用一次时默认为 trim，其他情况为 append',
        },
        prompt: { ...text, maxLength: 2000, description: '选片要求' },
        seconds: {
          ...endTime,
          maximum: scenePartSeconds,
          default: 30,
          description: '所有选中镜头的总时长上限',
        },
        pins: { ...list(span, 0, 200), description: '模型必须保留的原片区间，总时长不能超过 seconds' },
        ranges: { ...list(span, 1, 240), description: '已确认保留的原片区间，重叠区间合并' },
      },
      ['assetId'],
    ),
    ...modes('ranges', ['prompt', 'seconds', 'pins'], ['prompt']),
    allOf: [
      {
        if: { required: ['mode'], properties: { mode: { const: 'append' } } },
        then: { 'x-projectVersion': 2 },
      },
    ],
  },
  { assetId: '@1', mode: 'append', ranges: [{ start: 0, end: 1 }] },
)
