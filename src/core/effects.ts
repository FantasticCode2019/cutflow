import type { Asset, Operation, Project } from './types'
import { ParameterError } from './parameters'
import { gradeFields } from './grade'
import { validateTracking } from './tracking'
import { defaultVideo } from './mediaRoles'
import { transitionStyles } from './transitions'
import { graphicStyles, subtitleStyles } from './graphics'

type NumberField = { label: string; min: number; max: number; initial: number; step: number }
type Choice = { label: string; choices: Record<string, string>; initial: string }
type Definition = {
  group: string
  title: string
  info: string
  fields: Record<string, NumberField | Choice>
  video?: boolean
  text?: boolean
  whole?: boolean
}
const num = (label: string, initial: number, min: number, max: number, step = 1): NumberField => ({
  label,
  initial,
  min,
  max,
  step,
})
const choice = (label: string, choices: Record<string, string>, initial: string): Choice => ({
  label,
  choices,
  initial,
})
const pos = { x: num('水平位置 %', 50, 0, 100), y: num('垂直位置 %', 50, 0, 100) }
const box = { ...pos, width: num('区域宽度 %', 25, 2, 100), height: num('区域高度 %', 25, 2, 100) }
const placement = {
  x: num('水平位置 %', 95, 0, 100),
  y: num('垂直位置 %', 95, 0, 100),
  width: num('画面宽度 %', 32, 5, 100),
  opacity: num('不透明度 %', 100, 1, 100),
}
const offset = num('素材入点（秒）', 0, 0, 86400, 0.01)
const group = '音频'
export const effects: Record<string, Definition> = {
  transition: {
    group: '转场',
    title: '交叠转场',
    info: '在范围内的剪切点交叠画面和声音。短片段会自动缩短转场。',
    fields: {
      style: choice('转场样式', transitionStyles, 'dissolve'),
      duration: num('转场时长（秒）', 0.4, 0.07, 3, 0.01),
    },
  },
  pip: {
    group: '合成',
    title: '画中画',
    video: true,
    info: '画面从指定素材入点播放，保留主轨声音。位置按剩余空间的百分比计算。',
    fields: { ...placement, offset },
  },
  key: {
    group: '合成',
    title: '绿幕抠像',
    video: true,
    info: '去除前景的绿色或蓝色背景，叠加到主轨上。',
    fields: {
      color: choice('背景色', { green: '绿幕', blue: '蓝幕' }, 'green'),
      similarity: num('相似度', 0.2, 0.01, 0.8, 0.01),
      blend: num('边缘柔化', 0.08, 0, 0.5, 0.01),
      ...placement,
      x: pos.x,
      y: pos.y,
      width: num('画面宽度 %', 100, 5, 100),
      offset,
    },
  },
  camera: {
    group: '合成',
    title: '多机位切换',
    video: true,
    info: '在选定时段切至同步机位，沿用主机位声音。入点为切换时副机位的素材时间，可手动校正偏移。',
    fields: { offset },
  },
  color: {
    group: '调色',
    title: '基础调色',
    info: '调整画面明暗、反差与色彩。',
    fields: {
      brightness: num('亮度', 0.05, -0.6, 0.6, 0.01),
      contrast: num('对比度', 1.08, 0.2, 2, 0.01),
      saturation: num('饱和度', 1.1, 0, 3, 0.01),
    },
  },
  grade: {
    group: '调色',
    title: '专业调色',
    info: '使用白平衡、曲线和 HSL 调整画面，或匹配参考镜头。',
    fields: gradeFields,
  },
  lut: {
    group: '调色',
    title: 'LUT 调色',
    info: '导入 .cube 格式的三维查找表，数据保存在工程内。',
    fields: {},
  },
  mosaic: {
    group: '画面',
    title: '马赛克',
    info: '选定固定区域打码。以剩余空间的百分比定位，50% 为居中。',
    fields: { ...box, block: num('像素块大小', 18, 4, 96) },
  },
  blur: {
    group: '画面',
    title: '局部模糊',
    info: '模糊固定区域，位置按剩余空间的百分比计算。',
    fields: { ...box, sigma: num('模糊强度', 12, 1, 60) },
  },
  denoise: {
    group: '画面',
    title: '视频降噪',
    info: '减少画面噪点，强度过高会损失细节。',
    fields: { strength: num('降噪强度', 4, 1, 12, 0.5) },
  },
  stabilize: {
    group: '画面',
    title: '镜头防抖',
    info: '用 deshake 校正画面抖动，镜像填充边缘。',
    fields: { radius: num('搜索半径', 16, 16, 64, 16) },
  },
  graphic: {
    group: '图文',
    title: '动态图形',
    text: true,
    info: '可叠加在字幕和画面上。',
    fields: { style: choice('模板', graphicStyles, 'lower-third') },
  },
  subtitle: {
    group: '图文',
    title: '动画字幕',
    text: true,
    info: '字幕在当前区间内播放。卡拉 OK 按文字分配时间。',
    fields: { style: choice('动画', subtitleStyles, 'pop') },
  },
  voice: {
    group,
    title: '人声增强',
    info: '削弱低频、压缩动态并提升清晰度，作用于主轨。',
    fields: { gain: num('增益 dB', 2, -12, 12, 0.5) },
  },
  eq: {
    group,
    title: '三段均衡',
    info: '调整主轨的低频、中频和高频。',
    fields: {
      bass: num('低频 dB', 0, -15, 15, 0.5),
      mid: num('中频 dB', 2, -15, 15, 0.5),
      treble: num('高频 dB', 1, -15, 15, 0.5),
    },
  },
  noise: {
    group,
    title: '音频降噪',
    info: '减弱主轨的持续底噪。',
    fields: { reduction: num('降噪量 dB', 12, 1, 36) },
  },
  compressor: {
    group,
    title: '动态压缩',
    info: '压低主轨中过响的声音。',
    fields: { threshold: num('阈值 dB', -18, -45, -2), ratio: num('压缩比', 4, 1, 20) },
  },
  duck: {
    group,
    title: '配乐自动闪避',
    whole: true,
    info: '当主轨发声时自动压低配乐。作用于整条音乐轨，需要先添加配乐。',
    fields: { threshold: num('阈值 dB', -30, -50, -5), ratio: num('压缩比', 8, 2, 20) },
  },
  loudness: {
    group,
    title: '响度标准化',
    whole: true,
    info: '调整整部成片混音的综合响度及真峰值上限。',
    fields: { lufs: num('目标 LUFS', -14, -36, -5, 0.5), tp: num('真峰值 dBTP', -1, -9, 0, 0.1) },
  },
}
export function definition(id?: string) {
  if (typeof id !== 'string' || !Object.hasOwn(effects, id)) throw Error('不支持的效果')
  return effects[id]
}
export function defaults(id: string) {
  return Object.fromEntries(
    Object.entries(definition(id).fields).map(([key, f]) => [key, f.initial]),
  ) as NonNullable<Operation['params']>
}
export function checkAppliedEffects(ops: Operation[], t: import('./types').Timeline) {
  for (const o of ops) {
    if (o.kind !== 'effect') continue
    if (o.effect === 'transition') {
      if (!t.transitions?.some((x) => x.id === o.id))
        throw Error('范围内没有可交叠的切点，请先分割视频或扩大范围')
    } else {
      if (!t.effects?.some((x) => x.id === o.id)) throw Error('效果范围内没有保留的画面，请调整时间')
      if (o.effect === 'duck' && !t.music.length) throw Error('请先添加一条配乐')
    }
  }
}
export function effectLabel(op: Operation) {
  const d = definition(op.effect)
  if (op.tracking) return '跟踪' + d.title + ' · ' + op.tracking.keys.length + ' 个关键帧'
  const style = d.fields.style
  return style && 'choices' in style ? d.title + ' · ' + style.choices[String(op.params?.style)] : d.title
}
// Store the numeric table in the document, never a path that a saved operation could redirect.
export function parseCube(input: string) {
  if (typeof input !== 'string' || input.length > 5_000_000) throw Error('请选择 5 MB 以内的 .cube 文件')
  let size = 0,
    rows = 0
  const normalized: string[] = []
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.split('#')[0].trim()
    if (!line || /^TITLE\s/.test(line)) continue
    const parts = line.split(/\s+/)
    if (parts[0] === 'LUT_3D_SIZE' && parts.length === 2 && !size) {
      size = Number(parts[1])
      if (!Number.isInteger(size) || size < 2 || size > 49) throw Error('支持 2 至 49 阶的 3D LUT')
    } else {
      const domain = ['DOMAIN_MIN', 'DOMAIN_MAX'].includes(parts[0])
      const values = domain ? parts.slice(1) : parts
      if (values.length !== 3 || values.some((v) => !Number.isFinite(Number(v)) || Math.abs(Number(v)) > 100))
        throw Error('LUT 文件包含无效数据')
      if (!domain) rows++
    }
    normalized.push(line)
  }
  if (!size || rows !== size ** 3) throw Error('3D LUT 的数据行数与尺寸不匹配')
  return normalized.join('\n') + '\n'
}
export function validateEffect(op: Operation, assets: Map<string, Asset>) {
  if (op.tracking !== undefined) {
    if (op.effect !== 'blur' && op.effect !== 'mosaic') throw Error('此效果不支持跟踪')
    validateTracking(op.tracking)
  }
  const d = definition(op.effect),
    p = op.params
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw Error('效果参数无效')
  for (const key of Object.keys(p)) {
    if (
      op.effect === 'graphic' &&
      key === 'from' &&
      Number.isInteger(p.from) &&
      Number(p.from) >= 1 &&
      Number(p.from) <= 60
    )
      continue
    if (!Object.hasOwn(d.fields, key) && !(op.effect === 'lut' && key === 'cube'))
      throw Error('未知的效果参数 ' + key)
  }
  for (const [key, f] of Object.entries(d.fields)) {
    const v = p[key]
    if (
      'choices' in f
        ? typeof v !== 'string' || !Object.hasOwn(f.choices, v)
        : typeof v !== 'number' || !Number.isFinite(v) || v < f.min || v > f.max
    )
      throw Error('请检查' + f.label)
  }
  if (op.effect === 'lut') {
    try {
      parseCube(p.cube as string)
    } catch (e) {
      if (e instanceof Error) throw new ParameterError('params.cube', e.message)
      throw e
    }
  }
  if (op.effect === 'stabilize' && Number(p.radius) % 16 !== 0) throw Error('防抖半径需为 16 的倍数')
  if (d.video) {
    const a = assets.get(op.assetId ?? '')
    if (!a || a.kind !== 'video') throw new ParameterError('assetId', '请选择视频并检查素材入点')
    if (Number(p.offset) >= a.duration) throw new ParameterError('params.offset', '请选择视频并检查素材入点')
  } else if (op.assetId !== undefined) throw Error('此效果不能引用素材')
  if (d.text && !(op.effect === 'graphic' && ['countdown', 'progress'].includes(String(p.style)))) {
    if (typeof op.text !== 'string' || !op.text.trim() || op.text.length > 500)
      throw Error('请填写 1 至 500 字的内容')
  }
  if (op.text !== undefined && (typeof op.text !== 'string' || op.text.length > 500))
    throw Error('图文内容无效')
}
export function effectDraft(id: string, p: Project, start: number, end: number) {
  const d = definition(id)
  const item: Operation = {
    id: crypto.randomUUID(),
    kind: 'effect',
    effect: id,
    params: defaults(id),
    status: 'applied',
    start,
    end,
  }
  if (d.video) {
    const a = defaultVideo(p)
    item.assetId = a?.id
    if (id === 'camera' && a && start < a.duration) item.params!.offset = start
  }
  return item
}
// Use only registry fields. Never pass a user-provided filter or parameter
// name to the renderer. Ambiguous units fail before a plan is queued.
const aliases: Record<string, string[]> = {
  width: ['区域宽度', '画面宽度', '宽度', '宽'],
  height: ['区域高度', '高度', '高'],
  x: ['水平位置', '横向位置', '水平', '横向'],
  y: ['垂直位置', '纵向位置', '垂直', '纵向'],
  block: ['像素块大小', '像素块', '块大小'],
  sigma: ['模糊强度', '强度'],
  duration: ['时长', '持续时间', '持续', '长度'],
  offset: ['素材入点', '入点', '偏移'],
  opacity: ['不透明度'],
  similarity: ['相似度'],
  blend: ['边缘柔化', '柔化'],
  temperature: ['色温'],
  tint: ['色调偏移', '色偏'],
  mix: ['调色强度', '混合强度'],
  brightness: ['亮度'],
  contrast: ['对比度'],
  saturation: ['饱和度'],
  strength: ['强度'],
  radius: ['搜索半径', '半径'],
  gain: ['增益'],
  bass: ['低频'],
  mid: ['中频'],
  treble: ['高频'],
  reduction: ['降噪量', '强度'],
  threshold: ['阈值'],
  ratio: ['压缩比'],
  lufs: ['目标响度', '目标lufs', '响度目标'],
  tp: ['真峰值'],
}
const paramToken = new RegExp(
  '^(' +
    Object.keys(aliases)
      .concat(...Object.values(aliases))
      .join('|') +
    ')',
)
export function parameterFragment(command: string) {
  return paramToken.test(command) && /[\d零〇一二两三四五六七八九十百]/.test(command)
}
const decimal = String.raw`([+-]?(?:\d+(?:\.\d+)?|\.\d+))`
const assign = '(?:设置为|设置成|调到|调成|设为|调整为|调整到|改为|改成|为|是|到|=|:)?'
const fieldUnits: Record<string, string[]> = {
  mix: ['%'],
  width: ['%'],
  height: ['%'],
  x: ['%'],
  y: ['%'],
  opacity: ['%'],
  duration: ['秒', '毫秒'],
  offset: ['秒', '毫秒'],
  block: ['px', '像素'],
  radius: ['px', '像素'],
  lufs: ['lufs'],
  tp: ['dbtp', 'db'],
  bass: ['db'],
  mid: ['db'],
  treble: ['db'],
  gain: ['db'],
  threshold: ['db'],
  reduction: ['db'],
}
export function effectOptions(command: string, id: string) {
  const d = definition(id)
  const params: NonNullable<Operation['params']> = {}
  function set(key: string, value: number) {
    const field = d.fields[key]
    if (!field || 'choices' in field) return
    if (Object.hasOwn(params, key)) throw Error('请只指定一次' + field.label)
    if (!Number.isFinite(value) || value < field.min || value > field.max)
      throw Error(field.label + ' 应在 ' + field.min + ' 到 ' + field.max + ' 之间')
    params[key] = value
  }
  let scope = command
  for (const key of Object.keys(d.fields)) {
    if (!aliases[key]) continue
    const names = [...aliases[key], key].join('|')
    const pattern = new RegExp(
      '(?:' + names + ')' + assign + decimal + '(%|秒|毫秒|dbtp|db|lufs|px|像素)?',
      'g',
    )
    scope = scope.replace(pattern, (token: string, number: string, unit?: string) => {
      if (unit && !fieldUnits[key]?.includes(unit)) throw Error('请检查' + d.fields[key].label + '的单位')
      set(key, Number(number) / (unit === '毫秒' ? 1000 : 1))
      return token.startsWith('降噪量') ? '降噪' : ''
    })
  }
  if (id === 'transition') {
    // A transition length is a property of each join, not the first part of
    // the clip. Leave explicit ranges and the likes of "开头3秒" untouched.
    const styles = [...Object.keys(transitionStyles), ...Object.values(transitionStyles), '交叠', ''].join(
      '|',
    )
    const length = new RegExp(
      '(^|全片|全程|添加|加|加入|用|做|设为)' + decimal + '(毫秒|秒)的?(?=(?:' + styles + ')转场)',
    )
    scope = scope
      .replace(length, (_, prefix: string, n: string, unit: string) => {
        set('duration', Number(n) / (unit === '毫秒' ? 1000 : 1))
        return prefix
      })
      .replace(new RegExp('转场' + assign + decimal + '(毫秒|秒)'), (_, n: string, unit: string) => {
        set('duration', Number(n) / (unit === '毫秒' ? 1000 : 1))
        return '转场'
      })
  }
  if (id === 'noise' || id === 'voice' || id === 'loudness') {
    const key = { noise: 'reduction', voice: 'gain', loudness: 'lufs' }[id]
    const unit = id === 'loudness' ? 'lufs' : 'db'
    scope = scope.replace(new RegExp(assign + decimal + unit + '(?![.0-9秒%])'), (_, n: string) => {
      set(key, Number(n))
      return ''
    })
  }
  if (d.fields.x && d.fields.y)
    scope = scope.replace(/(左|右)(上|下)角/g, (_, side: string, vertical: string) => {
      set('x', side === '左' ? 0 : 100)
      set('y', vertical === '上' ? 0 : 100)
      return ''
    })
  if (id === 'key' && scope.includes('蓝幕')) params.color = 'blue'
  const leftover = scope
    .replace(/\d+(?:\.\d+)?秒?(?:到|至|~|-|–|—)第?\d+(?:\.\d+)?秒/g, '')
    .replace(/\d+(?:\.\d+)?秒/g, '')
  if (
    /[\d%]/.test(leftover) ||
    /宽度|高度|强度|像素块|亮度|对比度|饱和度|不透明度|阈值|压缩比|增益|转场时长/.test(leftover)
  )
    throw Error('未识别' + d.title + '的参数，请检查数值和单位')
  return { scope, params }
}

export function effectMatch(command: string) {
  const matches = (styles: Record<string, string>) =>
    Object.keys(styles)
      .sort((a, b) => styles[b].length - styles[a].length)
      .find((k) => command.includes(styles[k]) || command.includes(k))
  const sub = command.includes('字幕')
    ? /卡拉ok|逐字高亮/.test(command)
      ? 'karaoke'
      : /弹入/.test(command)
        ? 'pop'
        : matches(subtitleStyles)
    : undefined
  const tr = command.includes('转场')
    ? (Object.keys(transitionStyles)
        .sort((a, b) => b.length - a.length)
        .find((k) => command.includes(k)) ?? matches(transitionStyles))
    : undefined
  const graphic = command.includes('字幕')
    ? undefined
    : /姓名条/.test(command)
      ? 'lower-third'
      : matches(graphicStyles)
  const id = tr
    ? 'transition'
    : sub
      ? 'subtitle'
      : graphic
        ? 'graphic'
        : (Object.keys(effects).find((k) => command.includes(effects[k].title)) ??
          (/抠像|绿幕|蓝幕/.test(command)
            ? 'key'
            : /自动闪避|压低配乐/.test(command)
              ? 'duck'
              : /响度归一/.test(command)
                ? 'loudness'
                : /均衡器/.test(command)
                  ? 'eq'
                  : /防抖/.test(command)
                    ? 'stabilize'
                    : /切换机位/.test(command)
                      ? 'camera'
                      : /转场/.test(command)
                        ? 'transition'
                        : /调色/.test(command)
                          ? 'color'
                          : undefined))
  if (!id) return
  return { id, style: tr || sub || graphic }
}
export function effectPrompt(command: string, p: Project, literal?: string) {
  if (/删除|移除|去掉/.test(command) && /字幕|转场|画中画|马赛克|滤镜|调色|效果|抠像/.test(command))
    throw Error('请在指令列表中移除对应效果')
  const match = effectMatch(command)
  if (!match) return
  const { id, style } = match
  if (id === 'lut' || command.includes('lut')) throw Error('请在效果面板中导入 .cube 文件')
  const { scope, params } = effectOptions(command, id)
  if (id === 'grade' && !Object.keys(params).length)
    throw Error('请说明色温、色偏或在「专业调色」面板中选择参考镜头')
  const draft = effectDraft(id, p, 0, 0)
  Object.assign(draft.params!, params)
  if (style) draft.params!.style = style
  if (definition(id).text) draft.text = literal
  if (definition(id).video && literal)
    draft.assetId = p.assets.find((a) => a.kind === 'video' && a.name.includes(literal))?.id
  return {
    scope,
    kind: 'effect' as const,
    effect: id,
    params: draft.params,
    assetId: draft.assetId,
    text: draft.text,
  }
}
export const effectSchema = Object.entries(effects)
  .filter(([id]) => id !== 'lut')
  .map(([effect, d]) => ({
    effect,
    name: d.title,
    assetId: d.video ? 'video' : undefined,
    text: d.text,
    whole: d.whole,
    params: Object.fromEntries(
      Object.entries(d.fields).map(([k, f]) => [
        k,
        'choices' in f ? Object.keys(f.choices) : [f.min, f.max, f.initial],
      ]),
    ),
  }))
