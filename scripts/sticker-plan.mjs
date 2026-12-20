// Exercise the packaged assistant with real GIF/PNG imports and a local model stub.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-贴纸指令-'))
const file = join(dir, '贴纸.cutflow')
const media = join(dir, 'private-source.mp4')
const executablePath = process.env.CUTFLOW_APP
const shots = process.env.CUTFLOW_STICKER_PLAN_SHOT
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^CUTFLOW_(LLM|ASR|WHISPER)_/.test(k)),
)
const add = '第 2 到 5 秒右上角放一个跳动的爱心'
const replace = '把刚才的爱心换成星星，移到左下角'
const animate = '让星星贴纸从左下移到右上，经过中心时放大到40%，第5到7秒居中放一个弹入的皇冠'
const errors = []
let app, page
try {
  await copyFile(resolve('samples/veo_sea.mp4'), media)
  const original = JSON.stringify({
    version: 1,
    revision: 0,
    name: 'private-project',
    ratio: '16:9',
    assets: [{ id: 'source', path: media }],
    sequence: ['source'],
    operations: [],
  })
  await writeFile(file, original)
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    env: {
      ...env,
      CUTFLOW_LLM_MODE: 'remote',
      CUTFLOW_LLM_URL: 'https://sticker.invalid/v1',
      CUTFLOW_LLM_MODEL: 'sticker-fixture',
      CUTFLOW_LLM_KEY: 'fixture-key',
    },
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { file, animate }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1060, 700)
      win.webContents.setBackgroundThrottling(false)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      if (!process.env.CUTFLOW_STICKER_PLAN_SHOT) win.hide()
      dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
      dialog.showSaveDialog = async () => ({ filePath: file, canceled: false })
      dialog.showMessageBoxSync = () => 1
      globalThis.stickerCalls = 0
      globalThis.fetch = async (url, req) => {
        globalThis.stickerCalls++
        const { model, messages } = JSON.parse(req.body)
        const context = JSON.parse(messages[1].content)
        const [star] = context.placedStickers
        if (
          String(url) !== 'https://sticker.invalid/v1/chat/completions' ||
          req.headers.get('Authorization') !== 'Bearer fixture-key' ||
          model !== 'sticker-fixture' ||
          context.prompt !== animate ||
          context.previousPrompts ||
          context.transcript ||
          /private-|fixture-key|\.mp4|\.gif|\.png|data:image/i.test(messages[1].content) ||
          context.placedStickers.length !== 1 ||
          star.target !== 'placed1' ||
          star.start !== 2 ||
          star.end !== 5 ||
          star.x !== 18 ||
          star.y !== 82 ||
          !context.stickers.some((a) => a.assetId === star.assetId && a.builtin === 'builtin:star')
        )
          throw Error('Unexpected model context')
        const operations = [
          {
            kind: 'sticker',
            target: star.target,
            keys: [
              { time: 0, x: 18, y: 82, easing: 'ease-in-out' },
              { time: 1.5, x: 50, y: 50, scale: 40 },
              { time: 3, x: 82, y: 18 },
            ],
          },
          { kind: 'sticker', assetId: 'builtin:crown', start: 5, end: 7, x: 50, y: 50, intro: '弹入' },
        ]
        return Response.json({ choices: [{ message: { content: JSON.stringify({ operations }) } }] })
      }
    },
    { file, animate },
  )
  await page.setViewportSize({ width: 1024, height: 640 })
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const mode = page.getByLabel('指令模式', { exact: true })
  const input = page.getByLabel('剪辑指令', { exact: true })
  const modal = page.locator('dialog:has(.sticker-plan-review)')
  const inside = (name) => modal.getByRole('button', { name, exact: true }).click()
  const details = modal.locator('.sticker-plan-details')
  const slider = modal.getByLabel('贴纸预览时间')
  const gif = modal.locator('.gif-preview[data-gif-frame]')
  const blocks = page.locator('.layer-block')
  const heart = page.locator('.layer-block[aria-label*="心跳"]')
  const star = page.locator('.layer-block[aria-label*="星星"]')
  const crown = page.locator('.layer-block[aria-label*="皇冠"]')
  const submit = async (text, engine = 'local') => {
    const back = page.getByRole('button', { name: '返回剪辑助手' })
    if (await back.isVisible()) await back.click()
    await mode.selectOption(engine)
    await input.fill(text)
    await input.press('Enter')
    await modal.waitFor()
  }
  const accept = async () => {
    await inside('应用贴纸')
    await modal.waitFor({ state: 'detached' })
  }
  const preview = async (x, y, suffix) => {
    const art = modal.locator('.sticker-plan-art')
    await art.waitFor()
    assert.deepEqual(await art.evaluate((el) => [parseFloat(el.style.left), parseFloat(el.style.top)]), [
      x,
      y,
    ])
    assert(
      await modal.evaluate((el) => {
        const b = el.getBoundingClientRect()
        return (
          b.top >= 0 &&
          b.left >= 0 &&
          b.bottom <= innerHeight &&
          b.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth &&
          el.scrollHeight <= el.clientHeight
        )
      }),
      'Sticker review must fit the compact window',
    )
    if (suffix && shots) await page.screenshot({ path: shots + '-' + suffix + '.png', scale: 'css' })
  }
  const png = () =>
    page.waitForFunction(() => document.querySelector('.sticker-plan-art img')?.naturalWidth > 0)
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').first().waitFor()
  await submit(add)
  await gif.waitFor()
  assert.match(await details.innerText(), /心跳[\s\S]*GIF[\s\S]*00:02\.00[\s\S]*00:05\.00/)
  assert.equal(await blocks.count(), 0)
  await preview(82, 18, 'heart')
  await slider.fill('1.25')
  await modal.locator('.gif-preview[data-gif-frame="5"]').waitFor()
  await inside('取消')
  await modal.waitFor({ state: 'detached' })
  assert.equal(await blocks.count(), 0)
  assert.equal(await readFile(file, 'utf8'), original)

  await submit(add)
  await gif.waitFor()
  await accept()
  await heart.waitFor()
  const id = await heart.getAttribute('data-layer-id')
  assert(id)
  await click('撤销 ⌘/Ctrl Z')
  await heart.waitFor({ state: 'detached' })
  assert.equal(await blocks.count(), 0)
  await click('重做 ⌘/Ctrl ⇧ Z')
  await heart.waitFor()
  assert.equal(await heart.getAttribute('data-layer-id'), id)
  await submit(replace)
  await inside('修改前')
  await gif.waitFor()
  await preview(82, 18)
  await inside('修改后')
  await png()
  await preview(18, 82, 'change')
  assert.equal(await heart.count(), 1)
  await accept()
  await star.waitFor()
  assert.equal(await star.getAttribute('data-layer-id'), id)
  assert.equal(await blocks.count(), 1)
  assert.equal(await app.evaluate(() => globalThis.stickerCalls), 0)
  await click('返回剪辑助手')
  await submit(animate, 'llm')
  await inside('下一个关键帧')
  assert.equal(await slider.inputValue(), '1.5')
  await png()
  await preview(50, 50, 'keys')
  const choose = modal.getByLabel('选择贴纸指令')
  await choose.selectOption('2')
  assert.match(await details.innerText(), /皇冠[\s\S]*弹入/)
  await png()
  await preview(50, 50)
  await accept()
  await crown.waitFor()
  assert.equal(await blocks.count(), 2)
  assert.equal(await star.locator('.block-key').count(), 2)
  await click('撤销 ⌘/Ctrl Z')
  await crown.waitFor({ state: 'detached' })
  assert.equal(await star.locator('.block-key').count(), 0)
  await click('重做 ⌘/Ctrl ⇧ Z')
  await crown.waitFor()
  assert.equal(await app.evaluate(() => globalThis.stickerCalls), 1)
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.operations.length, 2)
  const layer = saved.operations.find((op) => op.id === id)
  assert.deepEqual([layer.start, layer.end, layer.layer.sticker, layer.layer.track], [2, 5, true, 1])
  assert.deepEqual(
    layer.layer.keys.map((k) => [k.time, k.x, k.y]),
    [
      [0, 18, 82],
      [1.5, 50, 50],
      [3, 82, 18],
    ],
  )
  assert.equal(layer.layer.keys[1].scale, 40)
  await click('新建工程')
  await star.waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await crown.waitFor()
  await star.click()
  await page.getByLabel('叠加画面属性').waitFor()
  await page.locator('.key-strip button').nth(1).waitFor()
  assert.equal(await blocks.count(), 2)
  assert.deepEqual(errors, [])
  console.log(
    'Sticker planning passed · local GIF, cancel, replace, private model context, editable keys, batch undo and reopen',
  )
} catch (error) {
  if (page && shots)
    await page.screenshot({ path: shots + '-error.png', scale: 'css', timeout: 2000 }).catch(() => {})
  if (page)
    console.error(
      await page
        .locator('dialog[open], .toast')
        .allInnerTexts()
        .catch(() => []),
      errors,
    )
  throw error
} finally {
  try {
    await app?.close()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
