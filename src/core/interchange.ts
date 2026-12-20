// Editable subset of ffmpeg-skill/scripts/render.py. No interpreter, filesystem
// access or command text here. Reject stages which cannot be represented so
// callers can instead offer an explicitly flattened movie.
import type { Asset, Cue, Operation, Project, SourceRange, Timeline } from './types'
import { blank, checkAssetCount, checkProject } from './document'
import { compile } from './timeline'
import { graphicStyles, subtitleStyles, countdownFrom } from './graphics'
import { transitionStyles } from './transitions'
import { parseSrt, serializeSrt } from './transcript'
import { frameSize } from './frameSize'
import { editFps } from './editClock'
import { isFrameRate } from './encoding'

type Row = Record<string, unknown>
const eps = 1e-7
function row(v: unknown, label: string, allowed: string): Row {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error(label + ' 应为对象')
  const keys = allowed.split(' ')
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw Error('无法转换字段 ' + label + '.' + k)
  return v as Row
}
function list(v: unknown, label: string, fields: string) {
  if (!Array.isArray(v)) throw Error(label + ' 应为数组')
  return v.map((item, i) => row(item, label + '[' + i + ']', fields))
}
function text(v: unknown, label: string) {
  if (typeof v !== 'string' || !v.trim() || v.includes('\0')) throw Error(label + ' 需要非空文字')
  return v
}
function file(v: unknown, label: string) {
  const s = text(v, label)
  if (s !== s.trim() || /[\r\n]/.test(s) || (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z]:[\\/]/i.test(s)))
    throw Error(label + ' 仅支持本地文件')
  return s
}
function number(v: unknown, label: string, min: number, max: number) {
  const n = typeof v === 'string' && /^-?(?:\d+\.?\d*|\.\d+)$/.test(v) ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max)
    throw Error(label + ' 应在 ' + min + ' 至 ' + max + ' 之间')
  return n
}
function seconds(value: unknown, label: string, fps = 30) {
  if (typeof value !== 'string') return number(value, label, 0, Number.MAX_SAFE_INTEGER)
  const [clock, explicit, ...extra] = value.trim().replace(',', '.').split('@')
  const fields = clock.split(':')
  if (fields.length > 4 || extra.length || (explicit !== undefined && fields.length !== 4))
    throw Error(label + ' 时间格式无效')
  const nums = fields.map((part, i) =>
    number(part, label + ' 时间', 0, i === 0 || i === 3 ? Number.MAX_SAFE_INTEGER : 60),
  )
  if (nums[1] >= 60 || nums[2] >= 60) throw Error(label + ' 时间分秒越界')
  if (fields.length === 4) {
    const rate = explicit === undefined ? fps : number(explicit, label, 0.01, 1000)
    const nominal = Math.round(rate)
    if (!nums.every(Number.isInteger) || !nominal || nums[3] >= nominal)
      throw Error(label + ' SMPTE 帧数无效')
    const ntsc = [24000, 30000, 60000, 120000].find((freq) => Math.abs(freq / 1001 - rate) < 0.0005)
    return ((nums[0] * 3600 + nums[1] * 60 + nums[2]) * nominal + nums[3]) / (ntsc ? ntsc / 1001 : rate)
  }
  return nums.reduce((sum, n) => sum * 60 + n, 0)
}
function read(doc: unknown) {
  const root = row(
    doc,
    'project',
    'output frame fit clips transition graphics overlays captions audio loudness',
  )
  const clips = list(root.clips, 'clips', 'src in out speed')
  if (!clips.length) throw Error('工程 clips 缺少视频片段')
  const sources = clips.map((c, i) => file(c.src, 'clips[' + i + '].src'))
  const audio = row(root.audio ?? {}, 'audio', 'music gain music_volume music_loop')
  if (audio.music != null) sources.push(file(audio.music, 'audio.music'))
  const captions = row(root.captions ?? {}, 'captions', 'srt text ass animate karaoke position')
  if (captions.ass != null || captions.text != null)
    throw Error('外部 captions.text 或 ASS 需要先转成带时间码的 SRT')
  const srt = Object.keys(captions).length ? file(captions.srt, 'captions.srt') : undefined
  return { root, clips, sources, audio, captions, srt }
}

export function recipeSources(doc: unknown): string[] {
  return read(doc).sources
}
export function recipeCaptionPath(doc: unknown): string | undefined {
  return read(doc).srt
}

function projectFrame(root: Row): Pick<Project, 'ratio' | 'fps'> {
  const fields = 'aspect width height fps fit'
  const frame = { ...row(root.frame ?? {}, 'frame', fields), ...row(root.fit ?? {}, 'fit', fields) }
  if (frame.fit != null && frame.fit !== 'pad') throw Error('frame.fit 只支持 pad 留边模式')
  const fps = number(frame.fps ?? 30, 'frame.fps', 23.976, 60)
  if (!isFrameRate(fps)) throw Error('frame.fps 需要 24 至 60 的整数或 23.976、29.97、59.94')
  return { ratio: aspect(frame), ...(fps === 30 ? {} : { fps }) }
}
function aspect(frame: Row): Project['ratio'] {
  const w = frame.width != null ? number(frame.width, 'frame.width', 2, 16384) : undefined
  const h = frame.height != null ? number(frame.height, 'frame.height', 2, 16384) : undefined
  if (!Number.isInteger(w ?? 2) || !Number.isInteger(h ?? 2)) throw Error('frame 尺寸需要整数')
  const ratio = frame.aspect ?? (w && h ? w + ':' + h : undefined)
  if (ratio == null) return 'original'
  const parts = text(ratio, 'frame.aspect').split(':')
  if (parts.length === 2) {
    const r = Number(parts[0]) / Number(parts[1])
    for (const id of ['16:9', '9:16', '1:1'] as const) {
      const [a, b] = id.split(':').map(Number)
      if (Math.abs(r - a / b) < eps) {
        if (w && h && Math.abs(w - h * r) > 1) throw Error('frame 尺寸与画幅不符')
        return id
      }
    }
  }
  throw Error('frame 只支持 16:9、9:16、1:1 或原始画幅')
}
function graphicParams(item: unknown, i: number) {
  const path = 'graphics[' + i + ']'
  const g = row(item, path, 'template start end name title subtitle from duration text top bottom position')
  const style = text(g.template, path + '.template')
  if (!Object.hasOwn(graphicStyles, style)) throw Error(path + ' 不支持该图形模板 ' + style)
  const main =
    style === 'lower-third' ? 'name' : style === 'sticker' ? 'text' : style === 'meme' ? 'top' : 'title'
  const secondary =
    style === 'lower-third' ? 'title' : style === 'title' ? 'subtitle' : style === 'meme' ? 'bottom' : ''
  const allowed = ['template', 'start', 'end']
  const params: NonNullable<Operation['params']> = { style }
  let value: string | undefined
  if (style === 'countdown') {
    allowed.push('from')
    params.from = number(g.from ?? 5, path + '.from', 1, 60)
    if (!Number.isInteger(params.from)) throw Error(path + '.from 需要整数')
  } else if (style !== 'progress') {
    allowed.push(main)
    value = text(g[main], path + '.' + main)
    if (secondary) {
      allowed.push(secondary)
      if (/[\r\n]/.test(value)) throw Error(path + ' 主标题内请勿换行，第二行留给副标题')
      if (g[secondary] != null) value += '\n' + text(g[secondary], path + '.' + secondary)
    }
    if (style === 'hook') allowed.push('duration')
    if (['bug', 'sticker', 'chapter'].includes(style)) {
      allowed.push('position')
      if (g.position != null && g.position !== (style === 'chapter' ? 'bottom-left' : 'top-right'))
        throw Error(path + ' 只支持模板默认位置')
    }
  }
  row(g, path, allowed.join(' '))
  return { g, params, value, path }
}

// Prefer the incoming shot for a layer's start and the outgoing shot for its
// end. A span entirely inside a crossfade must keep both anchors on one shot.
function anchors(t: Timeline, a: number, b: number, label: string) {
  if (!(a >= 0 && a < b && b <= t.duration + 0.00051)) throw Error(label + ' 时间超出成片范围')
  const first = t.clips.findLast((c) => c.start <= a + eps)!
  const last = first.end >= b - eps ? first : t.clips.find((c) => c.end >= Math.min(b, t.duration) - eps)!
  const start = first.sourceStart + Math.max(0, a - first.start) * first.speed
  const end = last.sourceEnd - Math.max(0, last.end - b) * last.speed
  if (end - start < eps) throw Error(label + ' 时间范围过短')
  return { start, end }
}

export function fromRecipe(doc: unknown, assets: Asset[], name: string, srt?: string): Project {
  const { root, clips, sources, audio, captions, srt: path } = read(doc)
  if (assets.length !== sources.length) throw Error('工程素材数量与 clips 和 audio.music 不一致')
  const library = new Map<string, Asset>()
  for (const a of assets) {
    if (!a?.id || !Number.isFinite(a.duration) || a.duration <= 0) throw Error('素材无效')
    const prior = library.get(a.id)
    if (prior && (prior.path !== a.path || prior.duration !== a.duration || prior.kind !== a.kind))
      throw Error('工程素材编号冲突')
    library.set(a.id, a)
  }
  const p: Project = { ...blank(), name, ...projectFrame(root), assets: [...library.values()] }
  const rate = editFps(p.fps)
  function add(fields: Pick<Operation, 'kind' | 'start' | 'end'> & Partial<Operation>) {
    p.operations.push({ ...fields, status: 'applied', id: crypto.randomUUID() })
  }
  // Keep each occurrence's original media range. The edit clock advances
  // only across the selected portions, including repeated or reordered files.
  const ranges: SourceRange[] = []
  let cursor = 0
  clips.forEach((c, i) => {
    const asset = assets[i],
      label = 'clips[' + i + ']'
    if (asset.kind !== 'video') throw Error(label + ' 需要视频素材')
    p.sequence.push(asset.id)
    const a = seconds(c.in ?? 0, label + '.in', asset.fps),
      b = seconds(c.out ?? asset.duration, label + '.out', asset.fps)
    if (!(b - a > eps && b <= asset.duration + eps)) throw Error(label + ' 裁切时间越界')
    const out = Math.min(b, asset.duration)
    ranges.push({ in: a, out })
    const end = cursor + (out - a)
    const value = number(c.speed ?? 1, label + '.speed', 0.25, 4)
    if (value !== 1) add({ kind: 'speed', value, start: cursor, end })
    cursor = end
  })
  if (ranges.some((r, i) => r.in > 0 || r.out < assets[i].duration)) p.ranges = ranges
  const full = { start: 0, end: cursor }
  const tr = row(root.transition ?? {}, 'transition', 'type duration')
  // render.py defaults to a half-second fade even for an omitted transition.
  const style = text(tr.type ?? 'fade', 'transition.type')
  let overlap = 0
  if (style !== 'none') {
    if (!Object.hasOwn(transitionStyles, style)) throw Error('未知转场 transition.type ' + style)
    // Python's round() in join.py resolves half-frame ties to an even frame.
    const frames = number(tr.duration ?? 0.5, 'transition.duration', 0.05, 3) * rate
    overlap = frames % 2 === 0.5 ? Math.floor(frames) : Math.round(frames)
    const duration = Math.min(3, Math.max(0.07, overlap / rate))
    if (clips.length > 1) add({ kind: 'effect', effect: 'transition', params: { style, duration }, ...full })
  }
  if (audio.gain != null)
    add({ kind: 'volume', value: 10 ** (number(audio.gain, 'audio.gain', -96, 0) / 20), ...full })
  const t = compile(p)
  if (style !== 'none' && clips.length > 1) checkTransitions(t, overlap)
  if (audio.music != null) {
    const music = assets.at(-1)!
    if (music.kind !== 'audio') throw Error('audio.music 需要音频素材')
    if (audio.music_loop != null && typeof audio.music_loop !== 'boolean')
      throw Error('audio.music_loop 应为布尔值')
    const end = audio.music_loop ? t.duration : Math.min(t.duration, music.duration)
    add({
      kind: 'music',
      assetId: music.id,
      value: 10 ** (number(audio.music_volume ?? -14, 'audio.music_volume', -96, 0) / 20),
      ...anchors(t, 0, end, 'audio.music'),
    })
  } else if (audio.music_volume != null || audio.music_loop != null) throw Error('缺少 audio.music')
  if (root.loudness != null) {
    const l = row(root.loudness, 'loudness', 'lufs tp')
    if (Object.keys(l).length)
      add({
        kind: 'effect',
        effect: 'loudness',
        params: {
          lufs: number(l.lufs ?? -14, 'loudness.lufs', -36, -5),
          tp: number(l.tp ?? -1, 'loudness.tp', -9, 0),
        },
        ...full,
      })
  }
  if (path) {
    if (!srt) throw Error('缺少 captions.srt 字幕内容')
    const emphasis = captions.position === 'center' && captions.animate === 'pop'
    if (captions.position != null && captions.position !== 'bottom' && !emphasis)
      throw Error('captions.position 只支持 bottom，或配合 pop 使用 center')
    if (captions.karaoke != null && typeof captions.karaoke !== 'boolean')
      throw Error('captions.karaoke 应为布尔值')
    const animate = text(captions.animate ?? 'none', 'captions.animate')
    if (captions.karaoke && animate !== 'none') throw Error('不支持同时应用 captions.animate 和 karaoke')
    if (animate !== 'none' && (animate === 'karaoke' || !Object.hasOwn(subtitleStyles, animate)))
      throw Error('不支持的 captions.animate ' + animate)
    const style = captions.karaoke ? 'karaoke' : animate
    const cues = parseSrt(srt)
    checkCaptions(cues)
    for (const cue of cues) {
      const range = anchors(t, cue.start, cue.end, 'captions.srt')
      if (style === 'none' || emphasis) add({ kind: 'caption', text: cue.text, emphasis, ...range })
      else add({ kind: 'effect', effect: 'subtitle', text: cue.text, params: { style }, ...range })
    }
  }
  const graphics = root.graphics ?? []
  if (!Array.isArray(graphics)) throw Error('graphics 应为数组')
  graphics.forEach((item, i) => {
    const { g, params, value, path } = graphicParams(item, i)
    const start = seconds(g.start ?? 0, path + '.start', rate)
    let end = seconds(g.end ?? t.duration, path + '.end', rate)
    if (params.style === 'hook')
      end = Math.min(end, start + number(g.duration ?? 3, path + '.duration', eps, Number.MAX_SAFE_INTEGER))
    add({ kind: 'effect', effect: 'graphic', params, text: value, ...anchors(t, start, end, path) })
  })
  const overlays = list(root.overlays ?? [], 'overlays', 'text position start end')
  if (overlays.length && (graphics.length || path))
    throw Error('无法同时保留 overlays 文字与字幕或图形的图层顺序')
  overlays.forEach((item, i) => {
    const label = 'overlays[' + i + ']'
    if (item.position !== 'bottom') throw Error(label + ' 仅支持 bottom 文字字幕')
    const range = anchors(
      t,
      seconds(item.start ?? 0, label + '.start', rate),
      seconds(item.end ?? t.duration, label + '.end', rate),
      label,
    )
    add({ kind: 'caption', text: text(item.text, label + '.text'), ...range })
  })
  checkCaptions(compile(p).captions)
  return p
}

function checkTransitions(t: Timeline, frames: number) {
  const rate = editFps(t.fps)
  const tx = t.transitions ?? []
  // join.py needs more than twice the transition length on every shot.
  if (t.clips.some((c) => Math.round((c.end - c.start) * rate) <= frames * 2))
    throw Error('外部转场要求每个镜头时长超过转场时长的两倍')
  if (
    tx.length !== t.clips.length - 1 ||
    tx.some(
      (tr, i) => tr.index !== i + 1 || tr.style !== tx[0].style || Math.round(tr.duration * rate) !== frames,
    )
  ) {
    throw Error('外部工程只支持在所有片段间使用相同样式和时长的转场')
  }
}
function checkCaptions(cues: Cue[]) {
  const sorted = [...cues].sort((a, b) => a.start - b.start)
  if (sorted.some((cue, i) => i && sorted[i - 1].end > cue.start + eps))
    throw Error('外部工程无法保留重叠字幕的显示顺序')
}
function captionData(t: Timeline) {
  const cues: Cue[] = []
  const styles = new Set<string>()
  for (const c of t.captions) {
    cues.push(c)
    styles.add(c.emphasis ? 'emphasis' : 'none')
  }
  const graphics: Operation[] = []
  for (const op of t.effects ?? []) {
    if (op.effect === 'graphic') graphics.push(op)
    if (op.effect !== 'subtitle') continue
    if (graphics.some((g) => g.start < op.end && g.end > op.start))
      throw Error('外部工程会先绘制字幕，请把动画字幕移至动态图形之前')
    cues.push({ id: op.id, text: op.text!, start: op.start, end: op.end })
    styles.add(String(op.params!.style))
  }
  if (styles.size > 1) throw Error('外部 captions 只支持统一字幕动画，无法混用多种样式')
  checkCaptions(cues)
  return { cues, style: [...styles][0] }
}

export function recipeSrt(project: Project): string | undefined {
  const { cues } = captionData(compile(project))
  return cues.length ? serializeSrt(cues) : undefined
}
function exportGraphic(op: Operation) {
  const template = String(op.params!.style)
  const g: Row = { template, start: op.start, end: op.end }
  const value = op.text ?? ''
  const [title, ...lines] = value.trim().split(/\r?\n/)
  const sub = lines.join('\n')
  switch (template) {
    case 'progress':
      break
    case 'countdown':
      g.from = countdownFrom(op)
      break
    case 'lower-third':
      g.name = title
      if (sub) g.title = sub
      break
    case 'title':
      g.title = title
      if (sub) g.subtitle = sub
      break
    case 'meme':
      g.top = title
      if (sub) g.bottom = sub
      break
    case 'sticker':
      g.text = value
      break
    case 'hook':
      g.duration = op.end - op.start
      g.title = value
      break
    default:
      g.title = value
  }
  return g
}
export type RecipeConflict = { reason: string; operations: string[]; asset?: string }

// Both the review panel and the writer use this pass. Collect all incompatible
// operations instead of making a user fix them one at a time. Never return a
// candidate JSON if any edit could not be represented.
function buildRecipe(project: Project, t: Timeline, srtFile?: string) {
  if (!t.clips.length) throw Error('没有可导出的片段')
  const conflicts: RecipeConflict[] = []
  function reject(reason: string, operations: string[] = [], asset?: string) {
    conflicts.push({ reason, operations, asset })
  }
  function inspect<T>(fn: () => T, ops: string[] = [], asset?: string) {
    try {
      return fn()
    } catch (e) {
      reject((e as Error).message, ops, asset)
    }
  }

  const assets = new Map(project.assets.map((a) => [a.id, a]))
  const ops = new Map(project.operations.map((op) => [op.id, op]))
  const path = (id: string) => inspect(() => file(assets.get(id)?.path, '素材'), [], id)
  const reframed = new Set<string>()
  const zooms = new Set<string>()
  const volumes = new Set<string>()
  const stills = new Set<string>()
  const clips = t.clips.map((c) => {
    if (assets.get(c.assetId)?.still) stills.add(c.assetId)
    for (const id of c.opIds) {
      const kind = ops.get(id)?.kind
      if ((kind === 'zoom' && c.zoom !== 1) || kind === 'motion') zooms.add(id)
      if (kind === 'reframe' && project.ratio === '9:16') reframed.add(id)
      if (kind === 'volume') volumes.add(id)
    }
    const clip: Row = { src: path(c.assetId) }
    if (c.in > eps) clip.in = c.in
    if (c.out < assets.get(c.assetId)!.duration - eps) clip.out = c.out
    if (c.speed !== 1) clip.speed = c.speed
    return clip
  })
  for (const id of stills) reject('外部工程无法可靠保留主轨图片的显示时长，请选择合成工程', [], id)
  if (reframed.size) reject('外部工程无法保留逐片段竖版构图，请选择合成工程', [...reframed])
  if (zooms.size) reject('外部 clips 无法表达推近或缩放画面', [...zooms])
  // Explicit "none" prevents render.py from inserting a 0.5 s fade. Use the
  // delivery dimensions also at join time to avoid padding the picture twice.
  const tr = t.transitions?.[0]
  let transition: Row = { type: 'none' }
  if (tr) {
    const frames = Math.round(tr.duration * editFps(t.fps))
    inspect(
      () => checkTransitions(t, frames),
      t.transitions!.map((step) => step.id),
    )
    transition = { type: tr.style, duration: Math.min(3, Math.max(0.07, tr.duration)) }
  }
  const frame: Row = { fps: project.fps ?? 30 }
  if (project.ratio !== 'original')
    Object.assign(frame, frameSize(project, 1080), { aspect: project.ratio, fit: 'pad' })
  else {
    const base = assets.get(project.sequence[0])!
    const first = assets.get(t.clips[0].assetId)!
    if (base.width * first.height !== base.height * first.width)
      reject('原始画幅与第一个保留片段不一致，请先指定画幅', [], first.id)
  }
  const root: Row = { clips, transition, frame }
  for (const o of t.overlays ?? [])
    reject(
      o.layer
        ? '外部工程无法保留叠加轨道及位置关键帧，请选择合成工程'
        : '外部工程无法精确保留补充视频的裁切与铺放，请选择合成工程',
      [o.id],
    )
  for (const fade of t.fades ?? []) reject('外部工程无法保留局部过黑转场', [fade.id])
  const graphics: Row[] = []
  const captions = t.captions.map((cue) => cue.id)
  const styled = t.captions.filter((cue) => cue.captionStyle).map((cue) => cue.id)
  if (styled.length) reject('外部工程无法保留自定义字幕样式和位置，请选择合成工程', styled)
  for (const op of t.effects ?? []) {
    if (op.effect === 'graphic') graphics.push(exportGraphic(op))
    else if (op.effect === 'loudness') root.loudness = { lufs: op.params!.lufs, tp: op.params!.tp }
    else if (op.effect === 'subtitle') captions.push(op.id)
    else reject('外部工程无法转换效果 ' + op.effect, [op.id])
  }
  if (graphics.length) root.graphics = graphics
  const data = inspect(() => captionData(t), captions)
  if (data?.cues.length) {
    const { cues, style } = data
    if (srtFile) {
      const cap: Row = { srt: file(srtFile, '字幕文件') }
      if (style === 'karaoke') cap.karaoke = true
      else if (style === 'emphasis') Object.assign(cap, { position: 'center', animate: 'pop' })
      else if (style !== 'none') cap.animate = style
      root.captions = cap
    } else {
      if (style !== 'none' || graphics.length) reject('含动画或动态图形的字幕需要同时导出 SRT 文件', captions)
      root.overlays = cues.map(({ text, start, end }) => ({ text, start, end, position: 'bottom' }))
    }
  }
  function decibels(volume: number, ids: string[]) {
    const db = 20 * Math.log10(volume)
    if (db < -96) reject('外部工程不支持完全静音或低于 -96 dB 的音量', ids)
    return db
  }
  const audio: Row = {}
  if (t.mixer) reject('外部工程无法保留逐轨混音和音量关键帧，请选择合成工程')
  const detached = t.music.filter((m) => m.detached)
  if (detached.length)
    reject(
      '外部工程无法保留音画分离的独立音轨，请选择合成工程',
      detached.map((m) => m.id),
    )
  const volume = t.clips[0].volume
  if (t.clips.some((c) => c.volume !== volume)) reject('外部工程只支持全片统一音量', [...volumes])
  else if (volume !== 1) audio.gain = decibels(volume, [...volumes])
  const music = t.music.filter((m) => !m.detached)
  if (music.length) {
    for (const track of music)
      if (track.mediaOffset) reject('外部工程无法保留配乐的素材入点，请选择合成工程', [track.id])
    const m = music[0],
      duration = assets.get(m.assetId)!.duration
    const loop = m.end > duration + eps
    const end = loop ? t.duration : Math.min(duration, t.duration)
    if (music.length !== 1 || m.start > eps || Math.abs(m.end - end) > eps)
      reject(
        '外部工程只支持从开头播放的一条完整或循环配乐',
        music.map((m) => m.id),
      )
    audio.music = path(m.assetId)
    audio.music_volume = decibels(m.volume, [m.id])
    if (loop) audio.music_loop = true
  }
  if (Object.keys(audio).length) root.audio = audio
  if (conflicts.length) return { conflicts }
  return { conflicts, json: root, cues: data?.cues }
}

export function toRecipe(project: Project, srtFile?: string): object {
  const result = buildRecipe(project, checkProject(project), srtFile)
  if (!result.json) throw Error(result.conflicts[0].reason)
  return result.json
}

// The desktop path always writes a sidecar for captions. Validate against the
// actual importer before offering a destination, including SRT rounding.
export function prepareRecipe(project: Project, timeline: Timeline, srtFile: string) {
  const { conflicts, json, cues } = buildRecipe(project, timeline, srtFile)
  if (!json) return { conflicts }
  try {
    const srt = cues?.length ? serializeSrt(cues) : undefined
    const files = recipeSources(json)
    checkAssetCount(files.length)
    const assets = new Map(project.assets.map((a) => [a.path, a]))
    const reopened = fromRecipe(
      json,
      files.map((path) => assets.get(path)!),
      project.name,
      srt,
    )
    checkProject(reopened)
    return { conflicts, json, srt }
  } catch (error) {
    conflicts.push({ reason: '工程回读检查失败 · ' + (error as Error).message, operations: [] })
    return { conflicts }
  }
}
