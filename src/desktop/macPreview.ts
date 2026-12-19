import { availableParallelism, totalmem } from 'node:os'

// Decode, scale and encode can all run at once. Limit competition with
// playback on small Macs without changing the proxy format or final export.
export function previewBudget(cores: number, ramBytes: number) {
  const lowMemory = ramBytes <= 8 * 1024 ** 3
  const threads = Math.min(lowMemory ? 2 : 4, Math.max(1, Math.round(cores / 3)))
  return { threads, readAhead: (lowMemory ? 128 : 256) * 1024 }
}

export const macPreview =
  process.platform === 'darwin' && process.arch === 'arm64'
    ? previewBudget(availableParallelism(), totalmem())
    : undefined
