import type { Asset, Operation, Project, Variant } from './types'
import { isFrameRate } from './encoding'
import { mediaRoles } from './mediaRoles'
import { validateTrackLocks } from './trackLocks'
import { validateLibrary } from './subtitleLibrary'
import { validateTranscript } from './transcript'
import { validateSession, validateAutoPlan } from './assistantSession'
import { compile, validateAll } from './timeline'

export const maxAssets = 1000
export function checkAssetCount(count: number) {
  if (count > maxAssets) throw Error(`每个工程最多可包含 ${maxAssets} 个素材，当前共 ${count} 个`)
}

export const blank = (): Project => ({
  version: 1,
  revision: 0,
  name: '未命名项目',
  ratio: '16:9',
  assets: [],
  sequence: [],
  operations: [],
})

// Explicitly clear optional fields when a full-source edit replaces a trim.
type Edit = Pick<
  Variant,
  'mixer' | 'fps' | 'sequence' | 'ranges' | 'operations' | 'ratio' | 'transcript' | 'subtitleLibrary'
>
export function editSnapshot({
  mixer,
  fps,
  sequence,
  ranges,
  operations,
  ratio,
  transcript,
  subtitleLibrary,
}: Edit): Edit {
  return { mixer, fps, sequence, ranges, operations, ratio, transcript, subtitleLibrary }
}

// Only the outer file carries the compatibility marker. In-memory edits
// (including undo rows) continue to use the original Project schema version.
export function editVersion(
  project: Pick<
    Project,
    'mixer' | 'fps' | 'trackLocks' | 'subtitleLibrary' | 'ranges' | 'operations' | 'versions'
  >,
) {
  const edits = [project, ...(project.versions ?? [])]
  if (edits.some((edit) => edit.operations.some((op) => op.kind === 'effect' && op.effect === 'grade')))
    return 11
  if (
    edits.some((edit) =>
      edit.operations.some((op) => op.tracking || op.layer?.keys?.some((k) => k.auto !== undefined)),
    )
  )
    return 10
  if (edits.some((edit) => edit.operations.some((op) => op.kind === 'reframe'))) return 9
  if (edits.some((edit) => edit.mixer || edit.operations.some((op) => op.audioShift !== undefined))) return 8
  if (edits.some((edit) => edit.operations.some((op) => op.captionStyle))) return 7
  // Earlier readers would silently truncate stickers to the original duration.
  if (edits.some((edit) => edit.operations.some((op) => op.layer?.sticker))) return 6
  if (
    project.trackLocks?.length ||
    edits.some((edit) => edit.fps !== undefined || edit.subtitleLibrary !== undefined)
  )
    return 5
  let version = 1
  for (const edit of edits) {
    if (edit.ranges !== undefined) version = Math.max(2, version)
    for (const op of edit.operations) {
      if (op.wordCut) return 5
      if (op.layer && version < 4) {
        // Older readers would silently export a fixed pose and linear motion.
        const animated = op.layer.keys?.some(
          (k) =>
            k.scale !== undefined ||
            k.rotation !== undefined ||
            k.opacity !== undefined ||
            k.easing !== undefined,
        )
        // Later instructions and saved variants may still require v5.
        version = animated ? 4 : 3
      }
      if (op.mediaOffset || op.detached) version = Math.max(2, version)
    }
  }
  return version
}

export function sample(assets: Asset[]): Project {
  const operation = (fields: Pick<Operation, 'kind' | 'start' | 'end'> & Partial<Operation>): Operation => ({
    id: crypto.randomUUID(),
    status: 'applied',
    ...fields,
  })
  return {
    ...blank(),
    assets,
    name: '日落之后 · 示例工程',
    sequence: assets.map((a) => a.id),
    operations: [
      operation({ kind: 'cut', start: 5.5, end: 7.5 }),
      operation({ kind: 'speed', start: 7.5, end: 15, value: 1.25 }),
      operation({ kind: 'caption', start: 0.6, end: 4.7, text: '海风吹过，天色渐晚' }),
      operation({ kind: 'caption', start: 8, end: 13.6, text: '雨后的城市，亮起第一盏灯' }),
      operation({ kind: 'volume', start: 0, end: 5.5, value: 0.7 }),
    ],
  }
}

export function serialize(project: Project) {
  checkAssetCount(project.assets.length)
  return JSON.stringify(
    {
      ...project,
      version: Math.max(
        editVersion(project),
        project.mediaRoles || project.assets.some((a) => a.gif)
          ? 6
          : project.assets.some((a) => a.still || a.recording)
            ? 2
            : 1,
      ),
      assets: project.assets.map(
        ({ id, path, fingerprint, duration, recording, kind, width, height, fps, hasAudio, still, gif }) => ({
          id,
          path,
          ...(fingerprint ? { fingerprint, duration, kind, width, height, fps, hasAudio, still, gif } : {}),
          recording: recording || undefined,
        }),
      ),
    },
    null,
    2,
  )
}
export function checkProject(p: Project) {
  if (
    !p ||
    p.version !== 1 ||
    typeof p.name !== 'string' ||
    !Number.isSafeInteger(p.revision) ||
    !Array.isArray(p.assets) ||
    !Array.isArray(p.operations) ||
    !Array.isArray(p.sequence) ||
    !['original', '16:9', '9:16', '1:1'].includes(p.ratio)
  )
    throw Error('不支持的 Cutflow 工程格式')
  checkAssetCount(p.assets.length)
  if (p.fps !== undefined && !isFrameRate(p.fps)) throw Error('无效的工程帧率')
  validateTrackLocks(p.trackLocks)
  validateSession(p.assistant)
  validateLibrary(p.subtitleLibrary)
  if (
    new Set(p.assets.map((a) => a?.id)).size !== p.assets.length ||
    new Set(p.operations.map((o) => o?.id)).size !== p.operations.length
  )
    throw Error('工程中存在重复编号')
  for (const op of p.operations) {
    if (!op || (op.prompt != null && typeof op.prompt !== 'string')) throw Error('剪辑指令格式错误')
    validateAutoPlan(op)
    if (op.batchId !== undefined && (typeof op.batchId !== 'string' || !op.batchId.trim()))
      throw Error('剪辑批次编号无效')
  }
  if (p.mediaRoles !== undefined) mediaRoles(p)
  validateAll(p.operations, p)
  const timeline = compile(p)
  if (p.transcript !== undefined) validateTranscript(p.transcript, timeline.sourceDuration)
  if (p.versions !== undefined) {
    if (
      !Array.isArray(p.versions) ||
      p.versions.length > 30 ||
      new Set(p.versions.map((v) => v?.id)).size !== p.versions.length
    )
      throw Error('工程的方案列表无效')
    for (const v of p.versions) {
      if (!v || typeof v.id !== 'string' || typeof v.name !== 'string' || !v.id.trim() || !v.name.trim())
        throw Error('无效的剪辑方案')
      checkProject({
        ...p,
        ...editSnapshot(v),
        assistant: undefined,
        versions: undefined,
      })
    }
  }
  return timeline
}

export function usedAssets(p: Project, includeVersions = true) {
  const ids = new Set<string>()
  for (const v of [p, ...(includeVersions ? (p.versions ?? []) : [])]) {
    for (const id of v.sequence) ids.add(id)
    for (const op of v.operations)
      if (op.assetId && (includeVersions || op.status === 'applied')) ids.add(op.assetId)
  }
  return ids
}
