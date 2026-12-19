import type { Quality } from './frameSize'
import type { Encoding } from './encoding'
import type { Project } from './types'

export type QueueRequest = {
  project: Project
  mode: 'movie' | 'flat' | 'batch'
  quality: Quality
  encoding?: Encoding
  platform: string
  frames: Record<string, string>
}

export type QueueItem = {
  id: string
  name: string
  path: string
  mode: QueueRequest['mode']
  quality: Quality
  encoding: Encoding
  platform: string
  status: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled'
  progress: number
  error?: string
}

export type QueueAction = 'cancel' | 'retry' | 'remove' | 'clear'
