import { checkAssetCount, checkProject } from './document'
import { editFps } from './editClock'
import { isLayer, layerAnchors } from './layerEditing'
import { layerTracks, validateLayer } from './layers'
import { mediaRoles } from './mediaRoles'
import { stickerEntry } from './stickerCatalog'
import { isStickerAsset, stickerIntro, stickerIntros } from './stickers'
import { outputSpan } from './timeline'
import { checkTrackLocks, layerTrack } from './trackLocks'
import type { Asset, LayerKey, Operation, Project, Timeline, VideoLayer } from './types'

export interface StickerInstruction {
  kind: 'sticker'
  assetId?: string
  target?: string
  start?: number
  end?: number
  track?: number
  x?: number
  y?: number
  scale?: number
  rotation?: number
  opacity?: number
  intro?: (typeof stickerIntros)[number] | '无'
  keys?: LayerKey[]
}

const pose = ['x', 'y', 'scale', 'rotation', 'opacity'] as const
const instructionFields = ['kind', 'target', 'assetId', 'start', 'end', 'track', ...pose, 'intro', 'keys']
const keyFields = ['time', ...pose, 'easing']
function fields(value: unknown, allowed: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw Error('贴纸指令包含不支持的字段')
}

export function checkStickerLayer(layer: VideoLayer) {
  fields(layer, ['sticker', 'track', ...pose, 'keys'])
  if (layer.sticker !== true) throw Error('只能修改贴纸图层')
  validateLayer(layer, Number.MAX_SAFE_INTEGER)
  for (const k of layer.keys ?? []) fields(k, [...keyFields, 'auto'])
}

function readInstruction(value: unknown) {
  fields(value, instructionFields)
  const s = value as StickerInstruction
  if (
    s.kind !== 'sticker' ||
    (s.target !== undefined && (typeof s.target !== 'string' || !s.target)) ||
    (s.assetId !== undefined && (typeof s.assetId !== 'string' || !s.assetId)) ||
    (s.intro !== undefined && s.intro !== '无' && !stickerIntros.includes(s.intro)) ||
    (s.start === undefined) !== (s.end === undefined) ||
    (s.start !== undefined && (!Number.isFinite(s.start) || !Number.isFinite(s.end))) ||
    [...pose, 'track' as const].some((k) => s[k] !== undefined && !Number.isFinite(s[k]))
  )
    throw Error('请检查贴纸、目标、变换和起止时间')
  if (s.keys !== undefined) {
    if (!Array.isArray(s.keys) || s.intro !== undefined) throw Error('请单独选择贴纸入场动画或关键帧')
    for (const key of s.keys) fields(key, keyFields)
  }
  if (s.target && !Object.keys(s).some((k) => k !== 'kind' && k !== 'target'))
    throw Error('请指定要修改的贴纸属性')
  return s
}

// Preserve existing motion when translating a sticker. Intro keys with zero
// opacity should remain invisible at the start after an opacity adjustment.
function transform(layer: VideoLayer, s: StickerInstruction, offset: number, length: number, fps: number) {
  const next = { ...layer }
  for (const k of pose) if (s[k] !== undefined) next[k] = s[k]
  if (s.keys) {
    validateLayer({ ...next, keys: s.keys }, length)
    next.keys = s.keys.map((k) => ({ ...k, time: k.time + offset }))
  } else if (s.intro !== undefined) {
    delete next.keys
    if (s.intro !== '无') return stickerIntro(next, offset, length, fps, s.intro)
  } else if (layer.keys && pose.some((k) => s[k] !== undefined)) {
    next.keys = layer.keys.map((key) => {
      const result = { ...key }
      for (const k of pose) {
        const n = key[k]
        if (n === undefined || s[k] === undefined) continue
        result[k] =
          (k === 'opacity' || k === 'scale') && layer[k] !== 0
            ? (n * next[k]) / layer[k]
            : n + (next[k] - layer[k])
        if (k === 'x' || k === 'y') delete result.auto
      }
      return result
    })
  }
  return next
}

// Keep built-in references symbolic until the whole request is valid. Neither
// the text parser nor the model can import a path or assign operation IDs.
export function stickerPlan(
  project: Project,
  timeline: Timeline,
  entries: unknown[],
  prompt: string,
): Operation[] {
  if (!entries.length || entries.length > 64) throw Error('每次请规划 1 至 64 项贴纸操作')
  const inputs = entries.map(readInstruction)
  const targets = new Set(inputs.map((s) => s.target).filter((id) => id !== undefined))
  if (targets.size !== inputs.filter((s) => s.target).length) throw Error('请把同一贴纸的修改合为一项')
  const roles = mediaRoles(project)
  const locks = new Set(project.trackLocks)
  const busy = (timeline.overlays ?? []).filter((o) => o.layer && !targets.has(o.id))
  // Reserve explicit and retained tracks first, even when the model lists
  // an automatically placed sticker before the one it is modifying.
  const order = inputs.map((s, i) => ({ s, i, fixed: s.track !== undefined || !!s.target }))
  order.sort((a, b) => Number(b.fixed) - Number(a.fixed))
  const result: Operation[] = []
  for (const { s, i } of order) {
    const target = s.target ? project.operations.find((op) => op.id === s.target) : undefined
    const old = isLayer(target) && target.layer.sticker && target.status === 'applied' ? target : undefined
    if (s.target && !old) throw Error('请选择已应用的贴纸进行修改')
    if (old && locks.has(layerTrack(old.layer.track))) throw Error('目标贴纸所在的叠加轨已锁定')
    const assetId = s.assetId ?? old?.assetId
    if (!assetId) throw Error('请指定贴纸素材')
    const asset = project.assets.find((a) => a.id === assetId)
    if (assetId.startsWith('builtin:')) {
      if (asset) throw Error('贴纸编号与内置素材冲突')
      stickerEntry(assetId.slice(8))
    } else if (
      !asset ||
      asset.offline ||
      !isStickerAsset(asset) ||
      (roles.get(assetId) !== 'sticker' && assetId !== old?.assetId)
    )
      throw Error('请使用内置贴纸或已导入的在线贴纸')
    const span = old && outputSpan(timeline, old.start, old.end)
    const start = s.start ?? span?.start,
      end = s.end ?? span?.end
    if (start === undefined || end === undefined) throw Error('请明确贴纸的起止时间')
    const anchors =
      s.start === undefined && old
        ? { start: old.start, end: old.end }
        : layerAnchors(timeline, start, end - start)
    if (end - start < 1 / editFps(timeline.fps) - 1e-8) throw Error('贴纸区间不足一帧')
    const free = (n: number) =>
      !busy.some((o) => o.layer?.track === n && o.start < end - 1e-8 && o.end > start + 1e-8)
    const track = s.track ?? old?.layer.track ?? layerTracks.find((n) => !locks.has(layerTrack(n)) && free(n))
    if (track === undefined) throw Error('这段时间没有可用叠加轨，请调整时间或解锁')
    if (locks.has(layerTrack(track))) throw Error('叠加轨已锁定')
    if (!free(track)) throw Error('叠加轨在这段时间已有画面，请调整时间或更换轨道')
    const base = old?.layer ?? { sticker: true, x: 50, y: 50, scale: 28, rotation: 0, opacity: 100 }
    const offset = old?.mediaOffset ?? 0
    const layer = transform({ ...base, track }, s, offset, end - start, editFps(timeline.fps))
    checkStickerLayer(layer)
    const id = old?.id ?? crypto.randomUUID()
    busy.push({ id, assetId, start, end, layer })
    result[i] = {
      id,
      assetId,
      ...anchors,
      layer,
      kind: 'overlay',
      status: 'pending',
      prompt,
      ...(offset ? { mediaOffset: offset } : {}),
    }
  }
  return result
}

export type StickerLoader = (key: string, count: number) => Promise<Asset>
export function addStickerAssets(p: Project, added: Asset[]) {
  if (!added.length) return p
  const assets = p.assets.concat(added)
  checkAssetCount(assets.length)
  const roles = { ...p.mediaRoles }
  for (const a of added) roles[a.id] = 'sticker'
  return { ...p, assets, mediaRoles: roles }
}

// Resolve every distinct built-in just once. The caller owns any imported
// assets until the user confirms, including when validation or loading fails.
export async function resolveStickers(p: Project, drafts: Operation[], load: StickerLoader) {
  const roles = mediaRoles(p)
  const resolved = new Map<string, Asset>()
  const added: Asset[] = []
  for (const op of drafts) {
    if (!isLayer(op) || !op.layer.sticker) throw Error('请分开规划贴纸和其他剪辑')
    const ref = op.assetId
    if (!ref.startsWith('builtin:') || resolved.has(ref)) continue
    const key = stickerEntry(ref.slice(8)).key
    const item = await load(key, p.assets.length + added.length)
    if (!isStickerAsset(item) || item.offline) throw Error('内置贴纸不可用')
    const existing =
      item.fingerprint &&
      p.assets.find((a) => !a.offline && roles.get(a.id) === 'sticker' && a.fingerprint === item.fingerprint)
    if (!existing) added.push(item)
    resolved.set(ref, existing || item)
  }
  const steps = drafts.map((op) => ({
    ...op,
    status: 'applied' as const,
    assetId: resolved.get(op.assetId!)?.id ?? op.assetId,
  }))
  return { steps, added }
}

export async function stageStickerPlan(p: Project, drafts: Operation[], load: StickerLoader) {
  const { steps, added } = await resolveStickers(p, drafts, load)
  const changes = new Map(steps.map((o) => [o.id, o]))
  const operations = p.operations.map((o) => {
    const replacement = changes.get(o.id)
    if (!replacement) return o
    if (!o.layer?.sticker || o.status !== 'applied') throw Error('只能替换已应用的贴纸')
    changes.delete(o.id)
    return replacement
  })
  const queue = operations.findIndex((o) => o.status === 'pending')
  operations.splice(queue < 0 ? operations.length : queue, 0, ...changes.values())
  const next = { ...addStickerAssets(p, added), operations }
  const after = checkProject(next)
  checkTrackLocks(new Set(p.trackLocks), p, checkProject(p), next, after)
  return { steps, next }
}
