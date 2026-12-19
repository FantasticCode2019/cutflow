import type { Asset, Project } from './types'
import { visualDistance, visualPhrase, type Visual } from './visual'

export const scenePartSeconds = 300
export const sceneSize = { width: 64, height: 36 }
export const sceneRate = 4
export type SceneFrame = { time: number; visual: Visual; pixels: Uint8Array }
export type Scene = { start: number; end: number; frames: SceneFrame[] }
export type SceneAnalysis = { assetId: string; start: number; end: number; scenes: Scene[] }
export type SceneMatch = { scene: Scene; frame: SceneFrame; asset: Asset }

// Similar palettes can hide a hard cut in the regional averages. For
// borderline cases require both a distinct spatial change and a jump above
// local motion on both sides, to avoid dividing a continuous pan or fade.
function abrupt(frames: SceneFrame[], i: number, delta: number) {
  if (delta >= 38) return true
  const before = frames[i - 2],
    left = frames[i - 1],
    right = frames[i],
    after = frames[i + 1]
  if (delta < 22 || !before || !after) return false
  const motion = Math.max(
    visualDistance(before.visual, left.visual),
    visualDistance(right.visual, after.visual),
  )
  if (delta < 2.5 * motion) return false
  let total = 0
  for (let p = 0; p < right.pixels.length; p += 4) {
    for (let channel = 0; channel < 3; channel++)
      total += Math.abs(right.pixels[p + channel] - left.pixels[p + channel])
  }
  return total >= 30 * sceneSize.width * sceneSize.height * 3
}

// Consecutive changes in composition or palette suggest a hard cut. A
// single-frame flash between two similar frames shouldn't divide the shot.
export function sceneBoundaries(frames: SceneFrame[], end: number) {
  const scenes: Scene[] = []
  let previous: SceneFrame | undefined
  for (const [i, frame] of frames.entries()) {
    const next = frames[i + 1]
    const delta = previous ? visualDistance(previous.visual, frame.visual) : 0
    const cut = abrupt(frames, i, delta)
    if (previous && cut && next && visualDistance(previous.visual, next.visual) < 16) continue
    let scene = scenes.at(-1)
    if (!scene || cut) {
      if (scene) scene.end = frame.time
      scene = { start: frame.time, end, frames: [frame] }
      scenes.push(scene)
    } else {
      // Retain distinct in-shot views, including tag changes. Holding a
      // talking head still for several minutes costs just one thumbnail.
      const last = scene.frames.at(-1)!.visual
      if (last.tags.join() !== frame.visual.tags.join() || visualDistance(last, frame.visual) >= 8)
        scene.frames.push(frame)
    }
    previous = frame
  }
  return scenes
}

// Require the entire color query on the same frame. Report that frame's
// time, even if a different view was visible at the start of the scene.
export function findScenes(
  assets: Asset[],
  analyses: SceneAnalysis[],
  query: string,
  tag: string,
  reference?: SceneMatch,
) {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((word) => ({ word, tags: visualPhrase(word) }))
  const byId = new Map(assets.map((a) => [a.id, a]))
  const matches: (SceneMatch & { distance: number })[] = []
  for (const a of analyses) {
    const asset = byId.get(a.assetId)
    if (!asset) continue
    const name = asset.name.toLowerCase()
    for (const scene of a.scenes) {
      if (scene === reference?.scene) continue
      let best: SceneFrame | undefined
      let distance = Infinity
      for (const frame of scene.frames) {
        if (tag && !frame.visual.tags.includes(tag)) continue
        if (
          !terms.every(({ word, tags }) =>
            tags ? tags.every((t) => frame.visual.tags.includes(t)) : name.includes(word),
          )
        )
          continue
        const d = reference ? visualDistance(reference.frame.visual, frame.visual) : 0
        if (d < distance) {
          best = frame
          distance = d
        }
        if (d === 0) break
      }
      if (best) matches.push({ scene, frame: best, asset, distance })
    }
  }
  return matches.sort((a, b) => a.distance - b.distance)
}

export function appendScene(p: Project, asset: Asset, scene: Scene) {
  const { start, end } = scene
  if (
    !p.assets.some((a) => a.id === asset.id && a.kind === 'video' && !a.still && end <= a.duration) ||
    !Number.isFinite(start) ||
    start < 0 ||
    end - start <= 1e-8
  )
    throw Error('场景时间无效，请重新分析视频')
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  const ranges = p.ranges ?? p.sequence.map((id) => ({ in: 0, out: assets.get(id)!.duration }))
  return { sequence: [...p.sequence, asset.id], ranges: [...ranges, { in: start, out: end }] }
}
