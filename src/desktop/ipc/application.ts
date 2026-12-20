import { app, dialog, shell } from 'electron'
import { extname, isAbsolute } from 'node:path'
import { registerAutomation } from './automation'
import { registerServices } from './services'
import { registerPreferences } from './preferences'
import { showSettings } from '../settings'
import { capabilities } from '../intelligence'
import { checkUpdate, releasePage } from '../updates'
import type { Installer } from '../../core/updates'
import { verifyInstaller } from '../installer'
import type { DesktopContext } from './context'

export function registerApplication(context: DesktopContext) {
  registerPreferences(context)
  registerServices(context)
  registerAutomation(context)
  const { router, jobs, win } = context
  const { handle } = router
  const { run: job } = jobs
  handle('settings', showSettings)
  handle('capabilities', capabilities)
  handle('appVersion', () => app.getVersion())
  // The renderer can only reference the last eligible official update.
  let offered: { version: string; installer: Installer } | undefined
  function currentInstaller(version: string) {
    if (!offered || offered.version !== version) throw Error('请重新检查更新')
    return offered.installer
  }
  handle('checkUpdate', () =>
    job('installer', async (signal) => {
      offered = undefined
      const result = await checkUpdate(
        app.getVersion(),
        fetch,
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      )
      signal.throwIfAborted()
      if (result.status === 'available' && result.installer)
        offered = { version: result.latest, installer: result.installer }
      return result
    }),
  )
  handle('downloadInstaller', (version: string) => {
    const installer = currentInstaller(version)
    return shell.openExternal(releasePage + '/download/v' + version + '/' + installer.name)
  })
  handle('checkInstaller', (version: string) =>
    job('installer', async (signal) => {
      const installer = currentInstaller(version)
      const { filePaths, canceled } = await dialog.showOpenDialog(win, {
        title: '选择已下载的 ' + installer.name,
        properties: ['openFile'],
        filters: [{ name: 'Cutflow 安装包', extensions: [extname(installer.name).slice(1)] }],
      })
      if (canceled || !filePaths.length) return null
      signal.throwIfAborted()
      const path = filePaths[0]
      if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || !(await verifyInstaller(path, installer, signal)))
        return 'mismatch'
      signal.throwIfAborted()
      if (currentInstaller(version) !== installer) throw Error('请重新检查更新')
      shell.showItemInFolder(path)
      return 'matched'
    }),
  )
  handle('openReleases', () => shell.openExternal(releasePage))
}
