import type { SegmentProgress } from './segments'
import type { Quality } from './frameSize'
import type { Encoding } from './encoding'
import type { Project } from './types'

export type QueueRequest = {
  project: Project
  mode: 'movie' | 'flat' | 'batch'
  quality: Quality
  encoding?: Encoding
  platform: string
  inspect?: boolean
  segmentSeconds?: number
  selection?: [number, number]
  batchInputs?: string[]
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
  inspect?: boolean
  segmentSeconds?: number
  selection?: [number, number]
  segments?: SegmentProgress
  completed?: number
  total?: number
  directory?: string
  unreadable?: boolean
  status: 'paused' | 'waiting' | 'running' | 'done' | 'failed' | 'cancelled'
  progress: number
  error?: string
}

export type QueueAction = 'resume' | 'cancel' | 'retry' | 'remove' | 'clear'
