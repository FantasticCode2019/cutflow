import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-scenes-'))
const path = join(dir, '城市.mp4'),
  save = join(dir, '场景.cutflow')
const executablePath = process.env.CUTFLOW_APP
let app
try {
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:d=1:r=24:s=160x90[a];color=blue:d=1:r=24:s=160x90[b];color=red:d=1:r=24:s=160x90[c];[a][b][c]concat=n=3:v=1:a=0',
    '-c:v',
    'libx264',
    path,
  ])
  app = await electron.launch({
    executablePath,
    args: [
      '--disable-gpu',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await app.evaluate(
    ({ dialog, BrowserWindow }, { path, save }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.setContentSize(1060, 700)
      if (!process.env.CUTFLOW_SCENES_SCREENSHOT) win.hide()
      dialog.showOpenDialog = async () => ({ filePaths: [path] })
      dialog.showSaveDialog = async () => ({ filePath: save })
      dialog.showMessageBoxSync = () => 1
    },
    { path, save },
  )
  const click = (name) =>
    page.getByRole('button', { name, exact: true, disabled: false }).first().press('Enter')
  await click('导入素材')
  await click('场景检索')
  await assert.rejects(
    page.evaluate(() => window.cutflow.analyzeScenes('not-imported')),
    /请重新导入视频/,
  )
  await click('分析场景')
  const cards = page.locator('.scene-card')
  await cards.nth(2).waitFor()
  await click('相似场景')
  assert.equal(await cards.count(), 2)
  assert.match(await cards.first().innerText(), /00:02.00/)
  await click('取消相似')
  await page.getByLabel('搜索场景').fill('城市 蓝色')
  assert.equal(await cards.count(), 1)
  await page.waitForFunction(
    () => {
      const video = document.querySelector('.scene-preview video')
      return video && video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - 1) < 0.02
    },
    undefined,
    { polling: 100 },
  )
  assert.ok(
    await page
      .locator('.scene-browser')
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.parentElement.scrollHeight <= el.parentElement.clientHeight + 1,
      ),
  )
  if (process.env.CUTFLOW_SCENES_SCREENSHOT)
    await page.screenshot({ path: process.env.CUTFLOW_SCENES_SCREENSHOT })
  await click('关闭')
  await click('场景检索')
  assert.equal(await cards.count(), 3)
  await page.getByLabel('筛选场景颜色').selectOption('蓝色')
  await click('追加此场景')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const project = JSON.parse(await readFile(save, 'utf8'))
  assert.deepEqual(project.ranges, [
    { in: 0, out: 3 },
    { in: 1, out: 2 },
  ])
  assert.equal(project.sequence[0], project.sequence[1])
  assert.ok(!JSON.stringify(project).includes('pixels'))
  assert.deepEqual(errors, [])
  console.log('Scene detection, similarity, in-shot seek, local cache and non-destructive append passed')
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
