import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '../core/bridge'
function listen<T>(channel: string, cb: (v: T) => void) {
  const receive = (_event: Electron.IpcRendererEvent, v: T) => cb(v)
  ipcRenderer.on(channel, receive)
  return () => {
    ipcRenderer.off(channel, receive)
  }
}
const api: Bridge = {
  appleSilicon: process.platform === 'darwin' && process.arch === 'arm64',
  appVersion: () => ipcRenderer.invoke('app-version'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  openReleases: () => ipcRenderer.invoke('open-releases'),
  downloadInstaller: (version) => ipcRenderer.invoke('download-installer', version),
  checkInstaller: (version) => ipcRenderer.invoke('check-installer', version),
  retain: (ids) => ipcRenderer.send('retain', ids),
  settings: () => ipcRenderer.invoke('settings'),
  capabilities: () => ipcRenderer.invoke('capabilities'),
  pick: (n) => ipcRenderer.invoke('pick', n),
  extractAudio: (id, n) => ipcRenderer.invoke('extract-audio', id, n),
  drop: (files, n) =>
    ipcRenderer.invoke(
      'drop',
      files.map((f) => webUtils.getPathForFile(f)),
      n,
    ),
  speechSample: () => ipcRenderer.invoke('speech-sample'),
  demo: () => ipcRenderer.invoke('demo'),
  open: (key) => ipcRenderer.invoke('open', key),
  recent: () => ipcRenderer.invoke('recent'),
  backup: (key, p, steps) => ipcRenderer.invoke('backup', key, p, steps),
  forget: (key) => ipcRenderer.invoke('forget', key),
  save: (p, steps) => ipcRenderer.invoke('save', p, steps),
  exportVideo: (p, q, c, platform, flatten, encoding) =>
    ipcRenderer.invoke('export', p, q, c, platform, flatten, encoding),
  align: (main, other) => ipcRenderer.invoke('align', main, other),
  proof: (p, frames, platform, quality, selection) =>
    ipcRenderer.invoke('proof', p, frames, platform, quality, selection),
  onProofProgress: (cb) => listen('proof-progress', cb),
  packageProject: (p) => ipcRenderer.invoke('package', p),
  saveRecipe: (p) => ipcRenderer.invoke('recipe', p),
  batch: (p, q, id, encoding) => ipcRenderer.invoke('batch', p, q, id, encoding),
  enqueueExport: (request) => ipcRenderer.invoke('enqueue-export', request),
  exportQueue: () => ipcRenderer.invoke('export-queue'),
  queueAction: (action, id) => ipcRenderer.invoke('queue-action', action, id),
  onQueue: (cb) => listen('queue-changed', cb),
  cancel: (kind) => ipcRenderer.send('cancel', kind),
  transcript: (p, language) => ipcRenderer.invoke('transcript', p, language),
  analyzeScenes: (id, part) => ipcRenderer.invoke('analyze-scenes', id, part),
  identifySpeakers: (p, mode) => ipcRenderer.invoke('identify-speakers', p, mode),
  translateCaptions: (lines, target) => ipcRenderer.invoke('translate-captions', lines, target),
  translateSpeech: (p) => ipcRenderer.invoke('translate-speech', p),
  clearAnalysisCache: () => ipcRenderer.invoke('clear-analysis-cache'),
  importSrt: () => ipcRenderer.invoke('import-srt'),
  exportSrt: (p) => ipcRenderer.invoke('export-srt', p),
  onTranscript: (cb) => listen('transcript-progress', cb),
  silence: (p) => ipcRenderer.invoke('silence', p),
  previewSpeech: (data) => ipcRenderer.invoke('voice-preview', data),
  transcribe: (data) => ipcRenderer.invoke('transcribe', data),
  plan: (prompt, p, t, s, include, previous) =>
    ipcRenderer.invoke('plan', prompt, p, t, s, include, previous),
  onStatus: (cb) => listen('status', cb),
  onProgress: (cb) => listen('progress', cb),
  onStrip: (cb) => listen('strip', cb),
  onPeaks: (cb) => listen('peaks', cb),
}
contextBridge.exposeInMainWorld('cutflow', api)
