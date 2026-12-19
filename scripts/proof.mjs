import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-selection-'))
const video = join(dir, '时间线.mp4')
const executablePath = process.env.CUTFLOW_APP
let app
try {
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x180:r=30:d=12',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=12',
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
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ dialog }, video) => {
    dialog.showOpenDialog = async () => ({ filePaths: [video] })
    dialog.showMessageBoxSync = () => 1
  }, video)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const ready = async () => {
    await page.waitForFunction(
      () =>
        document.querySelector('.proof video')?.readyState >= 2 || document.querySelector('.proof .error'),
      null,
      { timeout: 90000 },
    )
    assert.equal(await page.locator('.proof .error').count(), 0, await page.locator('.proof').innerText())
    return page.locator('.proof video').evaluate((v) => v.duration)
  }
  await click('导入素材')
  const clip = page.locator('.clip').first()
  await clip.waitFor()
  const b = await clip.boundingBox()
  const view = await page.locator('.scrubber').boundingBox()
  const width = Math.min(b.width, view.width)
  await page.mouse.move(b.x + width * 0.23, b.y + b.height * 0.6)
  await page.mouse.down()
  await page.mouse.move(b.x + width * 0.68, b.y + b.height * 0.6, { steps: 10 })
  await page.mouse.up()
  const selected = await page.locator('.selection').innerText()
  const seconds = Number(selected.match(/00:(\d+\.\d+)/)?.[1])
  assert.ok(seconds > 0 && seconds < 12, selected)
  await click('合成预览')
  assert.equal(
    await page.getByRole('button', { name: '选区', exact: true }).getAttribute('aria-pressed'),
    'true',
  )
  const duration = await ready()
  assert.ok(Math.abs(duration - seconds) < 0.08, duration + ' vs ' + seconds)
  await click('全片')
  assert.ok(Math.abs((await ready()) - 12) < 0.01)
  assert.match(await page.locator('.proof-range').innerText(), /0 \/ 2 段/)
  await click('选区')
  assert.equal(await ready(), duration)
  await page.getByText('已使用预览缓存', { exact: true }).waitFor()
  if (process.env.CUTFLOW_PROOF_SCREENSHOT)
    await page.screenshot({ path: process.env.CUTFLOW_PROOF_SCREENSHOT })
  await page.getByLabel('平台模板').selectOption('shorts')
  await click('全片')
  await click('选区')
  assert.equal(await ready(), duration)
  assert.equal(await page.locator('.proof video').evaluate((v) => v.videoWidth), 360)
  assert.match(await page.locator('.proof-range').innerText(), /连续合成/)
  await click('返回编辑')
  assert.equal(await page.locator('.selection').innerText(), selected)
  await click('取消选区')
  await click('合成预览')
  assert.equal(await ready(), 12)
  await page.getByText('已使用预览缓存', { exact: true }).waitFor()
  await click('返回编辑')
  assert.deepEqual(errors, [])
  console.log(
    'Desktop range, playback duration, full preview, cache hits, rapid switches and template framing passed',
  )
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 })
}
