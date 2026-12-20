import { normalizeCommand } from './commandText'
import { mediaRoles } from './mediaRoles'
import { matchingSticker, stickerCatalog } from './stickerCatalog'
import type { StickerInstruction } from './stickerPlan'
import { isStickerAsset } from './stickers'
import { outputSpan } from './timeline'
import type { Asset, Clip, Project, Timeline } from './types'

const labels = new Map([
  ...stickerCatalog.map(({ name, key }) => [name, key] as const),
  ['爱心', 'heart'],
  ['红心', 'heart'],
  ['心形', 'heart'],
  ['心型', 'heart'],
  ['箭头', 'pointer'],
  ['闪光', 'spark'],
  ['笑脸', 'smile'],
  ['打勾', 'check'],
  ['定位标记', 'pin'],
  ['五角星', 'star'],
  ['星形', 'star'],
  ['星型', 'star'],
  ['气泡', 'bubble'],
  ['圆圈', 'ring'],
  ['王冠', 'crown'],
])
const pattern = [...labels.keys()].sort((a, b) => b.length - a.length).join('|')
const stockName = new RegExp(pattern)
const quoted = /“([^”]+)”|「([^」]+)」|"([^"]+)"|‘([^’]+)’|'([^']+)'/g
const placement =
  /(?:左上|右上|左下|右下)(?:角|方)?|(?:左|右|上|下)(?:侧|边|方)|中央|正中间?|中间|居中|中心|x(?:=|为)?(\d+(?:\.\d+)?)%?[,、]?y(?:=|为)?(\d+(?:\.\d+)?)%?/g
const activeEdit =
  /移动|移[到至]|换[为成]|改[为成]|替换|旋转|缩放|放大|缩小|拉近|透明度|入场|关键帧|弹入|淡入|上浮|摇摆|叠加轨|时长|大小/
const add = /添加|(?<!叠)加(?!速|快|倍)|(?<!缩)放(?!大|慢)|贴上|贴(?:一?[张个枚颗])|插入|新增/
const unsupported = () => Error('请单独说明贴纸名称、时间和位置，例如“第 2 到 5 秒在右上角放一个跳动的爱心”')

export function looksLikeStickerCommand(prompt: string, activeId?: string) {
  const text = normalizeCommand(
    prompt.replace(/\n/g, '，').replace(quoted, (_, ...groups) => {
      const label = groups.slice(0, 5).find((v) => v !== undefined)
      return labels.has(label) ? label : ''
    }),
  )
  // Inspect each clause without splitting quoted filenames and captions.
  return [text, ...text.split(/[,。;！？!]+|然后|接着|并且|再(?=把|将|删|剪|去|分割|加|放|调)/)].some((s) =>
    stickerPhrase(s, activeId),
  )
}

const removal = /删|移除|去掉|剪掉|去除|裁掉|切掉|只保留|剪成|剪到/
function stickerPhrase(s: string, activeId?: string) {
  if (/字幕|文字|标题|水印|配乐|音量|音乐|转场|逐字稿|音频|背景音|原声|变速|旁白/.test(s)) return false
  if (/贴纸|贴图/.test(s)) return true
  if (/音效|特效|滤镜|心跳声|^请?注意/.test(s)) return false
  // A request to remove a named sticker must never fall through to a timeline cut.
  if (
    stockName.test(s) &&
    (add.test(s) ||
      activeEdit.test(s) ||
      s.search(placement) >= 0 ||
      removal.test(s) ||
      /从[左右上下]到[左右上下]/.test(s))
  )
    return true
  if (!activeId) return false
  const action = s.replace(/^(?:请帮我|请|帮我)?(?:把|将|让)?/, '')
  if (/^(?:它|这个|这张|刚才的|刚刚的|选中的)/.test(action))
    return activeEdit.test(action) || removal.test(action) || /放到|放在|调整/.test(action)
  return /^(?:换为|换成|替换|移到|移动到|移至|放到|放在|旋转|不透明度|入场动画|弹入|上浮|摇摆)/.test(action)
}

const positions: Record<string, [number, number]> = {
  左上: [18, 18],
  右上: [82, 18],
  左下: [18, 82],
  右下: [82, 82],
  上: [50, 18],
  下: [50, 82],
  左: [18, 50],
  右: [82, 50],
  中: [50, 50],
}
function position(name: string) {
  const [x, y] = positions[name.slice(0, 2)] ?? positions[name[0]] ?? positions.中
  return { x, y }
}

// Only sticker-role assets are addressable by name. Quoted file names are
// matched before interpreting numbers or verbs inside them as parameters.
function identify(text: string, assets: Asset[]) {
  const refs: string[] = []
  const named = (name: string) => {
    const token = name.normalize('NFKC').toLowerCase()
    const found = assets.filter((a) => {
      const filename = a.name.normalize('NFKC').toLowerCase()
      return filename === token || filename.replace(/\.[^.]+$/, '') === token
    })
    if (found.length > 1) throw Error('存在同名贴纸，请提供完整且唯一的贴纸文件名')
    const key = labels.get(name)
    if (!found.length && !key) throw Error('找不到这张贴纸，请先将图片或 GIF 导入贴纸库')
    refs.push(found[0]?.id ?? 'builtin:' + key)
    return '◇'
  }
  if (text.includes('◇')) throw unsupported()
  const literals: string[] = []
  let s = normalizeCommand(
    text.replace(quoted, (_, ...groups) => {
      literals.push(groups.slice(0, 5).find((v) => v !== undefined))
      return '◇'
    }),
  )
  s = s.replace(new RegExp('◇|' + pattern, 'g'), (match) => {
    if (match === '◇') return named(literals.shift()!)
    refs.push('builtin:' + labels.get(match))
    return '◇'
  })
  if (!refs.length && /贴纸|贴图/.test(s)) {
    const names = assets
      .map((a) => a.name.replace(/\.[^.]+$/, ''))
      .filter((n) => {
        const token = normalizeCommand(n)
        return token && ['贴纸', '贴图'].some((mark) => s.includes(token + mark) || s.includes(mark + token))
      })
    if (names.length > 1) throw Error('请用引号注明要使用的贴纸文件名')
    if (names.length === 1) s = s.replace(normalizeCommand(names[0]), named(names[0]))
  }
  return { s, refs }
}

function targetSticker(p: Project, ref?: string, activeId?: string) {
  const ids = new Set(
    p.assets
      .filter((a) => {
        if (ref === undefined || a.id === ref) return true
        const stem = a.name.replace(/\.[^.]+$/, '')
        return ref === 'builtin:' + (matchingSticker(a)?.key ?? labels.get(stem) ?? stem.toLowerCase())
      })
      .map((a) => a.id),
  )
  const options = p.operations.filter(
    (o) =>
      o.kind === 'overlay' && o.layer?.sticker && o.status === 'applied' && o.assetId && ids.has(o.assetId),
  )
  if (activeId) {
    const match = options.find((o) => o.id === activeId)
    if (match) return match
    if (!ref) throw Error('所选贴纸已失效，请重新选择')
  }
  if (options.length !== 1)
    throw Error(
      options.length
        ? '存在多张匹配贴纸，请先选中要修改的那张'
        : '未找到已应用的目标贴纸，请先放置或选中一张贴纸',
    )
  return options[0]
}

function timing(
  s: string,
  total: number,
  playhead: number,
  selected?: Clip,
  current?: { start: number; duration: number },
) {
  let start: number | undefined, end: number | undefined
  const length = s.match(/(?:持续|显示|时长|停留)(?:调到|设为|改为|改成|为)?(\d+(?:\.\d+)?)秒/)
  if (length) s = s.replace(length[0], '')
  const range = s.match(/第?(\d+(?:\.\d+)?)秒?(?:开始)?(?:到|至|~|-|–|—)第?(\d+(?:\.\d+)?)秒/)
  const edge = s.match(/(开头|片头|前|最后|片尾|结尾|后)(\d+(?:\.\d+)?)秒/)
  const times = [...s.matchAll(/第?(\d+(?:\.\d+)?)秒/g)]
  if (range) {
    start = Number(range[1])
    end = Number(range[2])
    s = s.replace(range[0], '')
  } else if (edge) {
    const n = Number(edge[2])
    start = /最后|结尾|片尾|后/.test(edge[1]) ? total - n : 0
    end = start + n
    s = s.replace(edge[0], '')
  } else if (times.length) {
    start = Number(times[0][1])
    s = s.replace(times[0][0], '')
    if (times.length === 2 && /移动|移到|飞到|滑到|关键帧/.test(s)) {
      end = Number(times[1][1])
      s = s.replace(times[1][0], '')
    }
  } else if (/全片|全程|整段视频/.test(s)) {
    start = 0
    end = total
    s = s.replace(/全片|全程|整段视频/, '')
  } else if (/选区|这段|当前片段|选中的片段/.test(s)) {
    if (!selected) throw Error('请先框选时间范围或指定起止秒数')
    start = selected.start
    end = selected.end
    s = s.replace(/选区内?|这段视频|这段|当前片段|选中的片段/, '')
  } else if (/这里|此处|现在/.test(s)) {
    start = playhead
    s = s.replace(/这里|此处|现在/, '')
  }
  if (end !== undefined && length) throw Error('贴纸的起止和时长请只指定一种')
  if (current && start === undefined && !length) return { text: s, duration: current.duration }
  start ??= current?.start ?? (playhead >= total ? 0 : playhead)
  const duration = length ? Number(length[1]) : (current?.duration ?? Math.min(3, total - start))
  end ??= start + duration
  if (!(start >= 0 && end > start && end <= total + 1e-8))
    throw Error('贴纸时间需在当前成片内，且结束晚于开始')
  return { text: s, duration: end - start, range: { start, end } }
}

export function localStickerCommands(
  prompt: string,
  project: Project,
  timeline: Timeline,
  time: number,
  selected?: Clip,
  activeId?: string,
): StickerInstruction[] | undefined {
  if (!looksLikeStickerCommand(prompt, activeId)) return
  const roles = mediaRoles(project)
  const library = project.assets.filter(
    (a) => roles.get(a.id) === 'sticker' && !a.offline && isStickerAsset(a),
  )
  const { s: command, refs } = identify(prompt, library)
  let s = command
  if (removal.test(s.replace(/去掉(?:入场)?动画/, '')) || /停用|撤销/.test(s))
    throw Error('请在叠加轨选中贴纸后删除或隐藏')
  if (/不要|别|不加/.test(s)) throw unsupported()
  const replacements = s.match(
    /(?:替换|更换|换|改)[为成](?:一?[张枚个颗])?(?:贴纸|贴图)?(?:跳动的?|动态的?)?◇/g,
  )
  const change = !!replacements
  if (replacements && (replacements.length > 1 || add.test(s.slice(0, s.indexOf(replacements[0])))))
    throw unsupported()
  if (refs.length > (change ? 2 : 1)) throw Error('请一次指定一张贴纸，替换时请说明原贴纸和新贴纸')
  const update =
    change ||
    !add.test(s) ||
    /它|这张|这个|选中的?贴纸|刚才|刚刚/.test(s) ||
    /(?:把|将|给)◇(?:贴纸)?(?:放到|放在|加|添加)|◇(?:贴纸)?(?:加|添加)(?:入场|关键帧)/.test(s)
  const result: StickerInstruction = { kind: 'sticker' }
  const target = update ? targetSticker(project, change ? refs.at(-2) : refs[0], activeId) : undefined
  if (target) result.target = target.id
  if (!target || change) {
    if (!refs.length) throw Error('请指定贴纸名称，导入的贴纸请用引号注明文件名')
    result.assetId = refs.at(-1)
  }
  s = s.replace(
    /(?:第?(\d+|[一二三四])(?:号|条)?(?:叠加)?轨(?:道)?|(?:叠加)?轨(?:道)?第?(\d+|[一二三四]))(?:上(?!方))?/,
    (_, a, b) => {
      const v = a ?? b
      result.track = Number(v) || '一二三四'.indexOf(v) + 1
      return ''
    },
  )
  const fields = [
    [
      'scale',
      /(?:缩放|大小|尺寸|放大(?=到|为)|缩小(?=到|为))(?:调到|调为|设为|改成|改为|到|为)?(\d+(?:\.\d+)?)%?/,
    ],
    ['rotation', /(?:逆时针|顺时针)?旋转(?:到|为)?(-?\d+(?:\.\d+)?)(?:度|°)?/],
    ['opacity', /(?:不透明度|透明度)(?:调到|调为|设为|改为|改成|到|为)?(\d+(?:\.\d+)?)%?/],
  ] as const
  for (const [key, pattern] of fields)
    s = s.replace(pattern, (m, n) => {
      result[key] = m.startsWith('透明度') ? 100 - Number(n) : m.startsWith('逆时针') ? -Number(n) : Number(n)
      return ''
    })
  s = s.replace(/(?:无|取消|去掉)(?:入场)?动画|弹入|淡入|上浮|摇摆/, (m) => {
    result.intro = m.endsWith('动画') ? '无' : (m as StickerInstruction['intro'])
    return ''
  })
  const current = target && outputSpan(timeline, target.start, target.end)
  const { text, duration, range } = timing(s, timeline.duration, time, selected, current)
  Object.assign(result, range)
  s = text.replace(/从([上下左右])(?:到|移到|移动到|往)([上下左右])(?![上下左右角边侧])/g, '从$1侧到$2侧')
  const points = Array.from(s.matchAll(placement), ([label, x, y]) =>
    x ? { x: Number(x), y: Number(y) } : position(label),
  )
  if (
    points.length > 2 ||
    (/关键帧/.test(s) && points.length !== 2) ||
    (/动画|入场/.test(s) && !result.intro && points.length !== 2)
  )
    throw unsupported()
  if (points.length) {
    Object.assign(result, points[0])
    if (points.length === 2) {
      if (!/从|移动|滑到|飞到|移至|移到|关键帧|开始.*结束/.test(s)) throw unsupported()
      result.keys = [
        { time: 0, ...points[0] },
        { time: duration, ...points[1] },
      ]
    }
    s = s.replace(placement, '')
  }
  // Only connective words may remain after consuming the names, values and time scopes.
  const rest = s
    .replace(
      /请帮我|帮我|请|把|将|给|让|刚才|刚刚|选中|当前|这个|这张|它|一?[个张枚只颗]|◇|跳动|动态|的|贴纸|贴图/g,
      '',
    )
    .replace(
      /添加|加上?|摆?放(?:置|上|入|在)?|贴上?|插入|新增|更换|替换|换|改|移动?|滑|飞|设置|调整|设|为|成|在|从|至|到|并且|并|然后|再/g,
      '',
    )
    .replace(/开始|结束|起|画面|屏幕|位置|关键帧|动画|入场|[,。;!、]/g, '')
  if (rest || (target && Object.keys(result).length === 2)) throw unsupported()
  return [result]
}
