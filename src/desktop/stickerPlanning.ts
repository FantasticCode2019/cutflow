import { layerTracks, maxLayerKeys } from '../core/layers'
import type { MediaRole } from '../core/mediaRoles'
import { packagedSticker, stickerCatalog } from '../core/stickerCatalog'
import { stickerPlan } from '../core/stickerPlan'
import { isStickerAsset, stickerIntros } from '../core/stickers'
import { layerTrack } from '../core/trackLocks'
import type { Project, Timeline } from '../core/types'

export const stickerInstructions = `sticker 放置或修改贴纸。贴纸要单独规划，不与其他 kind 混用。跳动的爱心选内置心跳 GIF，所有 GIF 在贴纸区间自动循环。
新增示例 {"kind":"sticker","assetId":"builtin:heart","start":2,"end":5,"x":82,"y":18}。必须给出 start、end 和 stickers 中的 assetId。未指定起止时从 playhead 起默认 3 秒，不能超过 duration。
stickers 中 sticker1 起是按项目顺序编号的在线贴纸，named 表示用户提到素材名，builtin 表示对应内置款式。修改已有贴纸时必须用 placedStickers 的 target，优先参考 active，用 assetId 换素材。只返回要改的属性，改时间要同时给 start 和 end。目标不明确时不要猜测。同一 target 只发一项。
可选 track 为 1 至 4 的整数，用户未指定时省略。避开 lockedTracks 中的轨道和同轨已占用的区间（placedStickers、occupiedLayers）。x、y 是中心相对成片左上角的百分比 0 至 100，右上角建议 82、18。scale 为 5 至 200，rotation 为 -180 至 180，opacity 为 0 至 100。
intro 可为 ${stickerIntros.join('、')}、无。自定义移动或变换用 keys 完整替换动画，最多 ${maxLayerKeys} 个点，不与 intro 同用。每个点必须给 time、x、y，time 是从该贴纸起点算起的相对秒数，严格递增且不能超过贴纸时长。可带 scale、rotation、opacity、easing（linear、ease-in、ease-out、ease-in-out、hold）。禁止传其他字段。`

const catalog = stickerCatalog.map(({ key, name, gif }) => ({
  assetId: 'builtin:' + key,
  name,
  gif: !!gif,
}))

// A model can see a catalog key or a request-local alias, never a path or
// a session ID. Keep this namespace separate from the full-screen video list.
export function stickerPlanning(
  project: Project,
  timeline: Timeline,
  roles: ReadonlyMap<string, MediaRole>,
  prompt: string,
  activeId?: string,
) {
  const assets = new Map(catalog.map(({ assetId }) => [assetId, assetId]))
  const aliases = new Map<string, string>()
  const targets = new Map<string, string>()
  const text = prompt.normalize().toLowerCase()
  const imported = project.assets
    .filter((a) => roles.get(a.id) === 'sticker' && !a.offline && isStickerAsset(a))
    .map((a, index) => {
      const assetId = 'sticker' + (index + 1)
      assets.set(assetId, a.id)
      aliases.set(a.id, assetId)
      const stock = packagedSticker(a)
      const stem = a.name
        .replace(/\.[^.]+$/, '')
        .normalize()
        .toLowerCase()
      return {
        assetId,
        gif: !!a.gif,
        builtin: stock && 'builtin:' + stock.key,
        named: (stem.length > 0 && text.includes(stem)) || undefined,
      }
    })
  const occupiedLayers = []
  const placedStickers = []
  for (const { id, assetId, start, end, layer, mediaOffset = 0 } of timeline.overlays ?? []) {
    if (!layer) continue
    const { track, x, y, scale, rotation, opacity } = layer
    const source = aliases.get(assetId)
    if (!layer.sticker || !source) {
      occupiedLayers.push({ start, end, track })
      continue
    }
    const target = 'placed' + (targets.size + 1)
    targets.set(target, id)
    // Split stickers may still carry keys from the hidden part of the layer.
    const keys = layer.keys
      ?.filter((k) => k.time >= mediaOffset && k.time <= mediaOffset + end - start)
      .map(({ time, x, y, scale, rotation, opacity, easing }) => ({
        time: time - mediaOffset,
        x,
        y,
        scale,
        rotation,
        opacity,
        easing,
      }))
    placedStickers.push({
      target,
      assetId: source,
      active: id === activeId || undefined,
      start,
      end,
      track,
      x,
      y,
      scale,
      rotation,
      opacity,
      keys,
    })
  }
  function resolve(refs: Map<string, string>, value: unknown) {
    const id = typeof value === 'string' && refs.get(value)
    if (!id) throw Error('模型引用了未知的贴纸或修改目标，请重新指定')
    return id
  }
  return {
    context: {
      stickers: [...catalog, ...imported],
      placedStickers,
      occupiedLayers,
      lockedTracks: layerTracks.filter((n) => project.trackLocks?.includes(layerTrack(n))),
    },
    decode(entries: unknown[]) {
      const mapped = entries.map((entry) => {
        if (!entry || typeof entry !== 'object' || !('kind' in entry) || entry.kind !== 'sticker')
          throw Error('请将贴纸与其他剪辑指令分开规划')
        return {
          ...entry,
          ...('assetId' in entry && { assetId: resolve(assets, entry.assetId) }),
          ...('target' in entry && { target: resolve(targets, entry.target) }),
        }
      })
      return stickerPlan(project, timeline, mapped, prompt)
    },
  }
}
