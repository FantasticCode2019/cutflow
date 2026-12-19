import { randomUUID } from 'node:crypto'
import type { Asset, Operation, Project } from '../core/types'
import { audioSpans, projectAudio } from './audioSpans'
import { detectSilence } from './media'

export async function analyzeSilence(p: Project, signal: AbortSignal): Promise<Operation[]> {
  signal.throwIfAborted()
  const { assets, runs } = audioSpans(p)
  const gaps = new Map<Asset, { start: number; end: number }[]>()
  for (const asset of assets) {
    signal.throwIfAborted()
    gaps.set(asset, await detectSilence(asset, signal))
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
