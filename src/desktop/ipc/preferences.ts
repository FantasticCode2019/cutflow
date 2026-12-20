import { app, dialog } from 'electron'
import { join } from 'node:path'
import type { DesktopContext } from './context'
import { modelConfig } from '../settings'
import { checkConnection, inspectRuntime } from '../diagnostics'
import { inspectCaches, type Store } from '../cacheManagement'

export function registerPreferences({
  router,
  jobs,
  win,
  registry,
  queue,
  analysisDir,
  proofDir,
}: DesktopContext) {
  const { handle } = router
  const root = app.getPath('userData')
  handle('modelSettings', () => modelConfig.view())
  handle('saveModels', (revision, draft, migrate) => {
    if (
      jobs.has('media-index') ||
      jobs.has('assistant') ||
      jobs.has('dictation') ||
      jobs.has('voice-preview') ||
      jobs.has('intelligence')
    )
      throw Error('请先暂停语音识别或剪辑助手，再保存模型设置')
    return modelConfig.save(revision, draft, migrate)
  })
  handle('chooseWhisper', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: '选择本地 Whisper 模型',
      properties: ['openFile'],
      filters: [{ name: 'GGML 模型', extensions: ['bin'] }],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return modelConfig.choose(result.filePaths[0])
  })
  handle('testService', (rev, name, service) =>
    jobs.run('diagnostics', (signal) =>
      checkConnection(name, modelConfig.connection(rev, name, service), signal),
    ),
  )
  handle('inspectRuntime', () =>
    jobs.run('diagnostics', (signal) => inspectRuntime(root, modelConfig.localPath(), signal)),
  )
  const store: Store = {
    dirs: {
      proxies: join(root, 'proxies'),
      analysis: analysisDir,
      proofs: proofDir,
      segments: queue.segmentDirectory,
    },
    busy: (kind) =>
      kind === 'segments'
        ? jobs.has('export') ||
          queue
            .list()
            .some((item) => !!item.segmentSeconds && ['waiting', 'running', 'paused'].includes(item.status))
        : kind === 'analysis'
          ? jobs.has('media-index') || jobs.has('assistant') || jobs.has('scenes') || jobs.has('intelligence')
          : kind === 'proofs'
            ? jobs.has('proof') || jobs.has('warmProof')
            : jobs.has('import') || jobs.has('skill'),
    files: () => ({
      paths: queue.protectedMedia(),
      active: [...registry.paths.values(), ...Array.from(registry.assets.values(), (a) => a.path)],
    }),
  }
  handle('cacheUsage', async () => {
    await queue.ready
    return inspectCaches(store)
  })
  handle('cleanCache', async (kind) => {
    await queue.ready
    return inspectCaches(store, kind)
  })
}
