// A target describes a delivery contract. Native project formats are used
// only when we can author them, otherwise use an interchange file or media.
export const handoffTargets = {
  jianying: { name: '剪映专业版', entry: 'draft/', hint: '实验性草稿，也可用镜头包继续剪辑' },
  capcut: { name: 'CapCut Desktop', entry: 'draft/', hint: '实验性草稿，附独立视频、字幕和音轨' },
  premiere: { name: 'Adobe Premiere Pro', entry: 'timeline.xml', hint: 'Final Cut Pro 7 XML · 可重连原片' },
  finalcut: { name: 'Final Cut Pro', entry: 'timeline.fcpxml', hint: 'FCPXML · 可重连原片' },
  resolve: {
    name: 'DaVinci Resolve',
    entry: 'timeline.otio',
    hint: 'OTIO 和 Final Cut Pro 7 XML 两种时间线',
  },
  otio: {
    name: 'Kdenlive / OpenTimelineIO',
    entry: 'timeline.otio',
    hint: 'OTIO · 适用于支持 OpenTimelineIO 的编辑器',
  },
  edl: { name: 'Avid Media Composer / EDL', entry: 'timeline.edl', hint: 'CMX 3600 · 主轨切点与原片重连' },
  clips: { name: '通用镜头包', entry: 'picture.mp4', hint: 'iMovie、Filmora 等 · 按顺序手动导入镜头与音轨' },
  prores: { name: 'Apple ProRes 422', entry: 'master.mov', hint: 'MOV 母版 · 10 位 4:2:2 与 24 位 PCM' },
  'prores-hq': {
    name: 'Apple ProRes 422 HQ',
    entry: 'master.mov',
    hint: '高码率 MOV 母版 · 10 位 4:2:2 与 24 位 PCM',
  },
  stems: { name: 'WAV 混音与分轨', entry: 'audio/mix.wav', hint: '48 kHz · 24 位立体声 · 从零点对齐' },
} as const

export type HandoffTarget = keyof typeof handoffTargets
export const handoffIds = Object.keys(handoffTargets) as HandoffTarget[]
export const isHandoffTarget = (v: unknown): v is HandoffTarget =>
  typeof v === 'string' && Object.hasOwn(handoffTargets, v)
export const isMaster = (v: HandoffTarget) => v === 'prores' || v === 'prores-hq'
export const hasShots = (v: HandoffTarget) => v === 'jianying' || v === 'capcut' || v === 'clips'
export const hasTimeline = (v: HandoffTarget) => !isMaster(v) && v !== 'stems' && v !== 'clips'

export interface HandoffPlan {
  target: HandoffTarget
  width: number
  height: number
  fps: number
  duration: number
  clips: number
  shots: number
  captions: number
  originals: string[]
  contents: string[]
  warnings: string[]
  blockers: string[]
  estimatedBytes: number
}
