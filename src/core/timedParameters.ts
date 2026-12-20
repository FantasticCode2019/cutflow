import { captionFonts, captionRanges, defaultCaptionStyle, type CaptionStyle } from './captionStyle'
import { effects } from './effects'
import { layerEasings, layerRanges, layerTracks, maxLayerKeys } from './layers'
import { shape, step, type Definition, type Schema } from './parameters'
import { defaultMusicVolume, stepLimits } from './timeline'
import type { OpKind } from './types'

const number = (
  description: string,
  unit: string,
  [minimum, maximum]: readonly [number, number],
): Schema => ({ type: 'number', description, 'x-unit': unit, minimum, maximum })
const seconds = (description: string): Schema => ({ type: 'number', description, 'x-unit': 's', minimum: 0 })
const text = (description: string): Schema => ({
  type: 'string',
  minLength: 1,
  pattern: '^(?=[\\s\\S]*\\S)[^\\u0000]+$',
  description,
})

const color = (description: string): Schema => ({
  type: 'string',
  pattern: '^#[0-9a-fA-F]{6}$',
  description: description + '（#RRGGBB）',
})
const captionFields: Record<keyof CaptionStyle, Schema> = {
  font: {
    type: 'string',
    enum: Object.keys(captionFonts),
    description:
      '字体（' +
      Object.entries(captionFonts)
        .map(([id, name]) => id + ' ' + name)
        .join('、') +
      '）',
  },
  color: color('文字颜色'),
  strokeColor: color('描边颜色'),
  backgroundColor: color('背景颜色'),
  size: number('字号，按画面短边 1080 像素计算', 'px', captionRanges.size),
  strokeWidth: number('描边宽度，按画面短边 1080 像素计算', 'px', captionRanges.strokeWidth),
  backgroundOpacity: number('背景不透明度', '%', captionRanges.backgroundOpacity),
  lineHeight: number('行高相对字号的倍数', '×', captionRanges.lineHeight),
  x: number('字幕中心距画面左边的比例', '%', captionRanges.x),
  y: number('字幕中心距画面上边的比例', '%', captionRanges.y),
  safeArea: number('字幕安全边距', '%', captionRanges.safeArea),
}
for (const key of Object.keys(captionFields) as (keyof CaptionStyle)[]) {
  captionFields[key].default = defaultCaptionStyle()[key]
}
export const captionStyleSchema: Schema = {
  ...shape(captionFields),
  minProperties: 1,
  'x-projectVersion': 7,
  description: '仅填写要修改的字幕样式。默认值为新建普通字幕的样式，省略字段沿用当前样式或强调样式。',
}

const pose = {
  x: number('画面中心点距左边的比例', '%', layerRanges.x),
  y: number('画面中心点距上边的比例', '%', layerRanges.y),
  scale: number('缩放，100 表示素材等比适应画布', '%', layerRanges.scale),
  rotation: number('旋转角度', '°', layerRanges.rotation),
  opacity: number('不透明度', '%', layerRanges.opacity),
}
const keyframe = shape(
  {
    time: seconds(
      '从叠加素材开头计时，首个可见时刻为 mediaOffset。普通素材不超过其时长，贴纸循环时继续计时。',
    ),
    x: pose.x,
    y: pose.y,
    scale: { ...pose.scale, 'x-projectVersion': 4 },
    rotation: { ...pose.rotation, 'x-projectVersion': 4 },
    opacity: { ...pose.opacity, 'x-projectVersion': 4 },
    easing: {
      type: 'string',
      enum: layerEasings,
      default: 'linear',
      'x-projectVersion': 4,
      description: '到下一关键帧的缓动，hold 保持当前值直至下一关键帧',
    },
  },
  ['time', 'x', 'y'],
)
const layer: Schema = {
  ...shape(
    {
      track: {
        type: 'integer',
        enum: layerTracks,
        minimum: layerTracks[0],
        maximum: layerTracks.at(-1),
        description: '叠加轨道，较大编号在上层，同轨画面不能重叠',
      },
      ...pose,
      sticker: {
        type: 'boolean',
        default: false,
        'x-projectVersion': 6,
        description: '贴纸标记。开启后仅支持静态图片和 GIF，持续显示图片或循环 GIF 直到区间结束。',
      },
      keys: {
        type: 'array',
        items: keyframe,
        minItems: 1,
        maxItems: maxLayerKeys,
        description: '关键帧按时间严格递增，省略的缩放、旋转和不透明度继承本图层的静态值。',
      },
    },
    ['track', ...Object.keys(pose)],
  ),
  'x-projectVersion': 3,
  description: '画面位置与动画。省略整个 layer 时以全画幅补充画面叠加在主轨上方。',
}
const assetId = text('素材 ID、唯一文件名或从 1 开始的素材序号（例如 @2）')
const mediaOffset: Schema = {
  ...seconds('素材入点，非贴纸素材必须小于素材时长。非零入点需要工程版本 2。'),
  default: 0,
  'x-projectVersion': 2,
}

type Kind = Exclude<OpKind, 'reframe'>
function timed(
  kind: Kind,
  title: string,
  description: string,
  example: Record<string, unknown> = {},
  fields: Record<string, Schema> = {},
  required: string[] = [],
): Definition {
  const split = kind === 'split'
  return {
    title,
    description,
    minProjectVersion: 1,
    schema: step(
      kind,
      {
        id: text('工程内唯一的操作编号，省略时自动生成'),
        clock: {
          type: 'string',
          enum: ['source', 'output'],
          default: 'source',
          description: 'source 按未经剪辑的主轨序列计时，output 按前序步骤完成后的成片计时',
        },
        start: split ? { ...seconds('视频内部的分割点'), exclusiveMinimum: 0 } : seconds('区间开始时间'),
        end: split
          ? { ...seconds('分割点的结束时间，填写时须与 start 相等'), exclusiveMinimum: 0 }
          : { ...seconds('区间结束时间，须晚于 start 且不超过所选时间轴的时长'), exclusiveMinimum: 0 },
        ...fields,
      },
      ['start', ...(split ? [] : ['end']), ...required],
    ),
    example: { kind, clock: 'source', ...(split ? { start: 1 } : { start: 0, end: 1.5 }), ...example },
  }
}

function adjustment(
  kind: keyof typeof stepLimits,
  title: string,
  description: string,
  value: number,
): Definition {
  return timed(kind, title, description, { value }, { value: number(title, '×', stepLimits[kind]) }, [
    'value',
  ])
}

export const timedParameters: Record<string, Definition> = {
  cut: timed('cut', '删除区间', '删除所选区间并衔接前后画面，整条主轨至少保留一帧。', { end: 0.25 }),
  split: timed('split', '分割片段', '在主轨添加切点并保留两侧画面。只需设置 start。'),
  speed: adjustment('speed', '播放倍速', '1 为原速，2 为两倍速。变速会改变成片时长。', 1.5),
  volume: adjustment('volume', '原声音量', '使用线性音量系数，0 为静音，1 为原音量。', 0.5),
  motion: adjustment('motion', '动态推近倍数', '从原始大小逐渐放大到指定倍数。', 1.1),
  zoom: adjustment('zoom', '画面放大倍数', '整个区间使用固定放大倍数。', 1.25),
  fade: timed('fade', '过黑转场', '前半段画面淡出至黑色，后半段从黑色淡入。'),
  caption: timed(
    'caption',
    '添加字幕',
    '添加一条带时间范围的字幕，支持强调和局部样式设置。',
    { text: '从这里开始', captionStyle: { size: 72, color: '#fff1bf' } },
    {
      id: {
        ...text('唯一字幕编号，省略时自动生成。不能以 @cutflow:graphics/ 开头或以 @0 至 @8 结尾。'),
        not: { pattern: '^@cutflow:graphics/|@[0-8]$' },
      },
      text: text('字幕内容，至少包含一个非空白字符'),
      emphasis: { type: 'boolean', default: false, description: '使用强调字幕样式和动画' },
      captionStyle: captionStyleSchema,
    },
    ['text'],
  ),
  music: timed(
    'music',
    '添加背景音乐',
    '引用已导入的音频。示例使用素材库第 3 个素材作为背景音乐。',
    { assetId: '@3', mediaOffset: 0, value: defaultMusicVolume },
    {
      assetId,
      mediaOffset,
      value: { ...number('背景音乐音量系数', '×', stepLimits.volume), default: defaultMusicVolume },
    },
    ['assetId'],
  ),
  overlay: timed(
    'overlay',
    '叠加画面与贴纸',
    '叠加视频或图像，保留主轨原声。示例使用素材库第 2 个素材（GIF），以贴纸模式循环 1.5 秒。',
    {
      assetId: '@2',
      mediaOffset: 0,
      layer: {
        track: 1,
        sticker: true,
        x: 75,
        y: 25,
        scale: 30,
        rotation: 0,
        opacity: 100,
        keys: [
          { time: 0, x: 75, y: 40, scale: 15, rotation: -12, opacity: 0, easing: 'ease-out' },
          { time: 0.4, x: 75, y: 25, scale: 30, rotation: 0, opacity: 100, easing: 'ease-in-out' },
          { time: 1.5, x: 65, y: 25, scale: 30, rotation: 8, opacity: 100 },
        ],
      },
    },
    { assetId, mediaOffset, layer },
    ['assetId'],
  ),
  effect: timed(
    'effect',
    '应用特效',
    '按 effect 选择特效，具体参数、素材及文本要求随特效变化。',
    { effect: 'color', params: { brightness: 0.05 } },
    {
      effect: { type: 'string', enum: Object.keys(effects), description: '特效标识' },
      params: {
        type: 'object',
        additionalProperties: true,
        description: '所选特效的参数，可按 effect 查询详细字段',
      },
      assetId,
      text: { ...text('图文内容'), maxLength: 500 },
    },
    ['effect'],
  ),
} satisfies Record<Kind, Definition>
