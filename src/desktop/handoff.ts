import { mkdir, mkdtemp, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { definition } from '../core/effects'
import { checkProject } from '../core/document'
import { frameClock } from '../core/encoding'
import { frameSize, checkQuality, type Quality } from '../core/frameSize'
import {
  handoffTargets,
  isHandoffTarget,
  isMaster,
  hasShots,
  hasTimeline,
  type HandoffPlan,
  type HandoffTarget,
} from '../core/handoff'
import { serializeSrt } from '../core/transcript'
import type { Project, Timeline } from '../core/types'
import { render } from './media/render'
import { renderInputs } from './media/renderInputs'
import { planMediaCopies } from './portable'
import { checkSources } from './projectMedia'
import { spaceLabel } from './exportSpace'
import { edlReview, writeEdl } from './handoffEdl'
import { busNames } from '../core/mixer'
import { activeBuses, renderMaster, renderStems } from './handoffMedia'
import { timelineWarnings, handoffTimeline, shotBoundaries } from './handoffTimeline'
import { jianyingWarnings, writeJianying } from './jianying'
import { splitShots } from './handoffShots'

const formats = {
  finalcut: ['fcpxml'],
  premiere: ['xml'],
  resolve: ['otio', 'xml'],
  otio: ['otio'],
} as const
const audioNote = '混音与分轨从零点对齐。使用分轨前先静音混音。分轨未合入全局音效、闪避和响度处理。'
const clipsNote = '将 shots 中的无声镜头按文件名顺序放入同一条视频轨，或直接用 picture.mp4。'
function originals(p: Project, t: Timeline, target: HandoffTarget) {
  if (!hasTimeline(target)) return []
  const ids = new Set(t.clips.map((c) => c.assetId))
  return p.assets.filter((a) => ids.has(a.id))
}
function inputAssets(p: Project, t: Timeline, target: HandoffTarget) {
  const scope =
    target === 'stems'
      ? {
          ...t,
          overlays: undefined,
          effects: t.effects?.filter((o) => definition(o.effect).group === '音频'),
        }
      : t
  const ids = renderInputs(p.assets, scope, frameClock(t.fps ?? 30)).ids
  return p.assets.filter((a) => ids.has(a.id))
}

export async function reviewHandoff(
  p: Project,
  target: HandoffTarget,
  quality: Quality,
): Promise<HandoffPlan> {
  if (!isHandoffTarget(target)) throw Error('请选择交接软件或专业格式')
  checkQuality(quality)
  const t = checkProject(p)
  const fps = p.fps ?? 30
  const size = frameSize(p, quality)
  const clips = t.clips.length
  const master = isMaster(target)
  const audio = target === 'stems'
  const originalsToCopy = originals(p, t, target)
  const warnings: string[] = [],
    blockers: string[] = [],
    contents: string[] = []
  const points = hasShots(target) && clips ? shotBoundaries(t) : []
  const shots = Math.max(0, points.length - 1)
  const frames = frameClock(fps).frame(t.duration)
  if (!clips || !frames) blockers.push('请先在主轨保留至少一帧画面')
  const total = t.duration
  const pixelRate = size.width * size.height * fps
  const buses = activeBuses(p, t)
  let bits = master ? pixelRate * (target === 'prores' ? 2.4 : 3.6) + 2304000 : 2304000 * (1 + buses.length)
  if (!master && !audio) bits += Math.max(3000000, pixelRate * 0.24) * (shots ? 2 : 1)
  let estimatedBytes = Math.ceil(((bits * total) / 8) * 1.15)
  const missing = []
  const copyPaths = new Set(originalsToCopy.map((a) => a.path))
  for (const a of inputAssets(p, t, target)) {
    const info = a.offline ? undefined : await stat(a.path).catch(() => undefined)
    if (!info?.isFile() || !info.size) missing.push(a)
    else if (copyPaths.delete(a.path)) estimatedBytes += info.size
  }
  if (missing.length) blockers.push('请先重新关联素材 · ' + missing.map((a) => a.name).join('、'))
  if (master) {
    contents.push('master.mov · ' + (t.captions.length ? '含烧录字幕、' : '含') + '画面效果和完整混音')
    warnings.push('母版为合成视频，无法单独编辑剪辑或字幕。10 位输出不会恢复原片或合成时丢失的精度。')
  } else {
    if (!audio) {
      if (target === 'jianying' || target === 'capcut') {
        contents.push('draft/ · 实验性可编辑草稿')
        warnings.push(...jianyingWarnings(target, p, t))
      } else if (target === 'edl') {
        contents.push('timeline.edl · CMX 3600 主视频轨剪辑清单')
        const details = edlReview(p, t)
        warnings.push(...details.warnings)
        blockers.push(...details.blockers)
      } else if (target !== 'clips') {
        const list = formats[target]
        for (const format of list) {
          contents.push('timeline.' + format + ' · 可编辑时间线')
          warnings.push(...timelineWarnings(format, p, t))
        }
      }
      if (originalsToCopy.length) {
        contents.push('media/ · 主轨原片')
        if (target !== 'jianying' && target !== 'capcut' && target !== 'edl')
          warnings.push('时间线以主轨画面和合成混音为主。请保留整个交接目录，移动后可能需要重新关联素材。')
        warnings.unshift('将复制完整主轨原片，含剪掉或静音的内容。只想提供剪辑结果时请选择通用镜头包。')
      }
      contents.push('picture.mp4 · 已合成特效的无声画面，不烧录字幕')
      if (points.join(',').length > 26000) blockers.push('切点数量超过分镜命令长度限制，请拆分工程后重试')
      if (shots) contents.push('shots/ · ' + shots + ' 个按顺序编号的无声镜头')
      if (t.captions.length) contents.push('captions.srt · 可编辑字幕文本和时间码')
      if (t.captions.length && target !== 'jianying' && target !== 'capcut')
        warnings.push('SRT 不含字体、位置和动画。需要保留完整字幕样式时请另外导出母版。')
      if (shots) warnings.push('镜头文件保留合成后的画面。导入时请使用工程帧率。')
    }
    contents.push(
      'audio/ · mix.wav' +
        (buses.length ? ' 与' + buses.map((b) => busNames[b]).join('、') + '分轨' : ' · 仅混音'),
    )
    warnings.push(buses.length ? audioNote : '没有其他启用的音轨，仅输出完整混音。')
  }
  return {
    target,
    ...size,
    fps,
    duration: t.duration,
    clips,
    shots,
    captions: t.captions.length,
    estimatedBytes,
    originals: originalsToCopy.map((a) => a.name),
    contents,
    warnings: [...new Set(warnings)],
    blockers,
  }
}

function instructions(plan: HandoffPlan, files: string[]) {
  const { target, fps, width, height } = plan
  const targetInfo = handoffTargets[target]
  const lines = [
    'Cutflow · ' + targetInfo.name,
    '全片 · ' + (target === 'stems' ? '48 kHz WAV' : width + ' × ' + height + ' · ' + fps + ' fps'),
    '',
  ]
  if (hasTimeline(target)) {
    if (target === 'jianying' || target === 'capcut') {
      lines.push('草稿仅供支持此种明文草稿结构的桌面版本试用。请先备份已有草稿，保留本包原位置。')
      lines.push(
        '仅在目标软件支持时使用其草稿打开方式，不要覆盖已有工程或修改草稿索引。若无法识别，按下方方法导入镜头。',
      )
    } else {
      lines.push(
        '在 ' +
          targetInfo.name +
          ' 中导入 ' +
          targetInfo.entry +
          '。' +
          (target === 'resolve' ? '也可改用 timeline.xml，二选一。' : ''),
      )
      lines.push(
        '请保留整个文件夹。若移动了交接包或提示媒体离线，请重新链接 media 与 audio。核对切点、变速和声画同步。',
      )
    }
  }
  if (!isMaster(target)) {
    if (target !== 'stems') {
      lines.push(plan.shots ? clipsNote : '可用 picture.mp4 核对画面，或将其作为合成画面从零点放入新工程。')
      if (plan.captions)
        lines.push('需要外置字幕时将 captions.srt 从零点导入一次。若已有字幕轨，请避免重复添加。')
    }
    lines.push('将 audio/mix.wav 放到零点。若时间线已有混音，请勿重复叠加。')
    lines.push('分轨名称对应 sound 原声、recording 分离音频、music 配乐，以本包实际文件为准。')
  }
  lines.push('', '交接注意事项', ...plan.warnings.map((w) => '• ' + w), '', '文件清单', ...files)
  return lines.join('\n') + '\n'
}

// Create a new directory for every attempt. Some editors resolve absolute
// source URLs, so author all timeline links against this final location.
export async function exportHandoff(
  p: Project,
  target: HandoffTarget,
  quality: Quality,
  parent: string,
  bitmaps: Record<string, string>,
  progress: (fraction: number) => void,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const plan = await reviewHandoff(p, target, quality)
  if (plan.blockers.length) throw Error(plan.blockers.join('\n'))
  const t = checkProject(p)
  const scope = { ...p, assets: inputAssets(p, t, target) }
  await checkSources(scope, true, signal)
  const disk = await statfs(parent)
  const free = disk.bavail * disk.bsize
  if (disk.blocks && free < plan.estimatedBytes)
    throw Error(
      '交接包预计需要 ' +
        spaceLabel(plan.estimatedBytes) +
        '，目标磁盘可用 ' +
        spaceLabel(free) +
        '，请更换目录或降低画面尺寸',
    )
  const size = { width: plan.width, height: plan.height }
  const files: string[] = []
  signal.throwIfAborted()
  const root = await mkdtemp(join(resolve(parent), 'Cutflow-' + target + '-'))
  const save = async (file: string, body: string) => {
    await writeFile(join(root, file), body, { flag: 'wx', signal })
    files.push(file)
  }
  try {
    progress(0)
    if (isMaster(target)) {
      await renderMaster(
        p,
        t,
        join(root, 'master.mov'),
        size,
        bitmaps,
        (v) => progress(v * 0.98),
        signal,
        target === 'prores' ? '422' : 'hq',
      )
      files.push('master.mov')
    } else {
      const audio = target === 'stems'
      const draft = target === 'jianying' || target === 'capcut'
      const linked = originals(p, t, target)
      let mapped: Project | undefined
      const copied = linked.length ? 0.22 : 0
      if (linked.length) {
        const { copyTo, assets } = await planMediaCopies(linked, signal)
        await copyTo(root, (v) => progress(copied * v))
        mapped = { ...p, assets }
        files.push(...new Set(assets.map((a) => a.path)))
      }
      await mkdir(join(root, 'audio'))
      const mixed = audio ? 0.98 : copied + 0.22
      const stems = await renderStems(
        p,
        t,
        join(root, 'audio'),
        (v) => progress(copied + (mixed - copied) * v),
        signal,
      )
      files.push(...stems.map((name) => 'audio/' + name))
      if (!audio) {
        const boundaries = plan.shots ? shotBoundaries(t) : []
        const end = plan.shots ? 0.88 : 0.96
        await render(
          p,
          { ...t, captions: [] },
          join(root, 'picture.mp4'),
          size,
          bitmaps,
          (v) => progress(mixed + (end - mixed) * v),
          signal,
          { track: 'video', keyframes: plan.shots > 1 ? boundaries.slice(1, -1) : undefined },
        )
        files.push('picture.mp4')
        if (plan.shots)
          files.push(...(await splitShots(root, boundaries, signal, (v) => progress(end + v * 0.08))))
        if (plan.captions) await save('captions.srt', serializeSrt(t.captions))
        if (mapped) {
          if (draft) files.push(...(await writeJianying(target, mapped, t, size, root, signal)))
          else if (target === 'edl') await save('timeline.edl', writeEdl(mapped, t))
          else if (target !== 'clips') {
            for (const f of formats[target])
              await save('timeline.' + f, handoffTimeline(f, mapped, t, size, root))
          }
        }
      }
    }
    await checkSources(scope, true, signal)
    await save('README.txt', instructions(plan, files))
    const manifest = { version: 1, ...plan, entry: handoffTargets[target].entry, files: [...files] }
    await save('handoff.json', JSON.stringify(manifest, null, 2) + '\n')
    signal.throwIfAborted()
    progress(1)
    return { directory: root, entry: join(root, manifest.entry), files, plan }
  } catch (error) {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
    throw error
  }
}
