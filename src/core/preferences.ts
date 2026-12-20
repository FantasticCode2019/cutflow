export type ServiceName = 'llm' | 'asr'

// A saved secret stays in the main process. Undefined retains the previous
// credential, null removes it and a new value replaces it on save.
export type ServiceDraft = { url: string; model: string; key?: string | null }
export type ModelDraft = {
  speech: 'local' | 'remote' | 'off'
  localModel: string
  useLLM: boolean
  asr: ServiceDraft
  llm: ServiceDraft
}
export type ModelSettings = {
  revision: string
  draft: ModelDraft
  asr: { locked: boolean; hasKey: boolean }
  llm: { locked: boolean; hasKey: boolean }
  bundled: boolean
  plaintext?: boolean
  unavailable?: boolean
}
export type LocalCheck = { label: string; ok: boolean; detail: string }
export type CacheType = 'proxies' | 'proofs' | 'analysis' | 'segments'
export type CacheUsage = {
  kind: CacheType
  bytes: number
  retained: number
  files: number
  busy: boolean
}
