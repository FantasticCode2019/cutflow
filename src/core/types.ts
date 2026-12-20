export interface Asset {
  /** Session-only placeholder. Never a playable file or an authorized filesystem source. */
  offline?: true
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
  /** GIF duration is one cycle. Frame start times in seconds are rebuilt on import. */
  gif?: boolean
  gifFrameTimes?: number[]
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
  | 'reframe'
  | 'fade'
  | 'overlay'
  | 'effect'
export type LayerEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold'
export interface LayerKey {
  /** Model-suggested positions can be replaced until the user moves the key. */
  auto?: boolean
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
  /** Hold the image or repeat the GIF until the overlay's end. */
  sticker?: boolean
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
  tracking?: import('./tracking').Tracking
  reframe?: import('./reframe').Reframe
  id: string
  /** Only unfinished, automatically generated steps can be rebuilt after an edit. */
  autoPlan?: { id: string; kind: 'music' | 'fade' | 'motion' | 'overlay' | 'duck' | 'transition' }
  batchId?: string
  audioShift?: number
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
  wordCut?: { text: string; from: number; until: number }
  emphasis?: boolean
  captionStyle?: import('./captionStyle').CaptionStyle
}
export type SourceRange = { in: number; out: number }
export interface Project {
  mixer?: import('./mixer').Mixer
  /** Optional per-project usage overrides. Media decoding stays independent. */
  mediaRoles?: Record<string, import('./mediaRoles').MediaRole>
  fps?: number
  trackLocks?: import('./trackLocks').TrackId[]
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
  subtitleLibrary?: import('./subtitleLibrary').SubtitleLibrary
  versions?: Variant[]
  ratio: '16:9' | '9:16' | '1:1' | 'original'
}
export interface Variant {
  mixer?: import('./mixer').Mixer
  fps?: number
  id: string
  name: string
  sequence: string[]
  ranges?: SourceRange[]
  operations: Operation[]
  transcript?: Cue[]
  subtitleLibrary?: import('./subtitleLibrary').SubtitleLibrary
  ratio: Project['ratio']
}
export interface Clip {
  reframe?: import('./reframe').Reframe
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
/** Seconds relative to this cue. No inferred or evenly spaced timestamps. */
export type WordTiming = { text: string; start: number; end: number }
export interface Cue {
  words?: WordTiming[]
  translations?: Partial<Record<import('./captionTranslation').TranslationLanguage, string>>
  emphasis?: boolean
  captionStyle?: import('./captionStyle').CaptionStyle
  /** Transcript label only. Captions and dialogue keep their original text. */
  speaker?: string
  id: string
  start: number
  end: number
  text: string
}
export interface Music {
  floating?: true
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
  mixer?: import('./mixer').Mixer
  fps?: number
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
