import { dialog, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { lstat, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { automationCli } from '../automationCli'
import { parseWorkflow, workflowManifest } from '../folderManifest'
import { WorkflowFolders, WorkflowReview } from '../workflowReview'
import { fileVersion, maxFileBytes, publishProject } from '../projectWrites'
import type { DesktopContext } from './context'

const filters = [{ name: 'Cutflow 工作流', extensions: ['json'] }]
async function readWorkflow(file: string) {
  const info = await lstat(file)
  if (extname(file).toLowerCase() !== '.json' || !info.isFile() || info.size > maxFileBytes)
    throw Error('请选择 16 MB 以内的工作流 JSON 文件')
  const text = await readFile(file, 'utf8')
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw Error('工作流 JSON 格式有误，请检查文件')
  }
  return parseWorkflow(raw, dirname(file))
}

export function registerWorkflow({ router, win, jobs }: DesktopContext, script: string) {
  const folders = new WorkflowFolders()
  const review = new WorkflowReview(folders, (...args) => automationCli(script, ...args))

  router.handle('chooseWorkflowFolder', async (role) => {
    const result = await dialog.showOpenDialog(win, {
      title: role === 'folder' ? '选择素材文件夹' : '选择输出文件夹',
      properties: role === 'folder' ? ['openDirectory'] : ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths.length) return null
    return folders.grant(role, result.filePaths[0])
  })
  router.handle('workflowSources', (folder) => folders.files(folder))
  router.handle('openWorkflow', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: '打开工作流',
      properties: ['openFile'],
      filters,
    })
    if (result.canceled || !result.filePaths.length) return null
    const draft = await readWorkflow(result.filePaths[0])
    // A JSON file is not an authorization to inspect arbitrary directories.
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      message: '使用工作流中指定的文件夹？',
      detail:
        '素材目录\n' +
        draft.folder +
        '\n\n输出目录\n' +
        draft.destination +
        '\n\n只读取本层视频，提交前可以调整设置。',
      buttons: ['取消', '使用文件夹', '重新选择目录'],
      defaultId: 0,
      cancelId: 0,
    })
    if (response === 0) return null
    // A workflow shared from another machine can still be opened and rebound.
    const reselect: ('folder' | 'destination')[] = []
    for (const role of ['folder', 'destination'] as const) {
      if (response === 2) reselect.push(role)
      else {
        try {
          draft[role] = await folders.grant(role, draft[role])
        } catch {
          reselect.push(role)
        }
      }
    }
    return { draft, reselect }
  })
  router.handle('saveWorkflow', async (draft) => {
    await folders.verifyDraft(draft)
    const result = await dialog.showSaveDialog(win, {
      title: '保存工作流',
      filters,
      defaultPath: '批量剪辑.json',
    })
    const path = result.filePath
    if (result.canceled || !path) return null
    if (extname(path).toLowerCase() !== '.json') throw Error('请使用 .json 后缀')
    const version = await fileVersion(path)
    if (version) await readWorkflow(path)
    const data = JSON.stringify(workflowManifest(draft), null, 2) + '\n'
    if (Buffer.byteLength(data) > maxFileBytes) throw Error('工作流超过 16 MB')
    const temp = path + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, data, { mode: 0o600, flag: 'wx', flush: true })
      await publishProject(temp, path, version)
    } finally {
      await unlink(temp).catch(() => {})
    }
    return path
  })
  router.handle('checkWorkflow', (draft) =>
    jobs.run('workflow-check', (signal, send) =>
      review.check(draft, signal, (value) => send('workflow-progress', value)),
    ),
  )
  router.handle('runWorkflow', (token, index) =>
    review.submit(token, index, async (directory, count, outputs) => {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        message: '将 ' + count + ' 条素材提交到后台？',
        detail:
          '共导出 ' +
          count * outputs +
          ' 个视频。已有文件不会被覆盖，关闭应用后任务会继续执行。\n\n' +
          directory,
        buttons: ['取消', '批量提交'],
        defaultId: 0,
        cancelId: 0,
      })
      return response === 1
    }),
  )
  router.handle('revealWorkflowFolder', async (path) => {
    await folders.verify('destination', path)
    const problem = await shell.openPath(path)
    if (problem) throw Error('无法打开输出文件夹 · ' + problem)
  })
}
