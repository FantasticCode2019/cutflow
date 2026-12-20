import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { frameClock } from '../core/encoding'
import { defaultCaptionStyle } from '../core/captionStyle'
import type { Asset, Cue, Project, Timeline } from '../core/types'
import { visibleShots } from './handoffTimeline'

type Variant = 'jianying' | 'capcut'
type Size = { width: number; height: number }
type Range = { start: number; duration: number }

// Version tags describe two legacy plaintext interchange layouts. Do not
// inspect local installations, copy user metadata or register drafts.
const layouts = {
  jianying: { app_id: 3704, app_source: 'lv', app_version: '5.9.0', schema: '110.0.0' },
  capcut: { app_id: 359289, app_source: 'cc', app_version: '6.7.0', schema: '140.0.0' },
}

export function jianyingWarnings(variant: Variant, p: Project, t: Timeline) {
  const name = variant === 'jianying' ? '剪映专业版' : 'CapCut'
  const warnings = [
    name +
      ' 草稿为实验性兼容格式，部分版本可能不识别。若无法打开，请导入镜头或 picture.mp4，再添加混音与字幕。',
    '主轨原声已静音，完整混音单独放在音轨上。移动交接包后可能需要重新授权并关联 media 与 audio 文件。',
  ]
  if (t.transitions?.length) warnings.push('交叠转场在重叠区中点改为硬切。')
  if (
    t.effects?.length ||
    t.fades?.length ||
    t.overlays?.length ||
    t.clips.some((c) => c.reframe || c.motion)
  )
    warnings.push('调色、特效、运镜、重构图、贴纸和叠加层未转换为草稿参数，可改用合成画面。')
  if (t.captions.length)
    warnings.push('字幕可编辑，字体、位置与强调动画需复核。草稿已有字幕时不要重复导入 SRT。')
  if (t.clips.some((c) => c.speed !== 1)) warnings.push('请在目标软件中复核变速、切点与音画同步。')
  const fps = t.fps ?? p.fps ?? 30
  if (!Number.isInteger(fps))
    warnings.push('部分草稿工具会将帧率取整，请检查工程帧率仍为 ' + fps + ' fps，再核对声画同步。')
  const ids = new Set(t.clips.map((c) => c.assetId))
  if (p.assets.some((a) => ids.has(a.id) && (a.gif || a.still)))
    warnings.push('请核对静图时长与 GIF 循环效果。')
  return warnings
}

const id = () => randomUUID().toUpperCase()
const us = (seconds: number) => Math.round(seconds * 1_000_000)
const transform = (zoom = 1, x = 0, y = 0) => ({
  alpha: 1,
  rotation: 0,
  flip: { horizontal: false, vertical: false },
  scale: { x: zoom, y: zoom },
  transform: { x, y },
})

function segment(
  material: string,
  target: Range,
  source: Range | null,
  speed: number,
  volume: number,
  clip: ReturnType<typeof transform> | null,
  extra: string[],
  order = 0,
) {
  return {
    id: id(),
    material_id: material,
    source_timerange: source,
    target_timerange: target,
    clip,
    speed,
    volume,
    last_nonzero_volume: 1,
    render_index: order,
    extra_material_refs: extra,
    visible: true,
    reverse: false,
    common_keyframes: [],
    keyframe_refs: [],
    group_id: '',
  }
}
function track(type: 'video' | 'audio' | 'text', name: string) {
  return {
    id: id(),
    name,
    type,
    attribute: 0,
    flag: 0,
    is_default_name: false,
    segments: [] as ReturnType<typeof segment>[],
  }
}

function textMaterial(cue: Cue) {
  const style = cue.captionStyle ?? defaultCaptionStyle(cue.emphasis)
  const color = [1, 3, 5].map((i) => parseInt(style.color.slice(i, i + 2), 16) / 255)
  const fill = { alpha: 1, content: { render_type: 'solid', solid: { alpha: 1, color } } }
  const span = {
    range: [0, Array.from(cue.text).length],
    size: style.size / 8,
    fill,
    bold: false,
    italic: false,
    underline: false,
    strokes: [],
  }
  return {
    id: id(),
    type: 'text',
    content: JSON.stringify({ text: cue.text, styles: [span] }),
    global_alpha: 1,
    alignment: 1,
    typesetting: 0,
    letter_spacing: 0,
    line_spacing: 0,
    line_feed: 1,
    line_max_width: 0.9,
    force_apply_line_max_width: false,
  }
}

const crop = {
  upper_left_x: 0,
  upper_left_y: 0,
  upper_right_x: 1,
  upper_right_y: 0,
  lower_left_x: 0,
  lower_left_y: 1,
  lower_right_x: 1,
  lower_right_y: 1,
}
function videoMaterial(asset: Asset, root: string) {
  if (asset.offline || asset.kind !== 'video' || !/^media\/\d+\.[a-z0-9]{1,8}$/i.test(asset.path))
    throw Error('剪辑草稿仅允许关联交接包内的主轨素材')
  return {
    id: id(),
    local_material_id: id(),
    path: resolve(root, asset.path),
    material_name: basename(asset.path),
    type: asset.still && !asset.gif ? 'photo' : 'video',
    category_name: 'local',
    category_id: 'local',
    duration: us(asset.duration),
    width: asset.width,
    height: asset.height,
    has_audio: asset.hasAudio,
    crop,
    crop_ratio: 'free',
    crop_scale: 1,
    material_id: '',
    media_path: '',
  }
}

function build(variant: Variant, p: Project, t: Timeline, size: Size, root: string, signal: AbortSignal) {
  const clock = frameClock(t.fps ?? p.fps ?? 30)
  // Round absolute frame boundaries to microseconds. Rounding the duration
  // of each clip separately would accumulate drift on long NTSC sequences.
  const at = (frame: number) => us(frame / clock.fps)
  const duration = at(clock.frame(t.duration))
  const { schema, ...layout } = layouts[variant]
  const platform = { ...layout, os: process.platform === 'win32' ? 'windows' : 'mac' }
  const main = track('video', '主轨')
  const sound = track('audio', '混音')
  const titles: ReturnType<typeof track>[] = []
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  const videos = new Map<string, ReturnType<typeof videoMaterial>>()
  const speeds: { id: string; type: string; mode: number; speed: number; curve_speed: null }[] = []
  const texts: ReturnType<typeof textMaterial>[] = []
  function playback(speed: number) {
    const value = { id: id(), type: 'speed', mode: 0, speed, curve_speed: null }
    speeds.push(value)
    return [value.id]
  }
  for (const { c, from, to, start, end } of visibleShots(t, clock)) {
    signal.throwIfAborted()
    const asset = assets.get(c.assetId)
    if (!asset) throw Error('剪辑草稿缺少主轨原片')
    const movie = videos.get(c.assetId) ?? videoMaterial(asset, root)
    videos.set(c.assetId, movie)
    const first = Math.max(0, us(c.in + (from - c.start) * c.speed))
    const after = Math.min(movie.duration, us(c.out - (c.end - to) * c.speed))
    if (after <= first) throw Error('剪辑草稿片段超出原片范围')
    const slice = { start: first, duration: after - first }
    const span = { start: at(start), duration: at(end) - at(start) }
    main.segments.push(segment(movie.id, span, slice, c.speed, 0, transform(c.zoom), playback(c.speed)))
  }
  if (!main.segments.length || duration <= 0) throw Error('剪辑草稿没有可用的视频帧')
  const mix = {
    id: id(),
    local_material_id: id(),
    name: 'mix.wav',
    path: resolve(root, 'audio/mix.wav'),
    duration: us(Math.round(t.duration * 48000) / 48000),
    type: 'extract_music',
    category_name: 'local',
    source_platform: 0,
    wave_points: [],
  }
  const full = { start: 0, duration: Math.min(duration, mix.duration) }
  sound.segments.push(segment(mix.id, full, full, 1, 1, null, playback(1)))
  // Captions may overlap. Keep each cue editable on a non-overlapping track.
  const ends: number[] = []
  for (const cue of [...t.captions].sort((a, b) => a.start - b.start)) {
    signal.throwIfAborted()
    const first = Math.max(0, us(cue.start)),
      after = Math.min(duration, us(cue.end))
    if (after <= first) continue
    const style = cue.captionStyle ?? defaultCaptionStyle(cue.emphasis)
    const title = textMaterial(cue)
    texts.push(title)
    let lane = ends.findIndex((end) => end <= first)
    if (lane < 0) lane = titles.push(track('text', '字幕 ' + (titles.length + 1))) - 1
    const clip = transform(1, style.x / 50 - 1, 1 - style.y / 50)
    titles[lane].segments.push(
      segment(title.id, { start: first, duration: after - first }, null, 1, 1, clip, [], 15000 + lane),
    )
    ends[lane] = after
  }
  const now = Date.now() * 1000
  const name = p.name.trim() || 'Cutflow'
  const emptyGroups =
    'audio_fades audio_effects audio_balances beats canvases chromas color_curves drafts effects flowers green_screens hsl images masks common_mask loudnesses material_animations material_colors placeholders plugin_effects primary_color_wheels realtime_denoises shapes smart_crops smart_relights sound_channel_mappings stickers tail_leaders text_templates time_marks transitions video_effects video_trackings vocal_beautifys vocal_separations'.split(
      ' ',
    )
  const timeline = {
    id: id(),
    name,
    fps: clock.fps,
    duration,
    create_time: now,
    update_time: now,
    version: 360000,
    new_version: schema,
    platform,
    last_modified_platform: platform,
    source: 'default',
    color_space: 0,
    canvas_config: { ...size, ratio: p.ratio },
    config: { maintrack_adsorb: true, video_mute: false, material_save_mode: 0 },
    keyframe_graph_list: [],
    keyframes: { videos: [], audios: [], texts: [], stickers: [], effects: [], filters: [], adjusts: [] },
    materials: {
      ...Object.fromEntries(emptyGroups.map((k) => [k, []])),
      videos: [...videos.values()],
      audios: [mix],
      texts,
      speeds,
    },
    tracks: [main, sound, ...titles],
    relationships: [],
    render_index_track_mode_on: false,
    free_render_index_mode_on: false,
  }
  // The sidecar is the editor's local media bin. It must register matching
  // local IDs and package paths even though the timeline lists them too.
  const fileList = [...videos.values(), mix].map((file) => ({
    id: file.local_material_id,
    type: 0,
    item_source: 1,
    file_Path: file.path,
    extra_info: basename(file.path),
    duration: file.duration,
    metetype: file === mix ? 'music' : file.type,
    width: 'width' in file ? file.width : 0,
    height: 'height' in file ? file.height : 0,
    create_time: Math.floor(now / 1e6),
    import_time: Math.floor(now / 1e6),
    import_time_ms: now,
    roughcut_time_range: { start: -1, duration: -1 },
    sub_time_range: { start: -1, duration: -1 },
  }))
  const meta = {
    draft_id: timeline.id,
    draft_name: name,
    draft_fold_path: resolve(root, 'draft'),
    draft_root_path: resolve(root),
    draft_cover: '',
    draft_new_version: schema,
    tm_duration: duration,
    tm_draft_create: now,
    tm_draft_modified: now,
    draft_materials: [{ type: 0, value: fileList }],
    draft_is_invisible: false,
  }
  return { timeline, meta }
}

export async function writeJianying(
  variant: Variant,
  p: Project,
  t: Timeline,
  size: Size,
  root: string,
  signal: AbortSignal,
): Promise<string[]> {
  signal.throwIfAborted()
  const { timeline, meta } = build(variant, p, t, size, root, signal)
  // The caller owns the outer package and removes it on cancellation.
  // Never publish inside the application's draft library or mutate an index.
  const dir = join(root, 'draft')
  await mkdir(dir)
  const files: string[] = []
  async function save(path: string, json: string) {
    signal.throwIfAborted()
    await writeFile(join(dir, path), json, { flag: 'wx', signal })
    files.push('draft/' + path)
  }
  const encoded = JSON.stringify(timeline)
  const aliases = ['draft_info.json', 'draft_content.json']
  for (const filename of aliases) await save(filename, encoded)
  await save('draft_meta_info.json', JSON.stringify(meta))
  const mirror = 'Timelines/' + timeline.id + '/'
  await mkdir(join(dir, mirror), { recursive: true })
  for (const filename of aliases) await save(mirror + filename, encoded)
  await save(
    'Timelines/project.json',
    JSON.stringify({
      main_timeline_id: timeline.id,
      timelines: [{ id: timeline.id, name: timeline.name }],
    }),
  )
  return files
}
