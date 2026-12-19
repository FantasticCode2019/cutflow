import type { Entry, SavedStep } from './history'
import type { Encoding } from './encoding'
import type { QueueAction, QueueItem, QueueRequest } from './exportQueue'
import type { ProofInfo } from './proof'
import type { Asset, Clip, Operation, Project, Cue } from './types'
export type Capability = { asr: 'local' | 'remote' | null; llm: string | null }
export type Quality = 720 | 1080 | 2160
export function checkQuality(value: Quality) {
  if (value !== 720 && value !== 1080 && value !== 2160) throw Error('无效的画面尺寸')
}
export type RecentFile = { key: string; name: string; draft: boolean; modified?: number }
export interface Bridge {
  readonly appleSilicon: boolean
  appVersion(): Promise<string>
  checkUpdate(): Promise<import('./updates').UpdateResult>
  openReleases(): Promise<void>
  downloadInstaller(version: string): Promise<void>
  checkInstaller(version: string): Promise<'matched' | 'mismatch' | null>
  retain(ids: string[]): void
  settings(): Promise<void>
  capabilities(): Promise<Capability>
  pick(currentCount: number): Promise<Asset[]>
  extractAudio(assetId: string, currentCount: number): Promise<Asset | null>
  drop(files: File[], currentCount: number): Promise<Asset[]>
  speechSample(): Promise<Asset[]>
  demo(): Promise<Asset[]>
  open(key?: string): Promise<{ project: Project; history: Entry[]; relinked: boolean } | null>
  recent(): Promise<RecentFile[]>
  backup(key: string, p: Project, steps: SavedStep[]): Promise<void>
  forget(key: string): Promise<void>
  save(project: Project, steps: SavedStep[]): Promise<boolean>
  exportVideo(
    project: Project,
    quality: Quality,
    captions: Record<string, string>,
    platform?: string,
    flatten?: boolean,
    encoding?: Encoding,
  ): Promise<string | null>
  align(main: string, other: string): Promise<number>
  proof(
    project: Project,
    frames: Record<string, string>,
    platform?: string,
    quality?: Quality,
    selection?: [number, number],
  ): Promise<ProofInfo>
  onProofProgress(callback: (value: number) => void): () => void
  packageProject(project: Project): Promise<string | null>
  saveRecipe(project: Project): Promise<string | null>
  batch(project: Project, quality: Quality, platform: string, encoding?: Encoding): Promise<string | null>
  enqueueExport(request: QueueRequest): Promise<string | null>
  exportQueue(): Promise<QueueItem[]>
  queueAction(action: QueueAction, id?: string): Promise<void>
  onQueue(callback: (items: QueueItem[]) => void): () => void
  cancel(
    channel: 'assistant' | 'export' | 'import' | 'sync' | 'proof' | 'voice-preview' | 'scenes' | 'installer',
  ): void
  analyzeScenes(id: string, part?: number): Promise<import('./scenes').SceneAnalysis>
  transcript(project: Project, language: 'auto' | 'zh' | 'en'): Promise<Cue[]>
  identifySpeakers(project: Project, mode?: 'stereo' | 'mixed'): Promise<Cue[]>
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
  ): Promise<Operation[]>
  onStatus(callback: (value: string) => void): () => void
  onProgress(callback: (value: number) => void): () => void
  onStrip(callback: (value: { id: string; strip: string }) => void): () => void
  onPeaks(callback: (value: { id: string; peaks: number[] }) => void): () => void
}
declare global {
  interface Window {
    cutflow: Bridge
  }
}
export function frameSize(project: Project, quality: Quality | 360) {
  const first = project.assets.find((a) => a.id === project.sequence[0])
  const ratio =
    project.ratio === 'original' && first
      ? first.width / first.height
      : project.ratio === '1:1'
        ? 1
        : project.ratio === '9:16'
          ? 9 / 16
          : 16 / 9
  const side = Math.round((quality * 16) / 9)
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
  return ratio >= 1
    ? { width: even(Math.min(side, quality * ratio)), height: even(Math.min(side / ratio, quality)) }
    : { width: even(Math.min(side * ratio, quality)), height: even(Math.min(side, quality / ratio)) }
}
