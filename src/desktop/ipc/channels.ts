import type { Bridge } from '../../core/bridge'

type MethodsReturning<R> = {
  [K in keyof Bridge]: Bridge[K] extends (...args: never[]) => infer T ? (T extends R ? K : never) : never
}[keyof Bridge]
export type RequestName = MethodsReturning<Promise<unknown>>
export type MessageName = MethodsReturning<void>
type Subscription = MethodsReturning<() => void>

// The preload and main process share one allowlist. Keep the wire names
// stable even if the public methods are renamed in a future editor.
export const requests = {
  appVersion: 'app-version',
  checkUpdate: 'check-update',
  openReleases: 'open-releases',
  downloadInstaller: 'download-installer',
  checkInstaller: 'check-installer',
  settings: 'settings',
  intelligence: 'intelligence',
  connections: 'connections',
  modelSettings: 'model-settings',
  saveModels: 'save-models',
  chooseWhisper: 'choose-whisper',
  testService: 'test-service',
  inspectRuntime: 'inspect-runtime',
  cacheUsage: 'cache-usage',
  cleanCache: 'clean-cache',
  capabilities: 'capabilities',

  smoothPreview: 'smooth-preview',
  pick: 'pick',
  gifBytes: 'gif-bytes',
  scanOffline: 'scan-offline',
  connectOffline: 'connect-offline',
  brandLibrary: 'brand-library',
  loadBrand: 'load-brand',
  builtinSticker: 'builtin-sticker',
  runSkill: 'run-skill',
  extractAudio: 'extract-audio',
  drop: 'drop',
  speechSample: 'speech-sample',
  demo: 'demo',
  align: 'align',
  mediaIndex: 'media-index-read',
  indexSpeech: 'media-index-speech',
  storyboard: 'creative-storyboard',
  sceneIndex: 'creative-index',
  musicBeats: 'music-beats',
  analyzeScenes: 'analyze-scenes',

  open: 'open',
  recent: 'recent',
  backup: 'backup',
  forget: 'forget',
  save: 'save',

  transcript: 'transcript',
  identifySpeakers: 'identify-speakers',
  translateCaptions: 'translate-captions',
  translateSpeech: 'translate-speech',
  clearAnalysisCache: 'clear-analysis-cache',
  importSrt: 'import-srt',
  exportSrt: 'export-srt',
  silence: 'silence',
  previewSpeech: 'voice-preview',
  transcribe: 'transcribe',
  dictate: 'dictate',
  plan: 'plan',

  exportVideo: 'export',
  proof: 'proof',
  gradeFrame: 'grade-frame',
  warmProof: 'warm-proof',
  reviewHandoff: 'review-handoff',
  exportHandoff: 'export-handoff',
  packageProject: 'package',
  inspectRecipe: 'inspect-recipe',
  saveRecipe: 'recipe',
  batch: 'batch',
  enqueueExport: 'enqueue-export',
  chooseWorkflowFolder: 'workflow-directory',
  workflowSources: 'workflow-sources',
  openWorkflow: 'workflow-open',
  saveWorkflow: 'workflow-save',
  checkWorkflow: 'workflow-check',
  runWorkflow: 'workflow-run',
  revealWorkflowFolder: 'workflow-reveal',
  automationJobs: 'automation-jobs',
  automationAction: 'automation-action',
  qualitySources: 'quality-sources',
  qualityList: 'quality-list',
  qualityPick: 'quality-pick',
  qualityDetail: 'quality-detail',
  qualityMark: 'quality-mark',
  qualityAction: 'quality-action',
  exportQueue: 'export-queue',
  queueAction: 'queue-action',
} as const satisfies Record<RequestName, string>

export const messages = {
  discardImports: 'discard-imports',
  retain: 'retain',
  cancel: 'cancel',
} as const satisfies Record<MessageName, string>

export const events = {
  onStatus: 'status',
  onProgress: 'progress',
  onSegments: 'export-segments',
  onProofProgress: 'proof-progress',
  onIndexProgress: 'media-index-progress',
  onTranscript: 'transcript-progress',
  onWorkflowProgress: 'workflow-progress',
  onQueue: 'queue-changed',
  onStrip: 'strip',
  onPeaks: 'peaks',
} as const satisfies Record<Subscription, string>

// A renderer File never crosses IPC. Only the preload can resolve it to a local path.
export type WireArgs<K extends RequestName | MessageName> = K extends 'drop'
  ? [paths: string[], currentCount: number]
  : Parameters<Bridge[K]>
export type Reply<K extends RequestName> = Awaited<ReturnType<Bridge[K]>>
export type Payloads = {
  [K in Subscription as (typeof events)[K]]: Parameters<Parameters<Bridge[K]>[0]>[0]
}
export type Notify = <K extends keyof Payloads>(channel: K, data: Payloads[K]) => void

export function keys<T extends object>(record: T) {
  return Object.keys(record) as (keyof T & string)[]
}
