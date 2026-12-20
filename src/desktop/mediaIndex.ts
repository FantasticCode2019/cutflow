import { blank } from '../core/document'
import type { SearchIndex } from '../core/mediaSearch'
import { scenePartSeconds } from '../core/scenes'
import type { Asset } from '../core/types'
import { mediaIdentity, mediaPart } from './creativeMedia'
import { AnalysisCache } from './transcriptCache'
import { transcribeTimeline } from './transcription'

function empty(asset: Asset): SearchIndex {
  return { assetId: asset.id, shots: [], speech: [], shotRanges: [], speechRanges: [] }
}

// Both caches share the scene index's original-file clock and identity.
// Search never decodes, transcribes, uploads or populates missing windows.
async function collect(
  dir: string,
  asset: Asset,
  signal: AbortSignal,
  identity: Awaited<ReturnType<typeof mediaIdentity>>,
) {
  const scenes = new AnalysisCache(dir, 'scenes')
  const speech = new AnalysisCache(dir, 'speech')
  const result = empty(asset)
  for (let part = 0; part * scenePartSeconds < asset.duration - 1e-8; part++) {
    signal.throwIfAborted()
    if (!scenes.current) return empty(asset)
    const span = mediaPart(asset, part)
    const { start, end } = span
    const shots = await scenes.get(identity.token, start, end, 'read-only')
    if (shots?.length) {
      result.shots.push(...shots)
      result.shotRanges.push(span)
    }
    if (asset.hasAudio) {
      signal.throwIfAborted()
      const lines = await speech.get(identity.token, start, end, 'read-only')
      if (lines?.length) {
        result.speech.push(...lines)
        result.speechRanges.push(span)
      }
    }
  }
  await identity.verify()
  signal.throwIfAborted()
  return scenes.current ? result : empty(asset)
}

export async function readMediaIndex(dir: string, asset: Asset, signal: AbortSignal): Promise<SearchIndex> {
  signal.throwIfAborted()
  if (asset.offline) return { ...empty(asset), error: '素材离线，请重新连接原片' }
  try {
    mediaPart(asset, 0)
    return await collect(dir, asset, signal, await mediaIdentity(asset))
  } catch (error) {
    signal.throwIfAborted()
    return {
      ...empty(asset),
      error:
        error instanceof Error && !('code' in error) ? error.message : '读取索引失败，请检查原片与缓存目录',
    }
  }
}

export async function indexSpeech(
  dir: string,
  asset: Asset,
  part: number,
  signal: AbortSignal,
  progress: (message: string) => void,
  authorize: (detail: string) => Promise<boolean>,
): Promise<SearchIndex> {
  signal.throwIfAborted()
  if (asset.offline) throw Error('素材离线，请重新连接原片')
  const { start, end } = mediaPart(asset, part)
  if (!asset.hasAudio) throw Error('该原片没有音轨，无法建立台词索引')
  const cache = new AnalysisCache(dir, 'speech')
  const identity = await mediaIdentity(asset)
  const verify = async () => {
    await identity.verify()
    signal.throwIfAborted()
    if (!cache.current) throw Error('分析缓存已清理，请重新建立台词索引')
  }
  const hit = await cache.get(identity.token, start, end, 'read-only')
  await verify()
  if (hit?.length) {
    progress('复用本机台词索引')
    return collect(dir, asset, signal, identity)
  }

  // A temporary single-source timeline preserves file time even for later
  // windows. An explicit selection limits both extraction and ASR consent.
  // Keep only the requested speech index on disk, independent of Whisper.
  await cache.requireWritable()
  signal.throwIfAborted()
  const project = { ...blank(), assets: [asset], sequence: [asset.id] }
  const cues = await transcribeTimeline(
    project,
    'auto',
    signal,
    progress,
    undefined,
    { scope: 'selection', start, end },
    async (detail) => {
      const approved = await authorize(
        '原片台词索引可能包含成片未使用或已静音的原声。' +
          detail.replace('仅成片选区', '仅原片区间').replace('只提取未静音的主轨原声。', '') +
          '识别文字与时间码将在本机缓存最多 7 天，可在设置中清理。',
      )
      if (approved) await verify()
      return approved
    },
  )
  await verify()
  const lines = cues.map(({ start, end, text, speaker }) => ({
    start,
    end,
    text,
    ...(speaker && { speaker }),
  }))
  await cache.set(identity.token, start, end, lines)
  await verify()
  const index = await collect(dir, asset, signal, identity)
  const stored = index.speech.filter((line) => line.start >= start && line.start < end)
  if (JSON.stringify(lines) !== JSON.stringify(stored)) throw Error('台词索引未能保存，请检查缓存目录')
  return index
}
