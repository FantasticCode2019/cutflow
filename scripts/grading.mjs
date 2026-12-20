// Sample real FFmpeg frames, then round-trip a batch grade through the desktop and CLI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = await mkdtemp(join(tmpdir(), 'cutflow-专业调色-'))
const file = join(root, '原版.cutflow'),
  copy = join(root, '采纳.cutflow')
const config = join(root, 'cutflow.env')
const build = resolve(process.env.CUTFLOW_TEST_APP_DIR || '.')
const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CUTFLOW_')))
function run(...args) {
  const output = execFileSync(
    cli ? resolve(cli) : process.execPath,
    [...(cli ? [] : [join(build, 'dist/cli.cjs')]), ...args, '--config', config, '--json'],
    { env, cwd: root, encoding: 'utf8', timeout: 30000 },
  )
  return JSON.parse(output).result
}
const shots = process.env.CUTFLOW_GRADE_SHOT
let app, page
const errors = []
try {
  await writeFile(config, 'CUTFLOW_LLM_MODE=off\nCUTFLOW_ASR_MODE=off\n')
  run('create', file, ...['veo_sea', 'veo_rain', 'real_city'].map((s) => resolve('samples/' + s + '.mp4')))
  const original = await readFile(file, 'utf8')
  app = await electron.launch({
    executablePath,
    env,
    args: ['--mute-audio', '--user-data-dir=' + root, ...(executablePath ? [] : [build])],
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => errors.push(String(e)))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { file, copy, show }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1280, 800)
      win.webContents.setBackgroundThrottling(false)
      if (!show) win.hide()
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      dialog.showOpenDialog = async () => ({ filePaths: [file] })
      dialog.showSaveDialog = async () => ({ filePath: copy })
      dialog.showMessageBoxSync = () => 1
    },
    { file, copy, show: !!shots },
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const ready = () => page.locator('.grade-stage[data-ready=true]').waitFor()
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: shots + '-' + name + '.png' })
  }
  const field = (key) => page.locator('.grade-controls input[type=number][data-field=' + key + ']')
  const measure = () =>
    page.locator('.grade-stage>canvas').evaluate((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      let red = 0
      for (let i = 0; i < d.length; i += 4) red += d[i]
      return red
    })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.clip').first().waitFor()
  await click('专业调色')
  await ready()
  await page.locator('.grade-scopes[data-ready=true]').waitFor()
  const base = await measure()
  assert.ok(base > 0)
  // Catch the immediate CPU result before the debounced FFmpeg sample.
  await page.evaluate(() => {
    const stage = document.querySelector('.grade-stage')
    const observer = new MutationObserver(() => {
      if (stage.dataset.draft === 'true') {
        const c = stage.querySelector('canvas')
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
        let red = 0
        for (let i = 0; i < d.length; i += 4) red += d[i]
        stage.dataset.firstRed = String(red)
        observer.disconnect()
      }
    })
    observer.observe(stage, { attributes: true, attributeFilter: ['data-draft'] })
  })
  await field('temperature').fill('70')
  await ready()
  const final = await measure()
  const quick = Number(await page.locator('.grade-stage').getAttribute('data-first-red'))
  assert.notEqual(final, base)
  assert.notEqual(quick, base)
  assert.ok(Math.abs(quick - final) < 0.05 * final)
  await shot('main')
  await click('旁路')
  assert.equal(await measure(), base)
  await click('参考镜头')
  await ready()
  await page.getByLabel('参考帧', { exact: true }).press('ArrowRight')
  await ready()
  await click('匹配参考镜头')
  await page.locator('.grade-stage[data-mode=划像对比]').waitFor()
  await page.getByLabel('对比位置').press('ArrowRight')
  await click('曲线')
  await field('master50').fill('61')
  await ready()
  await shot('curves')
  await click('HSL')
  await click('蓝色')
  await field('blueHue').fill('-18')
  await ready()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 640))
  await page.waitForFunction(() => innerWidth <= 1060)
  await shot('compact')
  assert.ok(
    await page
      .locator('dialog[open]')
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
  )
  await click('选择应用片段')
  await page.locator('.grade-choices input').nth(2).check()
  await shot('batch')
  await click('应用到 2 个片段')
  const cues = page.locator('.cue.effect-effect')
  await cues.nth(1).waitFor()
  await click('撤销 ⌘/Ctrl Z')
  await cues.first().waitFor({ state: 'detached' })
  await click('重做 ⌘/Ctrl ⇧ Z')
  await cues.nth(1).waitFor()
  await cues.first().dblclick()
  await click('曲线')
  assert.equal(await field('master50').inputValue(), '61')
  await field('master50').fill('54')
  await click('保存调色')
  await page.locator('.grade-studio').waitFor({ state: 'detached' })
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = run('info', copy, '--full')
  assert.equal(saved.undo, 2)
  const data = JSON.parse(await readFile(copy, 'utf8'))
  assert.equal(data.version, 11)
  assert.equal(data.operations.length, 2)
  assert.deepEqual(
    data.operations.map((o) => [o.effect, o.params.master50, o.params.blueHue]),
    [
      ['grade', 54, -18],
      ['grade', 61, -18],
    ],
  )
  assert.equal(await readFile(file, 'utf8'), original)
  const result = run('creative', copy, 'grade', '--params', JSON.stringify({ reference: 1, clips: [2, 3] }))
  assert.equal(result.params.grades.length, 2)
  const matched = join(root, '镜头匹配.cutflow')
  run('creative', copy, 'grade', '--params', JSON.stringify(result.params), '--apply', '--out', matched)
  assert.equal(run('info', matched, '--full').steps.length, 3)
  assert.deepEqual(errors, [])
  console.log(
    'Grade passed · FFmpeg scopes, bypass, matching, curves, HSL, batch, undo, redo, save and CLI review',
  )
} catch (e) {
  console.error(
    errors,
    await page
      ?.locator('body')
      .innerText()
      .then((s) => s.slice(-500))
      .catch(() => null),
  )
  if (shots) await page?.screenshot({ path: shots + '-error.png' }).catch(() => {})
  throw e
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
