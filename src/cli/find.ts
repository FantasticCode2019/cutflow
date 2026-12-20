import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { IndexedWindow } from '../core/creative'
import { mediaRoles } from '../core/mediaRoles'
import { buildMediaIndex, searchMedia, type SearchIndex } from '../core/mediaSearch'
import { proposalSnapshot } from '../core/proposal'
import { insertSearchResults } from '../core/searchEdit'
import type { Asset, Project, Timeline } from '../core/types'
import { sceneIndex } from '../desktop/creativeMedia'
import { indexSpeech, readMediaIndex } from '../desktop/mediaIndex'
import { resolveAsset } from './edit'
import { CliError, invalid, object } from './io'

const selectionFields = ['source', 'picks', 'at']
export const findFields = ['query', 'kind', 'assetIds', 'offset', 'limit', ...selectionFields]
const maxHits = 200

// Share the desktop analysis cache, never its credentials or model settings.
function analysisDirectory() {
  const custom = process.env.CUTFLOW_ANALYSIS_DIR?.trim()
  if (custom) return resolve(custom)
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : join(homedir(), 'Library', 'Application Support')
  return join(base, 'Cutflow', 'transcripts-v1')
}

function videos(p: Project) {
  const roles = mediaRoles(p)
  return p.assets.filter((a) => a.kind === 'video' && !a.still && roles.get(a.id) !== 'sticker')
}

function coverage(p: Project, row: SearchIndex) {
  const i = p.assets.findIndex((a) => a.id === row.assetId)
  const { name, duration } = p.assets[i]
  return {
    assetId: row.assetId,
    ref: '@' + (i + 1),
    name,
    duration,
    shots: row.shots.length,
    speech: row.speech.length,
    shotRanges: row.shotRanges,
    speechRanges: row.speechRanges,
    ...(row.error && { error: row.error }),
  }
}

export async function indexMedia(
  p: Project,
  asset: Asset,
  part: number,
  kind: unknown,
  signal: AbortSignal,
  progress: (s: string) => void,
  allowRemote: boolean,
  describe: () => Promise<IndexedWindow>,
) {
  if (kind !== 'shot' && kind !== 'speech') invalid('kind 应为 shot 或 speech')
  if (!videos(p).includes(asset) || asset.offline) invalid('请选择已连接的视频原片')
  const dir = analysisDirectory()
  let indexed: SearchIndex
  if (kind === 'shot') {
    const window = await describe()
    await sceneIndex(dir, asset, part, signal, window)
    indexed = await readMediaIndex(dir, asset, signal)
  } else {
    indexed = await indexSpeech(dir, asset, part, signal, progress, async (detail) => {
      if (allowRemote !== true) throw new CliError('REMOTE_DENIED', detail + '同意后请添加 --allow-remote', 4)
      return true
    })
  }
  signal.throwIfAborted()
  if (indexed.error) throw Error(indexed.error)
  return { kind, part, cached: true, coverage: coverage(p, indexed) }
}

function digest(source: string, ref: string, start: number, end: number) {
  return createHash('sha256')
    .update(JSON.stringify([source, ref, start, end]))
    .digest('hex')
}

// Keep only immutable source coordinates in the approval. Deleting or
// reordering picks is fine; a cache eviction must not invalidate the edit.
function insertPicks(p: Project, t: Timeline, data: Record<string, unknown>, source: string) {
  object(data, 'find', selectionFields)
  if (data.source !== source) throw new CliError('CONFLICT', '工程或素材有变，请重新检索', 3)
  const { picks, at } = data
  if (!Array.isArray(picks) || !picks.length || picks.length > maxHits)
    invalid('请保留 1 至 ' + maxHits + ' 个已审阅的检索结果')
  if (at !== undefined && (typeof at !== 'number' || !(at >= 0 && at <= t.duration)))
    invalid('at 应为成片范围内的秒数')
  const available = new Set(videos(p))
  const hits = picks.map((pick) => {
    const { ref, start, end, id } = object(pick, 'picks', ['ref', 'start', 'end', 'id'])
    if (typeof ref !== 'string' || !/^@[1-9]\d*$/.test(ref)) invalid('请保留检索结果中的素材序号 ref')
    const asset = p.assets[Number(ref.slice(1)) - 1]
    if (
      !available.has(asset) ||
      asset.offline ||
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !(start >= 0 && end > start && end <= asset.duration + 1e-8)
    )
      invalid('检索结果中的素材或时间范围无效')
    if (id !== digest(source, ref, start, end))
      throw new CliError('CONFLICT', '检索结果已改变，请保留原片时间范围与对应编号', 3)
    return { assetId: asset.id, start, end }
  })
  const { project, time, splitText } = insertSearchResults(p, t, hits, at)
  return { project, result: { params: data, count: hits.length, time, splitText } }
}

export async function findMedia(
  p: Project,
  t: Timeline,
  data: Record<string, unknown>,
  signal: AbortSignal,
  previewOnly: boolean,
) {
  const source = await proposalSnapshot(p)
  signal.throwIfAborted()
  if (data.picks !== undefined || data.source !== undefined) return insertPicks(p, t, data, source)
  if (data.at !== undefined) invalid('仅审阅结果可指定插入时间 at')
  if (!previewOnly) invalid('请先检索，审阅 result.params.picks 后再 --apply')
  const { query = '', kind = 'all', assetIds, offset = 0, limit = 50 } = data
  if (typeof query !== 'string' || query.includes('\0') || query.length > 2000)
    invalid('query 应为不超过 2000 个字符的文本')
  if (kind !== 'all' && kind !== 'shot' && kind !== 'speech') invalid('kind 应为 all、shot 或 speech')
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
    invalid('offset 应为从 0 开始的结果偏移量')
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > maxHits)
    invalid('limit 应为 1 至 ' + maxHits + ' 的整数')
  const available = videos(p)
  let ids = new Set(available.map((a) => a.id))
  if (assetIds !== undefined) {
    if (!Array.isArray(assetIds) || !assetIds.length || assetIds.length > available.length)
      invalid('assetIds 应为非空视频素材数组')
    const selected = new Set<string>()
    for (const input of assetIds) {
      const { id } = resolveAsset(p, input)
      if (!ids.has(id) || selected.has(id)) invalid('assetIds 仅接受不重复的视频原片')
      selected.add(id)
    }
    ids = selected
  }
  const cached: SearchIndex[] = []
  const dir = analysisDirectory()
  for (const asset of available) {
    if (ids.has(asset.id)) cached.push(await readMediaIndex(dir, asset, signal))
  }
  signal.throwIfAborted()
  const index = buildMediaIndex(p, cached).filter((a) => ids.has(a.assetId))
  const all = searchMedia(index, query.trim(), kind)
  const rows = index.map((row) => coverage(p, row))
  const byId = new Map(rows.map((row) => [row.assetId, row]))
  const hits = all.slice(offset, offset + limit).map((hit) => {
    const { ref, name } = byId.get(hit.assetId)!
    return { ...hit, ref, name }
  })
  const picks = hits.map(({ ref, start, end }) => ({ ref, start, end, id: digest(source, ref, start, end) }))
  return {
    result: {
      query,
      kind,
      coverage: rows,
      total: all.length,
      offset,
      limit,
      hits,
      params: { source, picks },
    },
  }
}
