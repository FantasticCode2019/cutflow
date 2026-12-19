import { _electron as electron } from 'playwright-core'
import { mkdtemp, readdir, readFile, writeFile, rename, rm, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-recovery-e2e-'))
const savePath = join(dir, 'project.cutflow')
const media = join(dir, 'clip.mp4')
const renamed = join(dir, 'renamed.mp4')
const profile = join(dir, 'profile')
const errors = []
const executablePath = process.env.CUTFLOW_APP
let app
async function launch() {
  app = await electron.launch({
    executablePath,
    args: ['--user-data-dir=' + profile, ...(executablePath ? [] : [resolve('.')])],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (d) => d.accept())
  await app.evaluate(
    ({ dialog }, files) => {
      dialog.showSaveDialog = async () => ({ filePath: files.savePath })
      dialog.showMessageBox = async () => ({ response: 0 })
      dialog.showOpenDialog = async (_, { filters, title, properties }) => ({
        filePaths: [
          properties.includes('openDirectory')
            ? files.dir
            : title === '重新关联素材'
              ? files.renamed
              : filters[0].extensions.includes('cutflow')
                ? files.savePath
                : files.media,
        ],
      })
    },
    { dir, savePath, media, renamed },
  )
  await page.locator('.preview').waitFor()
  return page
}
async function quit() {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
    app = undefined
  }
}

try {
  await copyFile(resolve('samples/veo_sea.mp4'), media)
  let page = await launch()
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const tasks = async (n) =>
    page.waitForFunction((n) => document.querySelectorAll('.task.applied').length === n, n)
  const autosaved = () => page.getByText('已自动保存', { exact: true }).waitFor()
  await click('导入素材')
  await page.locator('.clip').first().waitFor()
  const handle = page.locator('[data-trim="end"]').first()
  await handle.hover()
  const edge = await handle.boundingBox()
  await page.mouse.down()
  await page.mouse.move(edge.x - 80, edge.y + edge.height / 2, { steps: 6 })
  await page.mouse.up()
  await tasks(1)
  await click('撤销 ⌘/Ctrl Z')
  await tasks(0)
  const input = page.locator('.composer textarea')
  await input.fill('剪掉开头 1 秒')
  await input.press('Enter')
  await tasks(1)
  await autosaved()
  // Abrupt process exit bypasses the editor's ordinary save dialog.
  await quit()
  page = await launch()
  await page.locator('.recent-open').first().click()
  await tasks(1)
  await click('撤销 ⌘/Ctrl Z')
  await tasks(0)
  await click('重做 ⌘/Ctrl ⇧ Z')
  await tasks(1)
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(savePath, 'utf8'))
  assert.ok(saved.undo.length >= 2)
  assert.equal(saved.assets[0].fingerprint.length, 64)
  await click('新建工程')
  await rename(media, renamed)
  await click('最近工程与自动保存')
  await page.locator('.recent-open').first().waitFor()
  assert.equal(await page.locator('.recent-open').count(), 1)
  await page.locator('.recent-open').first().click()
  await page.getByText('已更新素材关联，请保存工程').waitFor()
  await tasks(1)
  await click('导出')
  await page.getByLabel('导出内容').selectOption('portable')
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor()
  const folder = (await readdir(dir)).find((s) => s.startsWith('Cutflow-'))
  const moved = join(dir, 'moved')
  await rename(join(dir, folder), moved)
  await quit()
  await rm(renamed)
  await rename(savePath, join(dir, 'original.cutflow'))
  await rename(join(moved, 'project.cutflow'), savePath)
  await rename(join(moved, 'media'), join(dir, 'media'))
  page = await launch()
  if ((await page.evaluate(() => window.cutflow.recent())).some((f) => f.draft)) await click('关闭')
  await click('打开工程 ⌘/Ctrl O')
  await tasks(1)
  await page.locator('.clip').first().waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('video')].some((v) => v.readyState >= 2))
  const fixture = JSON.parse(await readFile(savePath, 'utf8'))
  for (const start of [2, 3, 4])
    fixture.operations.push({
      kind: 'cut',
      status: 'applied',
      prompt: '删除静音',
      batchId: 'gaps',
      id: 'gap-' + start,
      start,
      end: start + 0.25,
    })
  await writeFile(savePath, JSON.stringify(fixture))
  await click('打开工程 ⌘/Ctrl O')
  await tasks(4)
  await page.locator('.silence-select').click()
  await page.waitForFunction(() => document.querySelectorAll('.cut-point.batch-highlight').length === 3)
  await click('整批恢复')
  await tasks(1)
  await click('撤销 ⌘/Ctrl Z')
  await tasks(4)
  assert.deepEqual(errors, [])
  console.log('Desktop recovery, undo, relinking and portable reopen passed')
} finally {
  await quit()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
