import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-conversation-'))
const video = join(dir, '原片.mp4')
const savePath = join(dir, '多轮剪辑.cutflow')
const executablePath = process.env.CUTFLOW_APP
const errors = []
let app
try {
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=320x180:r=30:d=4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=4',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    video,
  ])
  app = await electron.launch({
    executablePath,
    args: ['--user-data-dir=' + join(dir, 'profile'), ...(executablePath ? [] : [resolve('.')])],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (error) => errors.push(error.message))
  // Electron routes confirm() through a native message box, which can close
  // before Playwright sends its response. Only accept this test's clear action.
  await page.evaluate(() => {
    window.confirm = (message) => message.startsWith('清空当前工程的对话记录')
  })
  await app.evaluate(
    ({ dialog }, files) => {
      dialog.showSaveDialog = async () => ({ filePath: files.savePath })
      dialog.showOpenDialog = async (_, { filters }) => ({
        filePaths: [filters[0].extensions.includes('cutflow') ? files.savePath : files.video],
      })
      dialog.showMessageBox = async () => ({ response: 0 })
    },
    { savePath, video },
  )

  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).first().click()
  const input = page.locator('.assistant textarea')
  const chat = button('对话记录')
  const log = page.getByRole('list', { name: '本工程的剪辑对话' })
  const tasks = page.locator('.task')
  const pin = button('取消指定对话')
  async function submit(text) {
    await input.fill(text)
    await input.press('Enter')
  }
  async function applied(description) {
    const task = page.locator('.task.applied').filter({
      has: page.locator('.task-main').filter({ hasText: description }),
    })
    await task.waitFor()
    const id = await task.getAttribute('id')
    assert.ok(id?.startsWith('task-'))
    return id.slice(5)
  }
  async function selectEarlier(prompt) {
    await chat.click()
    await log
      .getByRole('listitem')
      .filter({ has: page.getByText(prompt, { exact: true }) })
      .getByRole('button', { name: '继续修改' })
      .click()
    await pin.waitFor()
    assert.equal(await page.locator('.reply-to span').getAttribute('title'), prompt)
  }
  async function save() {
    await click('保存工程 ⌘/Ctrl S')
    await page.getByText('已保存工程', { exact: true }).waitFor()
    return JSON.parse(await readFile(savePath, 'utf8'))
  }

  await click('导入素材')
  await page.locator('.clip').waitFor()
  const volume = '把原声音量调到 60%'
  const caption = '加字幕“落日”'
  await submit(volume)
  const soundId = await applied('原声音量 · 60%')
  await submit('改成 30%')
  assert.equal(await applied('原声音量 · 30%'), soundId)
  assert.equal(await tasks.count(), 1)
  await submit(caption)
  const textId = await applied('字幕 · 落日')
  await submit('字幕改成“晚风，Hello 2.0！”')
  const title = '字幕 · 晚风，Hello 2.0！'
  assert.equal(await applied(title), textId)

  // Pick the first prompt, even though it is no longer the latest turn.
  // A relative edit uses the current 30% on its target, not the original 60%.
  await selectEarlier(volume)
  await pin.click()
  await pin.waitFor({ state: 'detached' })
  await selectEarlier(volume)
  await submit('再小一点')
  assert.equal(await applied('原声音量 · 20%'), soundId)
  assert.equal(await applied(title), textId)
  await pin.waitFor({ state: 'detached' })
  await click('撤销 ⌘/Ctrl Z')
  assert.equal(await applied('原声音量 · 30%'), soundId)
  await click('重做 ⌘/Ctrl ⇧ Z')
  assert.equal(await applied('原声音量 · 20%'), soundId)
  assert.equal(await tasks.count(), 2)
  const doc = await save()
  const prompts = [volume, '改成 30%', caption, '字幕改成“晚风，Hello 2.0！”', '再小一点']
  assert.deepEqual(
    doc.assistant.turns.map((turn) => turn.prompt),
    prompts,
  )
  assert.deepEqual(
    doc.assistant.turns.map((turn) => turn.ids),
    [[soundId], [soundId], [textId], [textId], [soundId]],
  )
  assert.ok(doc.undo.every((row) => !row.edit.assistant))

  await click('新建工程')
  await page.locator('.clip').waitFor({ state: 'detached' })
  await chat.click()
  await page.getByText('从一句剪辑指令开始', { exact: true }).waitFor()
  assert.equal(await log.count(), 0)
  await click('打开工程 ⌘/Ctrl O')
  assert.equal(await applied('原声音量 · 20%'), soundId)
  await chat.click()
  await log.waitFor()
  assert.deepEqual(await log.locator('li > p').allTextContents(), prompts)
  const resize = async (height) => {
    await app.evaluate(
      ({ BrowserWindow }, h) => BrowserWindow.getAllWindows()[0].setContentSize(1060, h),
      height,
    )
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
  }
  await resize(700)
  assert.ok(await log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2))
  await log.evaluate((el) => {
    el.scrollTop = 0
  })
  await page.waitForFunction(() => document.querySelector('.conversation ol').scrollTop === 0)
  await resize(770)
  assert.equal(await log.evaluate((el) => el.scrollTop), 0)
  await chat.click()
  await submit('改成 45%')
  assert.equal(await applied('原声音量 · 45%'), soundId)
  assert.equal(await applied(title), textId)

  await chat.click()
  await click('清空对话')
  await page.getByText('从一句剪辑指令开始', { exact: true }).waitFor()
  await chat.click()
  await submit('改成 50%')
  await page.getByText(/没有可修改的上一条操作/).waitFor()
  assert.equal(await applied('原声音量 · 45%'), soundId)
  assert.equal(await applied(title), textId)
  const cleared = await save()
  assert.equal(cleared.assistant, undefined)
  assert.deepEqual(
    cleared.operations.map((o) => o.id),
    [soundId, textId],
  )
  assert.equal(cleared.operations[0].value, 0.45)
  assert.deepEqual(errors, [])
  console.log('Desktop conversation targeting, undo/redo, project isolation, reopen and clear passed')
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
