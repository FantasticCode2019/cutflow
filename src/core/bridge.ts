import type {
  ServiceName,
  ServiceDraft,
  ModelDraft,
  ModelSettings,
  LocalCheck,
  CacheType,
  CacheUsage,
} from './preferences'
import type { Entry, SavedStep } from './history'
import type { Encoding } from './encoding'
import type { QueueAction, QueueItem, QueueRequest } from './exportQueue'
import type { ProofInfo, ProofStats } from './proof'
import type { Asset, Clip, Operation, Project, Cue } from './types'
import type { HandoffPlan, HandoffTarget } from './handoff'
import type { Quality } from './frameSize'
import type { QualityRow, QualityReport, QualityAction, QualityDetail } from './quality'

// Keep existing script and extension imports working.
export { checkQuality, frameSize, type Quality } from './frameSize'
export type Capability = { asr: 'local' | 'remote' | null; llm: string | null }
export type RecentFile = { key: string; name: string; draft: boolean; modified?: number }
// A window's last known disk state. Never serialize it into a draft or project.
export type ProjectOrigin = { file: string; version: string; revision: number }
export type OpenedProject = { project: Project; history: Entry[]; relinked: boolean; origin?: ProjectOrigin }
export const jobChannels = [
  'assistant',
  'export',
  'recipe-check',
  'quality-sources',
  'import',
  'brand',
  'reconnect',
  'sync',
  'proof',
  'warmProof',
  'grade-source',
  'grade-preview',
  'grade-reference',
  'voice-preview',
  'dictation',
  'media-index',
  'workflow-check',
  'scenes',
  'skill',
  'installer',
  'diagnostics',
  'intelligence',
  'connector',
] as const
export type JobChannel = (typeof jobChannels)[number]

export interface Bridge {
  brandLibrary(
    command: import('./brandLibrary').BrandCommand,
  ): Promise<import('./brandLibrary').BrandItem[] | null>
  scanOffline(ids: string[]): Promise<{ id: string; name: string }[] | null>
  connectOffline(id: string, matched: boolean): Promise<Asset | null>
  loadBrand(id: string, currentCount: number, candidates?: string[]): Promise<Asset>
  readonly appleSilicon: boolean
  appVersion(): Promise<string>
  checkUpdate(): Promise<import('./updates').UpdateResult>
  openReleases(): Promise<void>
  downloadInstaller(version: string): Promise<void>
  checkInstaller(version: string): Promise<'matched' | 'mismatch' | null>
  retain(ids: string[]): void
  discardImports(ids: string[]): void
  settings(): Promise<void>
  dictate(data: Uint8Array): Promise<string>
  intelligence(task: string, input: Record<string, unknown>): Promise<unknown>
  connections(
    command: import('./connections').ConnectionCommand,
  ): Promise<import('./connections').ConnectionResult>
  modelSettings(): Promise<ModelSettings>
  saveModels(revision: string, draft: ModelDraft, migrate?: boolean): Promise<ModelSettings>
  chooseWhisper(): Promise<string | null>
  testService(revision: string, name: ServiceName, service: ServiceDraft): Promise<string>
  inspectRuntime(): Promise<LocalCheck[]>
  cacheUsage(): Promise<CacheUsage[]>
  cleanCache(kind: CacheType): Promise<CacheUsage[]>
  capabilities(): Promise<Capability>
  smoothPreview(id: string, cancel?: boolean): Promise<string | null>
  pick(currentCount: number, stickers?: boolean): Promise<Asset[]>
  gifBytes(id: string): Promise<Uint8Array>
  builtinSticker(key: string, currentCount: number): Promise<Asset>
  runSkill(
    request: import('./skills/schema').SkillRequest,
    currentCount: number,
  ): Promise<import('./skills/schema').SkillResult | null>
  extractAudio(assetId: string, currentCount: number): Promise<Asset | null>
  drop(files: File[], currentCount: number): Promise<Asset[]>
  speechSample(): Promise<Asset[]>
  demo(): Promise<Asset[]>
  open(key?: string): Promise<OpenedProject | null>
  recent(): Promise<RecentFile[]>
  backup(key: string, p: Project, steps: SavedStep[]): Promise<void>
  forget(key: string): Promise<void>
  save(
    project: Project,
    steps: SavedStep[],
    origin?: ProjectOrigin,
  ): Promise<{ saved: ProjectOrigin } | { reload: OpenedProject } | null>
  exportVideo(
    project: Project,
    quality: Quality,
    captions: Record<string, string>,
    platform?: string,
    flatten?: boolean,
    encoding?: Encoding,
    selection?: [number, number],
    inspect?: boolean,
    segmentSeconds?: number,
  ): Promise<string | null>
  align(main: string, other: string): Promise<number>
  gradeFrame(
    project: Project,
    frame: number,
    channel: 'grade-source' | 'grade-preview' | 'grade-reference',
  ): Promise<{ width: number; height: number; data: Uint8Array }>
  warmProof(
    project: Project,
    frames: Record<string, string>,
    selection: [number, number],
  ): Promise<ProofStats>
  proof(
    project: Project,
    frames: Record<string, string>,
    platform?: string,
    quality?: Quality,
    selection?: [number, number],
  ): Promise<ProofInfo>
  onProofProgress(callback: (value: number) => void): () => void
  reviewHandoff(project: Project, target: HandoffTarget, quality: Quality): Promise<HandoffPlan>
  exportHandoff(
    project: Project,
    target: HandoffTarget,
    quality: Quality,
    frames: Record<string, string>,
  ): Promise<string | null>
  packageProject(project: Project): Promise<string | null>
  inspectRecipe(project: Project): Promise<import('./recipeAudit').RecipeReview>
  saveRecipe(project: Project): Promise<string | null>
  batch(
    project: Project,
    quality: Quality,
    platform: string,
    encoding?: Encoding,
    batchInputs?: string[],
    inspect?: boolean,
  ): Promise<string | null>
  enqueueExport(request: QueueRequest): Promise<string | null>
  chooseWorkflowFolder(role: 'folder' | 'destination'): Promise<string | null>
  workflowSources(folder: string): Promise<string[]>
  openWorkflow(): Promise<{
    draft: import('./folderWorkflow').FolderWorkflow
    reselect: ('folder' | 'destination')[]
  } | null>
  saveWorkflow(draft: import('./folderWorkflow').FolderWorkflow): Promise<string | null>
  checkWorkflow(
    draft: import('./folderWorkflow').FolderWorkflow,
  ): Promise<import('./automation').WorkflowCheck>
  onWorkflowProgress(callback: (value: number) => void): () => void
  runWorkflow(token: string, trial: number | null): Promise<import('./automation').WorkflowSubmission | null>
  revealWorkflowFolder(path: string): Promise<void>
  automationJobs(): Promise<import('./automation').AutomationRow[]>
  automationAction(action: 'cancel' | 'retry' | 'remove', id: string): Promise<void>
  qualitySources(ids: string[]): Promise<string[]>
  qualityList(): Promise<QualityRow[]>
  qualityPick(): Promise<string[]>
  qualityDetail(id: string): Promise<QualityDetail>
  qualityMark(id: string, index: number, intentional: boolean): Promise<QualityReport>
  qualityAction(action: QualityAction, id?: string): Promise<void>
  exportQueue(): Promise<QueueItem[]>
  queueAction(action: QueueAction, id?: string): Promise<void>
  onQueue(callback: (items: QueueItem[]) => void): () => void
  cancel(channel: JobChannel): void
  mediaIndex(ids: string[]): Promise<import('./mediaSearch').SearchIndex[]>
  indexSpeech(id: string, part: number): Promise<import('./mediaSearch').SearchIndex>
  onIndexProgress(callback: (message: string) => void): () => void
  storyboard(id: string, part: number): Promise<import('./creative').FrameWindow>
  sceneIndex(
    id: string,
    part: number,
    update?: import('./creative').IndexedWindow,
  ): Promise<import('./creative').IndexedWindow>
  musicBeats(id: string, offset: number, length: number): Promise<number[]>
  analyzeScenes(id: string, part?: number): Promise<import('./scenes').SceneAnalysis>
  transcript(
    project: Project,
    language: 'auto' | 'zh' | 'en',
    scope?: import('./transcriptionScope').TranscriptionScope,
  ): Promise<Cue[]>
  identifySpeakers(project: Project, mode?: 'stereo' | 'mixed' | 'cross'): Promise<Cue[]>
  translateCaptions(lines: string[], target: string): Promise<string[] | null>
  translateSpeech(project: Project): Promise<Cue[]>
  clearAnalysisCache(): Promise<void>
  importSrt(): Promise<Cue[] | null>
  exportSrt(project: Project): Promise<boolean>
  onTranscript(callback: (value: string) => void): () => void
  silence(project: Project): Promise<Operation[]>
  previewSpeech(data: Uint8Array): Promise<string>
  transcribe(data: Uint8Array): Promise<string>
  plan(
    prompt: string,
    project: Project,
    time: number,
    selected?: Clip,
    includeText?: boolean,
    previousPrompts?: string[],
    activeSticker?: string,
  ): Promise<Operation[]>
  onStatus(callback: (value: string) => void): () => void
  onSegments(callback: (value: import('./segments').SegmentProgress) => void): () => void
  onProgress(callback: (value: number) => void): () => void
  onStrip(callback: (value: { id: string; strip: string }) => void): () => void
  onPeaks(callback: (value: { id: string; peaks: number[] }) => void): () => void
}
declare global {
  interface Window {
    cutflow: Bridge
  }
}
