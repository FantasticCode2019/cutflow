import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-visual-'))
const save = join(dir, '搜索.cutflow')
const files = ['01.mp4', '02.mp4', '03.png'].map((name) => join(dir, name))
const executablePath = process.env.CUTFLOW_APP
let app
try {
  for (const [i, color] of ['red', 'blue', 'red'].entries()) {
    execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'color=c=' + color + ':s=320x180:d=4',
      ...(i === 2 ? ['-frames:v', '1'] : ['-c:v', 'libx264']),
      files[i],
    ])
  }
  app = await electron.launch({
    executablePath,
    args: ['--user-data-dir=' + join(dir, 'profile'), ...(executablePath ? [] : [resolve('.')])],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(20000)
  await app.evaluate(
    ({ dialog, BrowserWindow }, { files, save }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1060, 700)
      let first = true
      dialog.showOpenDialog = async () => {
        const filePaths = first ? files.slice(0, 1) : files.slice(1)
        first = false
        return { filePaths }
      }
      dialog.showSaveDialog = async () => ({ filePath: save })
    },
    { files, save },
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const assets = page.locator('.asset')
  const names = () => page.locator('.asset span').allTextContents()
  const filter = page.getByLabel('按画面筛选')
  const search = page.getByLabel('搜索素材')
  await click('导入素材')
  await click('导入补充画面或配乐')
  await assets.nth(2).waitFor()
  await filter.selectOption('蓝色')
  assert.deepEqual(await names(), ['补充 · 02.mp4'])
  await filter.selectOption('')
  await search.fill('暖色 鲜艳')
  assert.deepEqual(await names(), ['01.mp4', '补充 · 03.png'])
  await click('清空搜索')
  await assets.first().hover()
  await click('查找相似镜头')
  assert.deepEqual(await names(), ['补充 · 03.png', '补充 · 02.mp4'])
  assert.ok(await page.locator('.visual-search').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await assets.first().hover()
  await assets.first().getByTitle('叠加到视频轨').click()
  await page.locator('.layer-block').filter({ hasText: '03.png' }).waitFor()
  await click('取消相似排序')
  await click('列表视图')
  await assets.first().locator('button').first().click()
  await click('找相似')
  assert.deepEqual(await names(), ['补充 · 03.png', '补充 · 02.mp4'])
  await click('取消相似排序')
  const prompt = page.locator('.composer textarea')
  await prompt.fill('匹配蓝色画面')
  await prompt.press('Enter')
  await page.locator('.effect-overlay').waitFor()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const doc = JSON.parse(await readFile(save, 'utf8'))
  assert.equal(doc.sequence.length, 1)
  assert.ok(doc.assets.every((a) => !('visual' in a)))
  assert.deepEqual(
    doc.operations.map((op) => [op.kind, op.assetId, op.status]),
    [
      ['overlay', doc.assets[2].id, 'applied'],
      ['overlay', doc.assets[1].id, 'applied'],
    ],
  )
  assert.deepEqual(errors, [])
  console.log('Local thumbnail search, similarity ranking, layered still and color-matched B-roll passed')
} finally {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
}
