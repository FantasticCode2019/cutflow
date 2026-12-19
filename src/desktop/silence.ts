import { randomUUID } from 'node:crypto'
import type { Asset, Operation, Project } from '../core/types'
import { audioSpans, projectAudio } from './audioSpans'
import { binary, detectSilence } from './media'
import { AnalysisCache, executableSignature, fileSignature } from './transcriptCache'

export async function analyzeSilence(
  p: Project,
  signal: AbortSignal,
  dir?: string,
  progress?: (text: string) => void,
): Promise<Operation[]> {
  signal.throwIfAborted()
  const { assets, runs } = audioSpans(p)
  const gaps = new Map<Asset, { start: number; end: number }[]>()
  const engine = dir && (await executableSignature(binary('ffmpeg')))
  const cache = dir && engine ? new AnalysisCache(dir, 'silence') : undefined
  for (const asset of assets) {
    signal.throwIfAborted()
    const source = cache && (await fileSignature(asset.path))
    const identity = ['silence-v1', engine, source, asset.fingerprint]
    const existing = source && (await cache?.get(identity, 0, asset.duration))
    const index = gaps.size + 1 + ' / ' + assets.size
    progress?.((existing ? '复用本机静音分析 · ' : '正在分析静音 · ') + index)
    const intervals = existing ?? (await detectSilence(asset, signal))
    signal.throwIfAborted()
    if (source && JSON.stringify(await fileSignature(asset.path)) !== JSON.stringify(source))
      throw Error('分析期间素材发生变化，请重新关联原片')
    if (source && !existing) await cache?.set(identity, 0, asset.duration, intervals)
    gaps.set(asset, intervals)
  }
  signal.throwIfAborted()
  const batchId = randomUUID()
  return Array.from(projectAudio(runs, gaps), ({ start, end }) => ({
    id: randomUUID(),
    kind: 'cut',
    start,
    end,
    status: 'pending',
    batchId,
    prompt: '删除静音',
  }))
}
