export interface Asset {
  id: string
  path: string
  fingerprint?: string
  name: string
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  kind: 'video' | 'audio'
  still?: boolean
  /** An extracted original can contain deleted speech. Exclude it from automatic soundtracks. */
  recording?: boolean
  url: string
  poster?: string
  peaks?: number[]
}
export type OpKind =
  | 'cut'
  | 'split'
  | 'speed'
  | 'volume'
  | 'caption'
  | 'music'
  | 'zoom'
  | 'motion'
  | 'fade'
  | 'overlay'
  | 'effect'
/** start/end are seconds on the unedited concatenation of sequence, including deleted material */
export interface Operation {
  id: string
  batchId?: string
  detached?: boolean
  /** Playback in-point for a timed music or B-roll layer. */
  mediaOffset?: number
  kind: OpKind
  effect?: string
  params?: Record<string, number | string | boolean>
  start: number
  end: number
  value?: number
  text?: string
  assetId?: string
  status: 'pending' | 'applied' | 'disabled'
  prompt?: string
  cueId?: string
  emphasis?: boolean
}
export type SourceRange = { in: number; out: number }
export interface Project {
  version: 1
  revision: number
  name: string
  assets: Asset[]
  sequence: string[]
  ranges?: SourceRange[]
  operations: Operation[]
  transcript?: Cue[]
  versions?: Variant[]
  ratio: '16:9' | '9:16' | '1:1' | 'original'
}
export interface Variant {
  id: string
  name: string
  sequence: string[]
  ranges?: SourceRange[]
  operations: Operation[]
  transcript?: Cue[]
  ratio: Project['ratio']
}
export interface Clip {
  motion?: number
  motionRange?: { start: number; end: number }
  assetId: string
  in: number
  out: number
  start: number
  end: number
  sourceStart: number
  sourceEnd: number
  speed: number
  volume: number
  zoom: number
  opIds: string[]
}
export interface Cue {
  emphasis?: boolean
  id: string
  start: number
  end: number
  text: string
}
export interface Music {
  detached?: boolean
  mediaOffset?: number
  id: string
  start: number
  end: number
  assetId: string
  volume: number
}
export interface Timeline {
  effects?: Operation[]
  transitions?: import('./transitions').Transition[]
  overlays?: { mediaOffset?: number; id: string; assetId: string; start: number; end: number }[]
  fades?: { id: string; start: number; end: number }[]
  clips: Clip[]
  captions: Cue[]
  music: Music[]
  duration: number
  sourceDuration: number
}
