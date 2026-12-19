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
  imageUrl?: string
  /** An extracted original can contain deleted speech. Exclude it from automatic soundtracks. */
  recording?: boolean
  url: string
  poster?: string
  /** Derived from the preview poster on each import, never saved to the project. */
  visual?: import('./visual').Visual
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
export type LayerEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold'
export interface LayerKey {
  /** Seconds from the beginning of the original overlay file, before its in-point is subtracted. */
  time: number
  x: number
  y: number
  /** Omitted properties inherit the layer's static values (including v3 position keys). */
  scale?: number
  rotation?: number
  opacity?: number
  /** Curve from this key to the next, linear when absent. */
  easing?: LayerEasing
}
export interface VideoLayer {
  track: number
  /** Position of the center as a percentage of the output frame. */
  x: number
  y: number
  scale: number
  rotation: number
  opacity: number
  keys?: LayerKey[]
}
export interface Overlay {
  id: string
  assetId: string
  start: number
  end: number
  mediaOffset?: number
  layer?: VideoLayer
}
/** start/end are seconds on the unedited concatenation of sequence, including deleted material */
export interface Operation {
  id: string
  /** Only unfinished, automatically generated steps can be rebuilt after an edit. */
  autoPlan?: { id: string; kind: 'music' | 'fade' | 'motion' | 'overlay' | 'duck' | 'transition' }
  batchId?: string
  detached?: boolean
  /** Playback in-point for a timed music or B-roll layer. */
  mediaOffset?: number
  layer?: VideoLayer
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
  /** Editor session metadata, omitted from snapshots of edits and final media. */
  assistant?: import('./assistantSession').AssistantSession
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
  /** Frame-aligned source position for a cropped preview with an off-grid edit. */
  videoIn?: number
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
  /** Transcript label only. Captions and dialogue keep their original text. */
  speaker?: string
  id: string
  start: number
  end: number
  text: string
}
export interface Music {
  detached?: boolean
  mediaOffset?: number
  /** Detached recordings follow their source shot through speed edits and overlapping joins. */
  sourceStart?: number
  speed?: number
  id: string
  start: number
  end: number
  assetId: string
  volume: number
}
export interface Timeline {
  /** Preview-only slices keep bitmap IDs from the full project clock. */
  graphicWindows?: Cue[]
  effects?: Operation[]
  transitions?: import('./transitions').Transition[]
  overlays?: Overlay[]
  fades?: { id: string; start: number; end: number }[]
  clips: Clip[]
  captions: Cue[]
  music: Music[]
  duration: number
  sourceDuration: number
}
