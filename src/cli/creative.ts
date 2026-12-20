import { matchClips } from './grade'
import { findMedia, indexMedia, findFields } from './find'
import { createHash } from 'node:crypto'
import {
  animate,
  beatMoves,
  buildMontage,
  cutCandidates,
  descriptions,
  indexes,
  keyHeight,
  keyWidth,
  layers,
  montage,
  quantize,
  storyStyles,
  totalSeconds,
  type Shot,
} from '../core/creative'
import { checkProject } from '../core/document'
import { editFps } from '../core/editClock'
import { musicPosition } from '../core/recordingPlayback'
import { clipReframe, setClipReframe, validateReframe, type Reframe } from '../core/reframe'
import { trackingRequest } from '../core/trackingFollow'
import { trackingFields, trackingInput } from './tracking'
import { reframeRequest } from '../core/reframeFollow'
import { reframeImages } from '../desktop/reframeFollow'
import { scenePartSeconds } from '../core/scenes'
import { createShortVersions, shortsRequest } from '../core/shorts'
import { reviewMatches, speakerGroups } from '../core/speakerReview'
import { speakerName } from '../core/transcript'
import { identifySpeakers } from '../desktop/speakers'
import { checkTrackLocks } from '../core/trackLocks'
import type { Asset, Project } from '../core/types'
import { createIntelligence } from '../desktop/aiTasks'
import { musicBeats, storyboard } from '../desktop/creativeMedia'
import { capabilities } from '../desktop/intelligence'
import { resolveAsset } from './edit'
import { CliError, invalid, object, text } from './io'

const inputs = {
  grade: ['reference', 'referenceTime', 'clips', 'source', 'grades'],
  tracking: [...trackingFields, 'subject', 'source'],
  reframe: ['clip', 'subject', 'portrait', 'frame', 'source'],
  shorts: ['count', 'seconds', 'prompt', 'shorts', 'source'],
  speakers: ['mode', 'local', 'assignments'],
  scenes: ['assetId', 'part'],
  index: ['assetId', 'part', 'kind'],
  find: findFields,
  search: ['assetId', 'part', 'query'],
  montage: ['assetId', 'part', 'mode', 'ranges', 'prompt', 'seconds', 'pins'],
  animation: ['script', 'includeText', 'layers'],
  beats: ['musicId', 'part', 'radius', 'smart', 'matches'],
}

function windowFor(duration: number, part: number) {
  const start = part * scenePartSeconds
  if (!(start < duration)) invalid('所选分析区间超出素材时长')
  return { start, end: Math.min(start + scenePartSeconds, duration) }
}

function ranges(input: unknown, window: { start: number; end: number }, limit = 240) {
  if (!Array.isArray(input) || input.length > limit) invalid('请提供最多 ' + limit + ' 个片段')
  return montage(
    input.map((row) => {
      const { start, end } = object(row, '保留片段', ['start', 'end'])
      if (
        typeof start !== 'number' ||
        typeof end !== 'number' ||
        !(start >= window.start && end > start && end <= window.end)
      )
        invalid('片段时间应在当前原片分析区间内')
      return { start, end, text: '指定保留' }
    }),
    window.end,
  )
}

// Only the explicit index task saves descriptions. Pass through the exact
// identity of the sampled file so a replacement cannot inherit its results.
async function describe(
  asset: Asset,
  part: number,
  signal: AbortSignal,
  ask: ReturnType<typeof createIntelligence>,
  progress: (s: string) => void,
) {
  progress('正在本机提取原片关键画面')
  const { frames, token } = await storyboard(asset, part, signal)
  const { createCanvas } = await import('@napi-rs/canvas')
  const canvas = createCanvas(keyWidth, keyHeight)
  const context = canvas.getContext('2d')
  const image = context.createImageData(keyWidth, keyHeight)
  const batchId = crypto.randomUUID()
  const shots: Shot[] = []
  for (let i = 0; i < frames.length; i += 8) {
    const batch = frames.slice(i, i + 8)
    const images: string[] = []
    for (const frame of batch) {
      signal.throwIfAborted()
      image.data.set(frame.pixels)
      context.putImageData(image, 0, 0)
      images.push('data:image/jpeg;base64,' + (await canvas.encode('jpeg', 84)).toString('base64'))
    }
    signal.throwIfAborted()
    progress('正在理解镜头 · ' + (i + batch.length) + ' / ' + frames.length)
    const reply = await ask(
      'scenes',
      {
        frames: batch.map(({ time }, j) => ({ id: i + j + 1, time })),
        images,
        batchId,
        totalFrames: frames.length,
      },
      signal,
    )
    shots.push(...descriptions(reply, batch, i + 1))
  }
  return { token, shots }
}

export async function creative(
  p: Project,
  task: string,
  data: Record<string, unknown>,
  signal: AbortSignal,
  allowRemote: boolean,
  progress: (s: string) => void,
  previewOnly = false,
): Promise<{ result: unknown; project?: Project }> {
  signal.throwIfAborted()
  if (!Object.hasOwn(inputs, task)) invalid('创作任务支持 ' + Object.keys(inputs).join('、'))
  object(data, task, inputs[task as keyof typeof inputs])
  const t = checkProject(p)
  const ask = createIntelligence(async () => allowRemote === true)
  function authorize(scope: string) {
    if (allowRemote !== true)
      throw new CliError('REMOTE_DENIED', '需要发送' + scope + '，同意后请添加 --allow-remote', 4)
    if (!capabilities().llm) throw Error('请配置剪辑模型服务地址及模型名称')
  }
  function propose(result: unknown, change: Partial<Project>) {
    signal.throwIfAborted()
    const project = { ...p, ...change }
    const after = checkProject(project)
    if (after.duration < 1 / editFps(after.fps) - 1e-8) throw Error('请至少保留一帧画面')
    checkTrackLocks(new Set(p.trackLocks), p, t, project, after)
    return { result, project }
  }

  // Reviewed proposals can be fed back as params. Recheck them against this
  // timeline without asking the model to generate a different plan.
  if (task === 'find') return findMedia(p, t, data, signal, previewOnly)
  if (task === 'grade') {
    const { operations, result } = await matchClips(p, t, data, signal, progress, previewOnly)
    return propose(result, { operations })
  }
  if (task === 'tracking') {
    const { session, main, source, options, apply } = trackingInput(p, t, data)
    let keys = data.keys
    if (keys !== undefined || data.source !== undefined) {
      object(data, task, [...trackingFields, 'source'])
      if (data.source !== source) throw new CliError('CONFLICT', '工程、画面或跟踪目标已变化，请重新审阅', 3)
    } else {
      if (!previewOnly) invalid('请先生成并检查跟踪建议，再用 result.params 离线应用')
      const subject = data.subject === undefined ? '人脸' : text(data.subject, 'subject')
      const request = trackingRequest(p, session.clip, session.initial.keys, subject)
      authorize('指定片段的原画缩略图（未应用遮挡）和主体说明')
      progress('正在提取跟踪参考画面')
      const images = await reframeImages(main, request.times, signal, session.clip.out)
      signal.throwIfAborted()
      keys = request.decode(await ask('tracking', { ...request.payload, images }, signal))
    }
    const params = { ...options, keys, source }
    return propose(
      { params, review: '跟踪位置按当前画幅计算。请用合成预览复核快速移动、转场和遮挡。' },
      { operations: apply(keys) },
    )
  }
  if (task === 'reframe') {
    const { clip: ordinal, portrait = false } = data
    if (
      typeof ordinal !== 'number' ||
      !Number.isSafeInteger(ordinal) ||
      ordinal < 1 ||
      ordinal > t.clips.length
    )
      invalid('请指定当前时间线的片段编号 clip，从 1 开始')
    if (typeof portrait !== 'boolean') invalid('portrait 应为布尔值')
    if (p.trackLocks?.includes('video')) invalid('视频轨已锁定，请先解锁')
    const clip = t.clips[ordinal - 1]
    const asset = p.assets.find((a) => a.id === clip.assetId)!
    const source = createHash('sha256')
      .update(
        JSON.stringify([
          p.revision,
          asset.fingerprint ?? asset.path,
          ordinal,
          clip.in,
          clip.out,
          clip.speed,
          clip.reframe,
        ]),
      )
      .digest('hex')
    let frame: Reframe
    if (data.frame !== undefined || data.source !== undefined) {
      object(data, task, ['clip', 'portrait', 'frame', 'source'])
      if (data.source !== source) throw new CliError('CONFLICT', '工程或构图片段已变化，请重新审阅', 3)
      frame = data.frame as Reframe
      validateReframe(frame)
    } else {
      const subject = data.subject === undefined ? '人物' : text(data.subject, 'subject')
      const request = reframeRequest(asset, clip, clipReframe(clip), subject)
      authorize('指定片段的低清原画缩略图（未应用打码或其他效果）和主体描述')
      progress('正在提取构图参考画面')
      const images = await reframeImages(asset, request.times, signal, clip.out)
      signal.throwIfAborted()
      const raw = await ask('reframe', { ...request.payload, images }, signal)
      frame = request.decode(raw)
    }
    const params = { clip: ordinal, portrait, frame, source }
    const operations = setClipReframe(p, clip, frame)
    return propose({ params }, { operations, ratio: portrait ? '9:16' : p.ratio })
  }
  if (task === 'shorts') {
    const { count = 3, seconds = 30, prompt } = data
    if (typeof count !== 'number' || typeof seconds !== 'number') invalid('count、seconds 必须是数字')
    if (prompt !== undefined && typeof prompt !== 'string') invalid('prompt 必须是文本')
    const request = shortsRequest(p, { count, seconds, prompt })
    // Sentence numbers are relative to the current cut. Bind them to the
    // reviewed material even when another project has the same revision.
    const media = new Map(p.assets.map((a) => [a.id, a.fingerprint ?? a.path]))
    const clips = t.clips.map((c) => [media.get(c.assetId), c.in, c.out, c.speed])
    const source = createHash('sha256')
      .update(JSON.stringify([p.revision, clips, request.payload.lines]))
      .digest('hex')
    let reply
    if (data.shorts !== undefined || data.source !== undefined) {
      object(data, task, ['count', 'seconds', 'shorts', 'source'])
      if (!Array.isArray(data.shorts) || typeof data.source !== 'string')
        invalid('请传入审阅返回的完整 params，包含 shorts 与 source')
      if (data.source !== source) throw new CliError('CONFLICT', '工程、素材或台词已变化，请重新审阅短片', 3)
      reply = { shorts: data.shorts }
    } else {
      authorize('成片中的完整语句、时间、条数、时长与主题要求')
      progress('正在按主题推荐独立短片')
      reply = object(await ask('shorts', request.payload, signal), '短片推荐')
    }
    const shorts = request.decode(reply)
    const result = { shorts, params: { count, seconds, source, shorts: reply.shorts } }
    // A user can review ten suggestions even with only one free version slot.
    if (previewOnly) return { result }
    const additions = createShortVersions(p, shorts)
    return propose(result, { versions: [...(p.versions ?? []), ...additions] })
  }
  if (task === 'speakers') {
    const lines = p.transcript
    if (!lines?.length) throw Error('请先转录或导入逐字稿')
    if (p.trackLocks?.includes('caption')) throw Error('字幕轨已锁定，请先解锁')
    const names = new Map<string, string>()
    let conflicts = 0,
      skipped = 0
    if (data.assignments !== undefined) {
      object(data, task, ['assignments'])
      if (
        !Array.isArray(data.assignments) ||
        !data.assignments.length ||
        data.assignments.length > lines.length
      )
        invalid('请提供有效的逐句标注数组')
      const byId = new Map(lines.map((c) => [c.id, c]))
      for (const item of data.assignments) {
        const { id, speaker } = object(item, '标注', ['id', 'speaker'])
        const name = speakerName(speaker)
        if (!name) invalid('说话人名称应为 1 至 40 个有效字符')
        if (typeof id !== 'string' || !byId.has(id) || names.has(id)) invalid('逐字稿编号不存在或重复')
        if (byId.get(id)!.speaker) invalid('已有姓名的语句不会被覆盖')
        names.set(id, name)
      }
    } else {
      const { mode, local = false } = data
      if (mode !== 'mixed' && mode !== 'stereo' && mode !== 'cross')
        invalid('mode 需要为 mixed、stereo 或 cross')
      if (typeof local !== 'boolean') invalid('local 必须为布尔值')
      const useModel = mode === 'cross' && !local && !!capabilities().llm
      if (useModel) authorize('匿名说话人分组和台词示例')
      progress('正在本机分析原声音轨')
      const voices = await identifySpeakers(p, signal, mode)
      if (mode === 'cross') {
        const { rows, skipped: unknown, payload } = speakerGroups(p, t, voices)
        if (new Set(rows.map((g) => g.source)).size < 2) throw Error('跨片校对需要至少两份可比较的原片发言')
        const prediction = useModel ? await ask('speakers', payload, signal) : undefined
        const review = reviewMatches(rows, lines, prediction)
        conflicts = review.conflicts
        skipped = unknown
        for (const s of review.suggestions)
          for (const group of s.groups)
            for (const line of group.lines) if (!line.speaker) names.set(line.id, s.name)
      } else {
        for (const [i, cue] of voices.entries())
          if (!lines[i].speaker && cue.speaker) names.set(cue.id, cue.speaker)
        skipped = voices.filter((c) => !c.speaker).length
      }
    }
    const assignments = Array.from(names, ([id, speaker]) => ({ id, speaker }))
    const result = { conflicts, skipped, params: { assignments } }
    if (!assignments.length) return { result }
    return propose(result, {
      transcript: lines.map((c) => (names.has(c.id) ? { ...c, speaker: names.get(c.id)! } : c)),
    })
  }
  if (task === 'animation') {
    if (!t.duration) throw Error('请先添加视频到主轨')
    let reply: unknown = data
    if (data.layers === undefined) {
      const script = text(data.script, 'script').trim()
      if (script.length > 12000) invalid('脚本最多 12000 个字符')
      const { includeText = false } = data
      if (typeof includeText !== 'boolean') invalid('includeText 必须为布尔值')
      authorize(includeText ? '脚本、成片时长、模板名和成片字幕节选' : '脚本、成片时长和模板名')
      const captions = includeText
        ? t.captions.slice(0, 200).map(({ start, end, text }) => ({ start, end, text: text.slice(0, 400) }))
        : []
      progress('正在编排图文动画')
      reply = await ask('animation', { script, duration: t.duration, styles: storyStyles, captions }, signal)
    } else object(data, task, ['layers'])
    const selected = layers(reply, t.duration)
    return propose({ params: { layers: selected } }, animate(p, selected))
  }

  const { part = 0 } = data
  if (typeof part !== 'number' || !Number.isSafeInteger(part) || part < 0)
    invalid('part 须为从 0 开始的分析区间编号')
  if (task === 'beats') {
    const { musicId, radius = 0.3, smart = false } = data
    if (typeof smart !== 'boolean' || (smart && data.matches !== undefined))
      invalid('smart 应为布尔值且智能匹配不能指定 matches')
    if (typeof radius !== 'number' || !(radius > 0 && radius <= 0.5))
      invalid('radius 需要大于 0 且不超过 0.5 秒')
    const music = t.music.filter((m) => !m.detached)
    const cue = musicId === undefined && music.length === 1 ? music[0] : music.find((m) => m.id === musicId)
    if (!cue) invalid('请添加配乐，存在多段时请用 musicId 指定配乐指令 ID')
    const asset = resolveAsset(p, cue.assetId)
    const window = windowFor(cue.end - cue.start, part)
    const start = cue.start + window.start
    if (smart) authorize('切点与候选节拍时间')
    progress('正在本机检测配乐节拍')
    const points = await musicBeats(
      asset,
      musicPosition(cue, start, asset.duration),
      window.end - window.start,
      signal,
    )
    signal.throwIfAborted()
    const beats = points.map((at) => Math.round((at + start) * 1000) / 1000)
    const cuts = cutCandidates(t, beats, radius).filter((c) => c.at >= start && c.at < cue.start + window.end)
    const report = { musicId: cue.id, part, radius, beats, cuts }
    if (data.matches === undefined && (!smart || !cuts.length)) return { result: report }
    const matches = beatMoves(smart ? await ask('beats', { cuts }, signal) : data, cuts)
    if (!matches.length) return { result: report }
    return propose(
      { ...report, params: { musicId: cue.id, part, radius, matches } },
      quantize(p, cue.id, matches),
    )
  }

  const asset = resolveAsset(p, data.assetId)
  if (asset.kind !== 'video' || asset.still) invalid('请选择视频原片')
  const window = windowFor(asset.duration, part)
  const base = { assetId: asset.id, part }
  const inspect = () => {
    authorize('指定原片区间的缩略图和时间，可能包含已剪掉的画面')
    return describe(asset, part, signal, ask, progress)
  }
  if (task === 'index') {
    if (!previewOnly) invalid('index 只写入本机索引缓存，请去掉 --apply')
    return { result: await indexMedia(p, asset, part, data.kind, signal, progress, allowRemote, inspect) }
  }
  if (task === 'scenes') return { result: { ...base, shots: (await inspect()).shots } }
  if (task === 'search') {
    const query = text(data.query, 'query').trim()
    if (query.length > 2000) invalid('搜索词最多 2000 个字符')
    const { shots } = await inspect()
    const reply = await ask(
      'searchScenes',
      { query, shots: shots.map((s, i) => ({ ...s, id: i + 1 })) },
      signal,
    )
    return { result: { ...base, shots: indexes(reply, shots.length).map((i) => shots[i]) } }
  }

  const onTrack = p.sequence.filter((id) => id === asset.id).length
  const { mode = onTrack === 1 ? 'trim' : 'append' } = data
  if (mode !== 'trim' && mode !== 'append') invalid('mode 需要为 trim 或 append')
  if (mode === 'trim' && onTrack !== 1) invalid('精简时素材应在主轨中仅引用一次，否则请选择 append')
  let selected: Shot[]
  if (data.ranges !== undefined) {
    object(data, task, ['assetId', 'part', 'mode', 'ranges'])
    selected = ranges(data.ranges, window)
  } else {
    const { seconds = 30, pins = [] } = data
    const prompt = text(data.prompt, 'prompt').trim()
    if (prompt.length > 2000) invalid('粗剪要求最多 2000 个字符')
    if (typeof seconds !== 'number' || !(seconds > 0 && seconds <= scenePartSeconds))
      invalid('seconds 应大于 0 且不超过 300 秒')
    const required = ranges(pins, window, 200)
    if (totalSeconds(required) > seconds + 1e-6) invalid('指定保留片段已超出时长预算')
    const { shots } = await inspect()
    const reply = await ask(
      'highlights',
      {
        prompt,
        targetSeconds: seconds,
        shots: shots.map((s, i) => ({ ...s, id: i + 1 })),
        required: required.map(({ start, end }) => ({ start, end })),
      },
      signal,
    )
    selected = montage([...required, ...indexes(reply, shots.length).map((i) => shots[i])], asset.duration)
    if (totalSeconds(selected) > seconds + 1e-6)
      throw Error('模型选择超出时长预算，请增大目标或手动指定 ranges')
  }
  if (!selected.length) throw Error('没有可用的演示镜头')
  const params = { ...base, mode, ranges: selected.map(({ start, end }) => ({ start, end })) }
  const result = { params, seconds: totalSeconds(selected), shots: selected }
  if (
    mode === 'trim' &&
    selected.length === 1 &&
    selected[0].start === window.start &&
    selected[0].end === window.end
  )
    return { result: { ...result, message: '已选中整个区间，无需精简' } }
  return propose(result, buildMontage(p, asset, selected, mode, window))
}
