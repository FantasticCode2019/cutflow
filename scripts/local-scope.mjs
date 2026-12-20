// Exercise a real local Whisper selection on the bundled speech sample.
// Keep project saves, cache and undo snapshots in an isolated profile.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-local-scope-'))
const project = join(dir, '选区重新识别.cutflow')
const executablePath = process.env.CUTFLOW_APP
const sample = resolve('samples/ai_talk_en.mp4')
const transcript = [
  {
    id: 'before',
    start: 0.1,
    end: 0.8,
    text: '已校对',
    speaker: '甲',
    translations: { en: 'Checked', ja: '確認' },
    words: [{ text: '已校对', start: 0, end: 0.6 }],
  },
  { id: 'edge', start: 2.5, end: 4.5, text: '跨界旧句', translations: { en: 'Replace me' } },
  { id: 'inside', start: 5, end: 9, text: '待替换' },
  { id: 'after', start: 11, end: 11.8, text: '后句', speaker: '乙' },
]
const manual = { id: 'manual', kind: 'caption', start: 5, end: 6, text: '手工字幕', status: 'applied' }
const operations = [
  { id: 'cut', kind: 'cut', status: 'applied', start: 1, end: 2 },
  { id: 'fast', kind: 'speed', status: 'applied', start: 2, end: 12, value: 2 },
  manual,
  ...transcript.map(({ id, start, end, text }) => ({
    id: 'op-' + id,
    start,
    end,
    kind: 'caption',
    cueId: id,
    text: id === 'before' ? text + '\nChecked' : text,
    status: id === 'after' ? 'disabled' : 'applied',
  })),
]
const subtitleLibrary = {
  layout: 'source-first',
  target: 'en',
  unmatched: { en: [{ start: 0, end: 1, text: 'Review' }] },
}
let app
try {
  await writeFile(
    project,
    JSON.stringify({
      version: 5,
      revision: 0,
      name: '选区重新识别',
      ratio: '16:9',
      sequence: ['speech'],
      assets: [{ id: 'speech', path: sample }],
      transcript,
      operations,
      subtitleLibrary,
    }),
  )
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^CUTFLOW_(ASR_|WHISPER_|LLM_|DEV)/.test(key)),
  )
  app = await electron.launch({
    executablePath,
    env,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ BrowserWindow, dialog }, file) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1300, 840)
    win.webContents.setBackgroundThrottling(false)
    win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    dialog.showMessageBoxSync = () => 1
    const audit = (globalThis.localScope = { network: 0, prompts: 0, audio: [], whisper: 0 })
    globalThis.fetch = async () => {
      audit.network++
      throw Error('Unexpected request')
    }
    dialog.showMessageBox = async () => {
      audit.prompts++
      return { response: 0 }
    }
    const { ChildProcess } = process.getBuiltinModule('node:child_process')
    const spawn = ChildProcess.prototype.spawn
    ChildProcess.prototype.spawn = function (options) {
      const { args } = options
      const arg = (flag) => args[args.indexOf(flag) + 1]
      if (args.includes('-bitexact') && args.includes('pcm_s16le'))
        audit.audio.push({ start: +arg('-ss'), duration: +arg('-t') })
      if (args.includes('-osrt') && args.includes('-ojf') && arg('-l') === 'en') audit.whisper++
      return spawn.call(this, options)
    }
  }, project)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const save = async () => {
    await button('保存工程 ⌘/Ctrl S').click()
    await page.getByText('已保存工程', { exact: true }).waitFor()
    await button('关闭提示').click()
    return JSON.parse(await readFile(project, 'utf8'))
  }
  await button('打开工程 ⌘/Ctrl O').click()
  const clip = page.locator('.video-lane .clip').nth(1)
  await clip.waitFor()
  await button('逐字稿').click()
  const scope = page.getByLabel('转录范围', { exact: true })
  const recognize = page.getByTitle('本地 Whisper 转录')
  await scope.selectOption('selection')
  await page.getByLabel('识别语言').selectOption('en')
  assert(await recognize.isDisabled())
  // The 2x clip covers source 2–12. Its 10%–85% slice selects source 3–10.5.
  const box = await clip.boundingBox()
  const y = box.y + box.height * 0.65
  await page.keyboard.down('Alt')
  await page.mouse.move(box.x + box.width * 0.1, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.85, y, { steps: 10 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await page.locator('.selection').waitFor()
  await recognize.click()
  const review = page.locator('dialog:has(.transcription-review)')
  await review.waitFor({ timeout: 180000 })
  assert.match(await review.getByRole('alert').innerText(), /1 句跨出选区.*整句替换/)
  const previous = review.getByRole('region', { name: '原语句' })
  assert.deepEqual(await previous.locator('span').allTextContents(), ['跨界旧句', '待替换'])
  const fresh = review.getByRole('region', { name: '新识别' })
  const proposed = await fresh.locator('span').allTextContents()
  assert.match(proposed.join(' '), /\b(morning|day)\b/i)
  const lines = page.locator('.line-text > span')
  const original = transcript.map((c) => c.text)
  assert.deepEqual(await lines.allTextContents(), original)
  await review.getByRole('button', { name: '取消', exact: true }).click()
  await review.waitFor({ state: 'hidden' })
  assert.deepEqual(await lines.allTextContents(), original)
  assert(await button('撤销 ⌘/Ctrl Z').isDisabled())

  // Retry the same selection from the on-device cache, then accept once.
  await recognize.click()
  await review.getByRole('button', { name: '确认整句替换' }).click()
  await review.waitFor({ state: 'hidden' })
  assert.deepEqual(await lines.allTextContents(), [original[0], ...proposed, original.at(-1)])
  const changed = await save()
  const audit = await app.evaluate(() => globalThis.localScope)
  assert.equal(audit.network, 0)
  assert.equal(audit.prompts, 0)
  assert.equal(audit.whisper, 1)
  assert.equal(audit.audio.length, 1)
  const [{ start, duration }] = audit.audio
  assert.ok(Math.abs(start - 3) < 0.1 && Math.abs(duration - 7.5) < 0.15, JSON.stringify(audit))
  assert.ok(
    changed.transcript.slice(1, -1).every((c) => c.start >= start - 1e-6 && c.end <= start + duration + 1e-6),
  )
  assert.deepEqual(changed.transcript[0], transcript[0])
  assert.deepEqual(changed.transcript.at(-1), transcript.at(-1))
  for (const op of operations.filter((o) => !['edge', 'inside'].includes(o.cueId)))
    assert.deepEqual(
      changed.operations.find((o) => o.id === op.id),
      op,
    )
  assert.deepEqual(
    changed.subtitleLibrary.unmatched.en.map((line) => line.text),
    ['Review', 'Replace me'],
  )
  await button('撤销 ⌘/Ctrl Z').click()
  const restored = await save()
  assert.deepEqual(restored.transcript, transcript)
  assert.deepEqual(restored.operations, operations)
  assert.deepEqual(restored.subtitleLibrary, subtitleLibrary)
  assert.deepEqual(errors, [])
  console.log(
    'Local Whisper selection, review, cancellation, retry, preserved edits and one-step undo passed.',
  )
} catch (e) {
  if (app)
    console.error(
      await app.evaluate(() => globalThis.localScope).catch(() => null),
      await app
        .windows()[0]
        ?.evaluate(() => document.body.innerText.slice(-900))
        .catch(() => null),
    )
  throw e
} finally {
  await app?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}
