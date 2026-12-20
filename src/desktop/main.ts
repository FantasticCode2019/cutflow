import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AssetRegistry } from './assetRegistry'
import { shutdownChildren } from './childProcesses'
import { QualityDesk } from './qualityDesk'
import { ExportQueue } from './exportQueue'
import { IpcRouter, notifications } from './ipc/router'
import { registerMedia } from './ipc/media'
import { registerProjects } from './ipc/projects'
import { registerAssistant } from './ipc/assistant'
import { registerDelivery } from './ipc/delivery'
import { registerApplication } from './ipc/application'
import { DesktopJobs } from './jobs'
import { analyzePoster } from './poster'
import { ProjectStore } from './projectStore'
import { readSettings } from './settings'
import { mediaResponse } from './streams'
import { pruneAnalysisCache } from './transcriptCache'

const dev = !app.isPackaged && process.env.CUTFLOW_DEV === '1'
const page = dev ? 'http://127.0.0.1:5179/' : pathToFileURL(join(__dirname, 'ui/index.html')).href
protocol.registerSchemesAsPrivileged([
  { scheme: 'cutmedia', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
])

function attachDesktop(win: BrowserWindow) {
  const root = app.getPath('userData')
  const analysisDir = join(root, 'transcripts-v1')
  const proofDir = join(root, 'proofs-v1')
  const router = new IpcRouter()
  const send = notifications((channel, data) => {
    if (!win.isDestroyed()) win.webContents.send(channel, data)
  })
  const registry = new AssetRegistry(join(root, 'proxies'), send, analyzePoster)
  const jobs = new DesktopJobs(send)
  const review = new QualityDesk(join(root, 'quality-marks-v1'))
  const queue = new ExportQueue(
    (items) => send('queue-changed', items),
    join(root, 'export-queue-v1'),
    async (path) => {
      const answer = await dialog.showMessageBox(win, {
        type: 'warning',
        message: '恢复导出后将替换已有视频，确定继续？',
        detail: path,
        buttons: ['暂不恢复', '恢复并替换'],
        cancelId: 0,
        defaultId: 0,
      })
      return answer.response === 1
    },
    (file) => review.add([file]),
  )
  const store = new ProjectStore(root)
  const context = { win, registry, store, jobs, queue, review, router, analysisDir, proofDir }
  router.on('cancel', (channel) => jobs.cancel(channel))
  registerApplication(context)
  registerMedia(context)
  registerProjects(context)
  registerAssistant(context)
  registerDelivery(context)
  router.connect(ipcMain, page, () => (win.isDestroyed() ? undefined : win.webContents.mainFrame))
  protocol.handle('cutmedia', (request) => mediaResponse(request, registry.paths, (id) => review.preview(id)))
  const pruning = pruneAnalysisCache(analysisDir).catch(() => {})

  return async () => {
    // Stop new requests, drain writes, then reap detached hardware probes.
    const pending = router.shutdown()
    jobs.close()
    await Promise.allSettled([pending, queue.shutdown(), review.shutdown(), registry.shutdown(), pruning])
    await shutdownChildren()
  }
}

app.whenReady().then(async () => {
  await readSettings()
  const win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1060,
    minHeight: 700,
    backgroundColor: '#111214',
    title: 'Cutflow',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  const shutdown = attachDesktop(win)
  // Closing the last window and Quit from the application menu take
  // different Electron paths. Both must wait for the same cleanup.
  let closing: Promise<void> | undefined
  let drained = false
  function quit() {
    closing ??= shutdown().finally(() => {
      // With no active render, the promise can settle during will-quit.
      // Let Electron finish cancelling that attempt before starting another.
      setImmediate(() => {
        drained = true
        app.quit()
      })
    })
  }
  app.on('window-all-closed', quit)
  app.on('will-quit', (event) => {
    if (drained) return
    event.preventDefault()
    quit()
  })

  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(
      wc === win.webContents &&
        wc.getURL() === page &&
        permission === 'media' &&
        'mediaTypes' in details &&
        details.mediaTypes?.every((m) => m === 'audio') === true,
    )
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-prevent-unload', (e) => {
    if (
      dialog.showMessageBoxSync(win, {
        type: 'warning',
        message: '还有未保存的编辑或正在进行的任务，确定退出？',
        detail: '未完成的后台导出可在下次启动后从队列恢复。立即导出和未保存的编辑不会随队列恢复。',
        buttons: ['返回编辑', '退出'],
        cancelId: 0,
      }) === 1
    )
      e.preventDefault()
  })
  if (process.platform === 'darwin')
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
    )
  else Menu.setApplicationMenu(null)
  void win.loadURL(page)
})
