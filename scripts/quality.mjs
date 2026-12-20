import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'Cutflow 质检-'))
const source = join(dir, '检查样片.mp4')
const output = join(dir, '交付版.mp4')
const clean = join(dir, '正常样片.mp4')
const executablePath = process.env.CUTFLOW_APP
const shots = process.env.CUTFLOW_QUALITY_SHOT
let app
try {
  for (const path of [source, clean]) {
    const bad = path === source
    execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=384x216:rate=30:duration=4' +
        (bad ? ",drawbox=color=black:t=fill:enable='between(t,1,1.9)'" : ''),
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4' + (bad ? ",volume=0:enable='gte(t,1.4)'" : ''),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      path,
    ])
  }

  app = await electron.launch({
    executablePath,
    args: [
      '--disable-gpu',
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { source, output, dir, clean, shots }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.setContentSize(shots ? 1260 : 1060, shots ? 866 : 700)
      if (!shots) win.hide()
      dialog.showOpenDialog = async (_, opts) => ({
        filePaths: opts.title?.includes('质检')
          ? [output, clean]
          : opts.properties.includes('openDirectory')
            ? [dir]
            : [source],
      })
      dialog.showSaveDialog = async () => ({ filePath: output })
      dialog.showMessageBox = async () => ({ response: 0 })
      dialog.showMessageBoxSync = () => 1
    },
    { source, output, dir, clean, shots },
  )
  const button = (name) => page.getByRole('button', { name, exact: true, disabled: false }).first()
  const press = (name) => button(name).press('Enter')
  const wait = (fn) => page.waitForFunction(fn, undefined, { timeout: 90000, polling: 100 })
  const shot = async (name) => {
    if (shots) await page.locator('dialog').screenshot({ scale: 'css', path: join(shots, name + '.png') })
  }
  const prepare = async () => {
    await press('导出')
    await page.getByLabel('画面尺寸').selectOption('720')
    await page.getByLabel('导出后自动质检').press('Space')
    await page.getByText('导出前检查通过').waitFor()
  }
  await press('导入素材')
  await page.locator('.video-lane .clip').first().waitFor()
  await prepare()
  await rename(source, source + '.moved')
  await press('重新检查')
  await page
    .getByText(/素材已移动或内容已改变/)
    .first()
    .waitFor()
  assert(await page.getByRole('button', { name: '选择位置并导出' }).isDisabled())
  await rename(source + '.moved', source)
  await press('重新检查')
  await page.getByText('导出前检查通过').waitFor()
  await shot('preflight')
  await press('选择位置并导出')
  await wait(() => !!document.querySelector('.quality-panel .qc-issues'))
  const original = await readFile(output)
  await wait(() => document.querySelector('.qc-report video')?.readyState >= 1)
  const issue = page.locator('.qc-time').filter({ hasText: '黑场' })
  await issue.press('Enter')
  await wait(() => {
    const v = document.querySelector('.qc-report video')
    return v && !v.seeking && Math.abs(v.currentTime - 1) < 0.07
  })
  await shot('report')
  await press('确认为刻意黑场')
  await press('确认为刻意静音')
  await button('待复核 0').waitFor()
  await press('撤销确认')
  await button('待复核 1').waitFor()
  await press('选择成片')
  await wait(() => document.querySelectorAll('.qc-files [data-state="done"]').length === 2)
  await press('待复核 1')
  assert.equal(await page.locator('.qc-files button').count(), 1)
  assert.match(await page.locator('.qc-files button').innerText(), /交付版/)
  await button('撤销确认').waitFor()
  await shot('review')
  assert.deepEqual(await readFile(output), original)
  await page.locator('dialog header button').first().press('Enter')
  await prepare()
  await page.getByLabel('导出内容').selectOption('batch')
  const input = page.locator('.batch-sources input[type=checkbox]').first()
  await input.press('Space')
  await page.getByText('请至少勾选一项批量处理的素材').waitFor()
  assert.equal(await page.getByText('导出前检查通过').count(), 0)
  await input.press('Space')
  await page.getByText('导出前检查通过').waitFor()
  assert(await page.getByLabel('导出后自动质检').isChecked())
  await press('加入后台队列')
  await page.locator('dialog').waitFor({ state: 'detached' })
  await press('导出队列')
  await wait(() => {
    const job = document.querySelector('.queue-list [data-queue-id]')
    if (job?.dataset.status === 'failed') throw Error(job.innerText)
    return job?.dataset.status === 'done'
  })
  await press('查看质检')
  await wait(() =>
    document.querySelector('.qc-files [data-state="done"]')?.textContent.includes('001-检查样片'),
  )
  await button('确认为刻意黑场').waitFor()
  await button('本次导出 1').waitFor()
  assert.equal(await page.locator('.qc-files button').count(), 1)
  await press('查看所有任务')
  await button('全部 3').waitFor()
  await press('待复核 2')
  assert.equal(await page.locator('.qc-files button').count(), 2)
  await press('清除已结束')
  await page.getByText('暂无待复核的成片').waitFor()
  assert.deepEqual(await readFile(output), original)
  assert.deepEqual(errors, [])
  console.log(
    'Quality passed · missing media and refresh, immediate and queued batch scan, issue seek, deliberate intervals, filter and file preservation',
  )
} finally {
  if (app) await app.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
}
