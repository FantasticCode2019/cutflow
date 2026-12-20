import { app, dialog } from 'electron'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { jobStatus, listJobs, cancelJob } from '../automation'
import type { DesktopContext } from './context'

export function registerAutomation({ router, win }: DesktopContext) {
  router.handle('automationJobs', listJobs)
  router.handle('automationAction', async (action, id) => {
    const row = await jobStatus(id)
    if (action === 'cancel') {
      await cancelJob(id)
      return
    }
    if (action === 'retry' && row.remote) throw Error('请核对服务和费用后在终端重新授权重试')
    const answer = await dialog.showMessageBox(win, {
      type: 'question',
      message: action === 'remove' ? '移除此任务和恢复记录？' : '用保存的任务继续本地剪辑？',
      detail:
        row.name +
        ' · ' +
        id +
        '\n' +
        (action === 'remove' ? '已生成的文件会保留。' : '仅恢复可信的任务，原有成片不会被覆盖。'),
      buttons: ['取消', action === 'remove' ? '移除记录' : '继续处理'],
      defaultId: 0,
      cancelId: 0,
    })
    if (answer.response !== 1) return
    const script = app.isPackaged
      ? join(process.resourcesPath, 'cli', 'cli.cjs')
      : join(app.getAppPath(), 'dist', 'cli.cjs')
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/^CUTFLOW_(ASR|LLM|MCP|JSON|TTS)_/.test(k)),
    )
    try {
      await promisify(execFile)(process.execPath, [script, 'jobs', action, id, '--json'], {
        env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        timeout: 15000,
      })
    } catch {
      throw Error('操作未完成，请刷新任务列表或在终端检查任务状态')
    }
  })
}
