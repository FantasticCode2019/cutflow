// Exercise the real editor and FFmpeg with a local model stub. No network access.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-短片-'))
const file = join(dir, '长片.cutflow')
const source = join(dir, 'private-source.mp4')
const executablePath = process.env.CUTFLOW_APP
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^CUTFLOW_(ASR|LLM|WHISPER)_/.test(k)),
)
const errors = []
let app, page
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = (name) => button(name).click()
const calls = () => app.evaluate(() => globalThis.shortCalls)
try {
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x180:r=30:d=14',
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:sample_rate=48000:d=14',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    source,
  ])
  const transcript = [
    '开场准备材料',
    '导入并标注素材',
    '不应发送的片段',
    '调整背景音乐',
    '人声与音乐的平衡',
    '字幕样式调整',
    '导出设置检查',
  ].map((text, i) => ({ id: 'private-line-' + i, text, start: i * 2, end: i * 2 + 2 }))
  const operations = [{ kind: 'cut', start: 4, end: 6, status: 'applied', id: 'private-cut' }]
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      revision: 0,
      name: 'private-project',
      ratio: '16:9',
      assets: [{ id: 'source', path: source }],
      sequence: ['source'],
      transcript,
      operations,
    }),
  )
  app = await electron.launch({
    executablePath,
    env: {
      ...env,
      CUTFLOW_LLM_MODE: 'remote',
      CUTFLOW_LLM_MODEL: 'shorts-fixture',
      CUTFLOW_LLM_URL: 'https://shorts.invalid/v1',
      CUTFLOW_LLM_KEY: 'fixture-key',
    },
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  page = await app.firstWindow()
  await app.evaluate(({ dialog, BrowserWindow }, file) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1060, 700)
    win.webContents.setBackgroundThrottling(false)
    win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
    if (!process.env.CUTFLOW_SHORTS_SHOT) win.hide()
    dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
    dialog.showSaveDialog = async () => ({ filePath: file, canceled: false })
    dialog.showMessageBoxSync = () => 1
    globalThis.shortCalls = []
    globalThis.shortMode = 'deny'
    dialog.showMessageBox = async (_, options) => {
      if (!options.buttons.includes('确认发送')) return { response: 1 }
      if (!options.message.includes('长片拆短片')) throw Error('wrong consent task')
      globalThis.shortCalls.push('ask')
      return { response: globalThis.shortMode === 'deny' ? 0 : 1 }
    }
    globalThis.fetch = async (url, req) => {
      const { model, messages } = JSON.parse(req.body)
      if (
        String(url) !== 'https://shorts.invalid/v1/chat/completions' ||
        model !== 'shorts-fixture' ||
        req.headers.get('Authorization') !== 'Bearer fixture-key' ||
        /private-|不应发送的片段|fixture-key/.test(req.body)
      )
        throw Error('Unexpected model or leaked project data')
      const { lines } = JSON.parse(messages[1].content)
      if (lines.length !== 6 || lines[2].start !== 4)
        throw Error('Expected only retained transcript and output times')
      globalThis.shortCalls.push('shorts')
      const shorts = ['准备素材', '平衡音量', '成片检查'].map((title, i) => ({
        title,
        first: lines[2 * i].id,
        last: lines[2 * i + 1].id,
        reason: ['从导入到标注，演示准备步骤。', '包含人声和音乐的搭配方法。', '介绍字幕与导出设置。'][i],
      }))
      if (globalThis.shortMode === 'invalid') shorts[0].last = 999
      return Response.json({ choices: [{ message: { content: JSON.stringify({ shorts }) } }] })
    }
  }, file)
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1024, height: 640 })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').first().waitFor()
  await click('方案')
  await click('长片拆短片')
  const modal = page.locator('dialog:has(.shorts)')
  const error = modal.getByRole('alert')
  await page.getByLabel('推荐条数').fill('3')
  await page.getByLabel('单条时长上限（秒）').fill('5')
  await page.getByLabel('主题要求').fill('提炼不同步骤')
  await click('推荐短片')
  await error.filter({ hasText: '已取消发送' }).waitFor()
  assert.deepEqual(await calls(), ['ask'])
  await app.evaluate(() => {
    globalThis.shortMode = 'invalid'
  })
  await click('推荐短片')
  await error.filter({ hasNotText: '已取消发送' }).waitFor()
  assert.deepEqual(await calls(), ['ask', 'ask', 'shorts'])
  assert.equal(await modal.getByRole('checkbox').count(), 0)
  await app.evaluate(() => {
    globalThis.shortMode = 'valid'
  })
  await click('推荐短片')
  await modal.getByText('平衡音量', { exact: true }).waitFor()
  assert.deepEqual(await calls(), ['ask', 'ask', 'shorts', 'ask', 'shorts'])
  await page.getByLabel('选择短片 · 成片检查', { exact: true }).uncheck()
  const fits = await modal.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth
  })
  assert(fits, 'Shorts review must fit a compact window')
  await click('试听 · 平衡音量')
  await page.waitForFunction(() => document.querySelector('dialog video')?.currentTime > 0.1)
  const movie = modal.locator('video')
  const seconds = await movie.evaluate((v) => v.duration)
  assert(Math.abs(seconds - 4) < 0.07, 'Preview the chosen interval ' + seconds)
  if (process.env.CUTFLOW_SHORTS_SHOT)
    await page.screenshot({ path: process.env.CUTFLOW_SHORTS_SHOT, scale: 'css' })
  await page.waitForFunction(() => document.querySelector('dialog video')?.ended, undefined, {
    timeout: 20000,
  })
  await click('保存为独立方案')
  const rows = page.locator('.variant-row')
  await rows.nth(1).waitFor()
  assert.equal(await rows.count(), 2)
  assert.equal(await page.locator('.video-lane .clip').count(), 2)
  await click('撤销 ⌘/Ctrl Z')
  await rows.first().waitFor({ state: 'detached' })
  await click('重做 ⌘/Ctrl ⇧ Z')
  await rows.nth(1).waitFor()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(saved.operations, operations)
  assert.deepEqual(saved.transcript, transcript)
  assert.equal(saved.versions.length, 2)
  assert.deepEqual(saved.versions.map((v) => v.name).sort(), ['准备素材', '平衡音量'].sort())
  const output = join(dir, '选中短片.mp4')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ filePath })
  }, output)
  await rows.filter({ hasText: '平衡音量' }).getByRole('button', { name: '采用' }).click()
  await page.locator('.video-lane .clip').nth(1).waitFor({ state: 'detached' })
  await click('导出')
  await page.getByLabel('画面尺寸').selectOption('720')
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor({ timeout: 90000 })
  const info = JSON.parse(
    execFileSync(
      process.env.CUTFLOW_FFPROBE || 'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', output],
      { encoding: 'utf8' },
    ),
  )
  assert.deepEqual(info.streams.map((s) => s.codec_type).sort(), ['audio', 'video'])
  for (const s of info.streams) assert(Math.abs(Number(s.duration) - 4) < 0.08, JSON.stringify(s))
  await click('撤销 ⌘/Ctrl Z')
  await page.locator('.video-lane .clip').nth(1).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Shorts passed · consent, invalid IDs, private transcript filtering, playback, independent versions, undo, save and 4s export',
  )
} catch (err) {
  if (page)
    console.error(
      err,
      await page
        .locator('dialog[open], .variant-panel, .toast')
        .allInnerTexts()
        .catch(() => []),
      errors,
    )
  throw err
} finally {
  try {
    await app?.close()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
