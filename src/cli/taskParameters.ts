import { translationLanguages } from '../core/captionTranslation'
import { stepKinds } from '../core/editParameters'
import { shape, type Definition, type Schema } from '../core/parameters'
import { reviewedFields } from './creativeParameters'

const text: Schema = { type: 'string', minLength: 1, pattern: '^(?![\\s\\S]*\\u0000)[\\s\\S]*\\S' }
const time: Schema = { type: 'number', minimum: 0, 'x-unit': 's' }
const local: Schema = { type: 'boolean', default: false, description: '仅在本机处理，不调用远程服务' }
const prompt: Schema = { ...text, maxLength: 2000, description: '剪辑指令，去除首尾空白后最多 2000 字' }
const never: Schema = { not: {}, description: '只有 scope 为 selection 时才可指定成片选区' }

function task(
  name: string,
  title: string,
  description: string,
  schema: Schema,
  example: Record<string, unknown>,
  minProjectVersion = 1,
): Definition {
  return {
    title,
    description,
    minProjectVersion,
    schema: {
      ...schema,
      properties: { task: { type: 'string', const: name }, ...schema.properties },
      required: ['task', ...(schema.required ?? [])],
    },
    example: { task: name, ...example },
  }
}

export const taskParameters: Record<string, Definition> = {
  transcribe: task(
    'transcribe',
    '语音转录',
    '用本机 Whisper 或已配置的语音识别服务生成逐字稿和字幕。远程识别会发送音频，需 --allow-remote。未指定范围时本地识别使用完整原片序列，远程识别仅使用成片。',
    {
      ...shape({
        language: { type: 'string', enum: ['auto', 'zh', 'en'], default: 'auto', description: '转录语言' },
        scope: {
          type: 'string',
          enum: ['output', 'selection', 'full'],
          description: 'output 为成片，selection 为成片选区，full 为完整原片序列，可能含已剪掉的音频',
        },
        start: { ...time, description: '转录选区起点，使用成片秒数' },
        end: {
          type: 'number',
          exclusiveMinimum: 0,
          'x-unit': 's',
          description: '转录选区终点，须晚于起点且不超过成片时长',
        },
      }),
      if: { required: ['scope'], properties: { scope: { const: 'selection' } } },
      then: {
        required: ['start', 'end'],
        properties: {
          start: { description: '转录选区起点' },
          end: { description: '转录选区终点' },
        },
      },
      else: { properties: { start: never, end: never } },
    },
    { language: 'zh', scope: 'output' },
  ),
  rough: task(
    'rough',
    '按目标时长粗剪',
    '根据逐字稿选择完整语句。local 为 true 时需本地 Whisper 或已有逐字稿。发送原声音频或粗剪要求、语句和素材标签给远程服务需 --allow-remote。',
    shape(
      {
        prompt: { ...prompt, description: '包含目标时长和内容的剪辑要求，可指定字幕、画幅、语言或配乐' },
        local,
      },
      ['prompt'],
    ),
    { prompt: '剪辑成 30 秒的产品介绍，加字幕', local: true },
  ),
  translate: task(
    'translate',
    '字幕翻译',
    '需已有逐字稿。本机复用译文，缺译时仅发送成片中可见的完整语句，需 --allow-remote。保存多语言字幕库。',
    shape(
      {
        target: { type: 'string', enum: Object.keys(translationLanguages), description: '目标语言代码' },
        layout: {
          type: 'string',
          enum: ['source-first', 'translation-first', 'source', 'translation'],
          default: 'source-first',
          description: '原文在上、译文在上、仅原文或仅译文',
        },
      },
      ['target'],
    ),
    { target: 'en', layout: 'source-first' },
    5,
  ),
  plan: task(
    'plan',
    '自然语言规划',
    '本地仅支持贴纸指令。其他规划需 --allow-remote，会发送指令和时间线信息。任务执行时直接应用。需要先审阅可用独立 plan 命令的 --proposal。',
    {
      ...shape(
        {
          prompt,
          at: { ...time, default: 0, description: '成片播放头位置，不能超过成片时长' },
          includeText: {
            type: 'boolean',
            default: false,
            description: '允许发送逐字稿节选，仅适用于远程规划',
          },
          local,
          sticker: {
            ...text,
            description: '已应用的贴纸操作 ID，可用 info --full 查询',
            'x-projectVersion': 6,
          },
        },
        ['prompt'],
      ),
      if: { required: ['local'], properties: { local: { const: true } } },
      then: { properties: { includeText: { const: false, description: '本地规划无需逐字稿' } } },
    },
    { prompt: '第 2 到 5 秒右上角放一个跳动的爱心', local: true },
  ),
  silence: task(
    'silence',
    '删除静音',
    '仅在本机分析原声音轨，剪去可见时长超过 0.04 秒的静音候选。无需远程授权。',
    shape({}),
    {},
  ),
  tts: task(
    'tts',
    '合成配音',
    '仅用于 workflow。需 --allow-remote，向语音合成服务发送文本和音色。生成独立 MP3 并加入素材库，可能产生费用。',
    shape(
      {
        file: {
          ...text,
          pattern: '^[^\\u0000]+\\.[mM][pP]3$',
          description: '新 MP3 文件路径，相对路径以流程文件所在目录为准',
        },
        text: { ...text, maxLength: 4096, description: '配音文本' },
        voice: { ...text, description: '音色标识，省略时使用 CUTFLOW_TTS_VOICE' },
      },
      ['file', 'text'],
    ),
    { file: '旁白.mp3', text: '欢迎使用 Cutflow。', voice: 'alloy' },
  ),
  edit: task(
    'edit',
    '顺序剪辑',
    '仅在本机按数组顺序执行，每一步基于上一步的结果。工程版本取决于所用步骤。',
    shape(
      {
        steps: {
          type: 'array',
          minItems: 1,
          description: '用 cutflow schema step <kind> 查询每种剪辑步骤及其字段。',
          items: {
            type: 'object',
            properties: { kind: { ...text, enum: stepKinds, description: '剪辑步骤名称' } },
            required: ['kind'],
            additionalProperties: true,
          },
        },
      },
      ['steps'],
    ),
    { steps: [{ kind: 'cut', start: 0, end: 1 }] },
  ),
  creative: task(
    'creative',
    '应用已审阅的创作结果',
    '仅离线应用。先用独立 creative 命令审阅，再把 result.params 放入任务，不能在工作流中发起新的创作请求。工程版本由具体创作类型决定。',
    shape(
      {
        kind: {
          type: 'string',
          enum: Object.keys(reviewedFields),
          description: '仅支持可在任务中离线应用的已审阅方案',
        },
        params: {
          type: 'object',
          description: '用 cutflow schema creative <kind> 查询参数。保留原有 source 和已审阅结果字段。',
        },
      },
      ['kind', 'params'],
    ),
    { kind: 'animation', params: { layers: [{ start: 0, end: 1, text: '欢迎', style: 'title' }] } },
  ),
}

// A standalone assistant command accepts only the fields after its task tag.
export const assistantFields = Object.fromEntries(
  Object.entries(taskParameters)
    .filter(([name]) => !['creative', 'tts', 'edit'].includes(name))
    .map(([name, definition]) => [
      name,
      Object.keys(definition.schema.properties!).filter((key) => key !== 'task'),
    ]),
)
