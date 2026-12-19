import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const dir = await mkdtemp(join(tmpdir(), 'cutflow-studio-'))
console.log('Studio outputs', dir)
const file = join(dir, 'edit.json')
const sources = ['veo_sea', 'veo_rain'].map((name) => ({
  src: resolve('samples', name + '.mp4'),
  in: 0,
  out: 2,
}))
await writeFile(file, JSON.stringify({ clips: sources, transition: { type: 'none' } }))
const executablePath = process.env.CUTFLOW_APP
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^CUTFLOW_(ASR|LLM|WHISPER)_/.test(key)) delete env[key]
const app = await electron.launch({
  executablePath,
  args: ['--user-data-dir=' + dir, ...(executablePath ? [] : [resolve('.')])],
  env,
})
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (err) => errors.push(err.message))
page.setDefaultTimeout(10000)
try {
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await app.evaluate(
    ({ dialog, BrowserWindow }, { dir, file }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1380, 840)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      dialog.showMessageBoxSync = () => 1
      dialog.showOpenDialog = async (_, opt) => ({
        filePaths: opt.properties.includes('openDirectory') ? [dir] : [file],
      })
      dialog.showSaveDialog = async (_, opt) => ({
        filePath: dir + '/out.' + opt.defaultPath.split('.').at(-1),
      })
    },
    { dir, file },
  )
  const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
  const shot = async (name) => page.screenshot({ path: join(dir, name + '.png'), scale: 'css' })
  const menu = page.locator('dialog')
  const open = async () => {
    await click('效果')
    await menu.locator('.fx-studio').waitFor()
  }
  await click('打开工程 ⌘/Ctrl O')
  await page.waitForFunction(() => document.querySelector('.times')?.textContent.includes('04.00'))
  await open()
  assert.equal(await menu.getByLabel('转场样式').locator('option').count(), 15)
  await menu.getByLabel('转场样式').selectOption('wipeleft')
  await click('应用效果')
  await page.waitForFunction(() => document.querySelector('.times')?.textContent.includes('03.60'))
  await page.locator('.video-lane .clip').nth(1).click()
  await click('删除所选区域或片段 ⌫')
  await page.waitForFunction(() => document.querySelector('.times')?.textContent.includes('02.00'))
  await click('撤销 ⌘/Ctrl Z')
  await page.waitForFunction(() => document.querySelector('.times')?.textContent.includes('03.60'))
  await page.locator('.ruler').click({ position: { x: 2, y: 8 } })
  const submit = page.locator('.composer textarea')
  await submit.fill('开头2秒加滑入字幕“海上日出”')
  await submit.press('Enter')
  await page.locator('.effects-lane button').filter({ hasText: '滑入' }).waitFor()
  await open()
  await click('动态图形')
  assert.equal(await menu.getByLabel('模板').locator('option').count(), 9)
  await menu.getByLabel('模板').selectOption('title')
  await menu.locator('textarea').fill('潮汐之间\n十二月的海岸')
  await shot('studio')
  await click('应用效果')
  await click('导出')
  await menu.getByLabel('导出内容').selectOption('recipe')
  await menu.locator('.recipe-review [data-group="editable"]').waitFor()
  assert.equal(await menu.locator('[data-group="flatten"]').count(), 0)
  await click('选择位置并导出')
  await menu.waitFor({ state: 'hidden' })
  const recipe = JSON.parse(await readFile(join(dir, 'out.json'), 'utf8'))
  assert.equal(recipe.transition.type, 'wipeleft')
  assert.equal(recipe.graphics[0].template, 'title')
  assert.equal(recipe.captions.animate, 'slide')
  await open()
  await click('画中画')
  await click('应用效果')
  await open()
  await click('马赛克')
  await click('应用效果')
  await page.locator('.effects-lane button').filter({ hasText: '马赛克' }).first().dblclick()
  await page.getByLabel('区域宽度 %').fill('35')
  await click('保存修改')
  await click('撤销 ⌘/Ctrl Z')
  await click('重做 ⌘/Ctrl ⇧ Z')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程').waitFor()
  const doc = JSON.parse(await readFile(join(dir, 'out.cutflow'), 'utf8'))
  assert.equal(doc.operations.find((o) => o.effect === 'mosaic').params.width, 35)
  await click('合成预览')
  await page.waitForFunction(() => document.querySelector('.proof video')?.readyState >= 2, null, {
    timeout: 40000,
  })
  const duration = await page.locator('.proof video').evaluate((el) => el.duration)
  assert.ok(Math.abs(duration - 3.6) < 0.05)
  await page.locator('.proof video').evaluate((v) => (v.currentTime = 1))
  await page.waitForFunction(() => {
    const v = document.querySelector('.proof video')
    return !v.seeking && v.readyState >= 3
  })
  await page.waitForTimeout(900)
  await shot('proof')
  await click('返回编辑')
  await click('导出')
  const conversion = menu.getByLabel('导出内容')
  const blockers = menu.locator('.recipe-review [data-group="flatten"]')
  await conversion.selectOption('recipe')
  await blockers.waitFor()
  assert.match(await blockers.innerText(), /画中画/)
  assert.match(await blockers.innerText(), /马赛克/)
  assert.ok(await menu.getByRole('button', { name: '选择位置并导出' }).isDisabled())
  await blockers.locator('.recipe-item').filter({ hasText: '马赛克' }).getByRole('button').click()
  await page.locator('.effects-lane button.active').filter({ hasText: '马赛克' }).waitFor()
  await click('导出')
  await conversion.selectOption('recipe')
  await blockers.waitFor()
  await menu.getByRole('button', { name: '取消', exact: true }).click()
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'out.json'), 'utf8')), recipe)
  assert.equal(await page.locator('.effects-lane button').count(), 5)
  await click('导出')
  await conversion.selectOption('recipe')
  await click('改用合成工程')
  assert.equal(await conversion.inputValue(), 'flat')
  await menu.getByLabel('画面尺寸').selectOption('720')
  await menu.getByLabel('平台模板').selectOption('shorts')
  await click('选择位置并导出')
  await menu.waitFor({ state: 'hidden', timeout: 60000 })
  const outputs = await readdir(dir)
  assert.ok(
    outputs.includes('out.mp4') && outputs.some((s) => s.startsWith('out.mp4.') && s.endsWith('.json')),
  )
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1060, 700))
  await open()
  await click('绿幕抠像')
  await page.waitForTimeout(220)
  await shot('compact')
  await click('取消')
  const reopen = async (path) => {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ filePaths: [path] })
    }, path)
    await click('打开工程 ⌘/Ctrl O')
  }
  await reopen(join(dir, 'out.json'))
  await page.waitForFunction(() => document.querySelectorAll('.effects-lane button').length === 3)
  await page.locator('.effects-lane button').filter({ hasText: '滑入' }).waitFor()
  await reopen(join(dir, 'out.cutflow'))
  await page.locator('.effects-lane button').filter({ hasText: '马赛克' }).waitFor()
  assert.equal(await page.locator('.effects-lane button').count(), 5)
  await reopen(
    join(
      dir,
      outputs.find((s) => s.startsWith('out.mp4.') && s.endsWith('.json')),
    ),
  )
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.effects-lane button').length === 0 &&
      document.querySelectorAll('.video-lane .clip').length === 1,
  )
  assert.match(await page.locator('.times').innerText(), /03\.60/)
  assert.deepEqual(errors, [])
  console.log('Studio passed, rendered duration', duration)
} catch (error) {
  console.log((await page.locator('body').innerText()).slice(-1024), errors)
  await page.screenshot({ path: join(dir, 'error.png') })
  throw error
} finally {
  await app.close()
}
