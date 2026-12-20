// Exercise both storage modes across an actual restart, without user-profile file access.
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-品牌库-'))
const profile = join(dir, 'profile')
const inputs = {
  main: resolve('samples/veo_sea.mp4'),
  copy: join(dir, '标识.png'),
  ref: join(dir, '动态.gif'),
  moved: join(dir, '移动.gif'),
  saved: join(dir, '已使用.cutflow'),
}
const executablePath = process.env.CUTFLOW_APP
let app, page
const errors = []
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = (name) => button(name).click()
const field = (name) => page.getByLabel(name, { exact: true })
async function start() {
  app = await electron.launch({
    executablePath,
    args: ['--mute-audio', '--user-data-dir=' + profile, ...(executablePath ? [] : [resolve('.')])],
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CUTFLOW_'))),
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => errors.push(String(e)))
  await app.evaluate(({ BrowserWindow, dialog }, files) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1060, 700)
    let calls = 0
    dialog.showOpenDialog = async (_, options) => ({
      canceled: false,
      filePaths: [
        options.title === '添加品牌素材'
          ? calls++
            ? files.ref
            : files.copy
          : options.title === '重新连接品牌素材'
            ? files.moved
            : options.filters[0].extensions.includes('cutflow')
              ? files.saved
              : files.main,
      ],
    })
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: files.saved })
    dialog.showMessageBoxSync = () => 1
  }, inputs)
}
try {
  await copyFile(resolve('resources/stickers/star.png'), inputs.copy)
  await copyFile(resolve('resources/stickers/heart.gif'), inputs.ref)
  await start()
  await click('品牌库')
  for (const [mode, tag, name] of [
    ['copy', '片头，常用', '标识.png'],
    ['reference', '动态包', '动态.gif'],
  ]) {
    await click('添加品牌素材')
    await field('保存方式').selectOption(mode)
    await field('品牌素材用途').selectOption('sticker')
    await field('品牌标签').fill(tag)
    await click('选择文件并添加')
    await button('使用 ' + name).waitFor()
  }
  await field('搜索品牌素材').fill('片头 常用')
  assert.equal(await page.locator('.brand-item').count(), 1)
  await page.getByTitle('编辑 标识.png', { exact: true }).click()
  await field('品牌标签').fill('水印，常用')
  await click('保存修改')
  await button('#水印').waitFor()
  if (process.env.CUTFLOW_BRAND_SHOT)
    await page.screenshot({ path: process.env.CUTFLOW_BRAND_SHOT, scale: 'css' })
  await app.close()
  app = undefined
  await rename(inputs.copy, join(dir, '原图移走.png'))
  await rename(inputs.ref, inputs.moved)
  await start()
  await click('导入素材')
  await page.locator('.video-lane .clip').first().waitFor()
  await click('品牌库')
  await button('使用 标识.png').waitFor()
  await click('重新连接 动态.gif')
  await button('使用 动态.gif').waitFor()
  await click('使用 标识.png')
  await page
    .getByText(/已加入当前工程的素材库/)
    .first()
    .waitFor()
  await click('使用 标识.png')
  await page.getByText('该素材已在当前工程中', { exact: true }).waitFor()
  await click('当前工程')
  assert.equal(await page.locator('.asset-role').count(), 2)
  await click('贴纸')
  await field('搜索贴纸').fill('水印')
  await click('添加贴纸 标识.png')
  await page.locator('.preview-layer img').waitFor()
  await field('搜索贴纸').fill('动态包')
  await click('添加贴纸 动态.gif')
  await page.locator('.preview-layer canvas.gif-preview').waitFor()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(inputs.saved, 'utf8'))
  assert.equal(saved.assets.length, 3)
  assert.equal(saved.sequence.length, 1)
  assert.equal(Object.values(saved.mediaRoles).filter((r) => r === 'sticker').length, 2)
  assert.equal(saved.operations.filter((o) => o.layer?.sticker).length, 2)
  await click('素材')
  await click('品牌库')
  await page.getByTitle('移出 标识.png', { exact: true }).click()
  await click('确认移出')
  await button('使用 动态.gif').waitFor()
  assert.equal(await button('使用 标识.png').count(), 0)
  await click('新建工程')
  await page.locator('.layer-block').first().waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.layer-block').nth(1).waitFor()
  await page.locator('.preview-layer img').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Brand library passed: copy, reference, tags, restart, relink, GIF/PNG, deduplication, removal and project reopen',
  )
} catch (e) {
  if (page && process.env.CUTFLOW_BRAND_SHOT)
    await page
      .screenshot({ path: process.env.CUTFLOW_BRAND_SHOT + '.error.png', scale: 'css' })
      .catch(() => {})
  throw e
} finally {
  try {
    await app?.close()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
