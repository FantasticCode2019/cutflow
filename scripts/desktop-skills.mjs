// Exercise the packaged app through its UI, including native dialogs stubbed
// to a private directory. The media and project files themselves are real.
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const dir = await mkdtemp(join(tmpdir(), 'cutflow-工具 验收-'))
const executablePath = process.env.CUTFLOW_APP
const ff = (...args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', '-xerror', ...args])
const source = join(dir, '原片.mp4'),
  other = join(dir, '第二路.mp4'),
  file = join(dir, '素材.cutflow')
const images = [join(dir, '图10.png'), join(dir, '图2.png')]
let app
try {
  for (const [i, path] of [source, other].entries()) {
    ff(
      '-f',
      'lavfi',
      '-i',
      'color=' + (i ? 'red' : 'white') + ':s=128x72:d=2:r=30',
      '-f',
      'lavfi',
      '-i',
      'sine=d=2',
      '-vf',
      'pad=160:96:16:12',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-c:a',
      'aac',
      path,
    )
    ff('-i', path, '-frames:v', '1', '-update', '1', images[i])
  }
  const original = await readFile(source)
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      revision: 0,
      name: '验证工具',
      assets: [
        { id: 'a', path: source },
        { id: 'b', path: other },
      ],
      sequence: ['a'],
      ratio: '16:9',
      operations: [],
    }),
  )
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'session'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(15000)
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await app.evaluate(
    ({ BrowserWindow, dialog }, { file, dir, images }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1340, 836)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      dialog.showMessageBoxSync = () => 1
      dialog.showOpenDialog = async (_, opt) => ({
        canceled: false,
        filePaths: opt.properties.includes('openDirectory')
          ? [dir]
          : opt.properties.includes('multiSelections')
            ? images
            : [file],
      })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    },
    { file, dir, images },
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const clips = page.locator('.video-lane .clip')
  const menu = page.locator('.skill-panel')
  const open = async () => {
    await page.getByTitle('FFmpeg 工具', { exact: true }).click()
    await menu.waitFor()
  }
  const select = async (tool) => {
    await menu.locator('[data-tool="' + tool + '"]').click()
  }
  const check = async (tool, values = {}) => {
    await select(tool)
    for (const [k, v] of Object.entries(values)) {
      const el = menu.locator('[name="' + k + '"]')
      if (await el.evaluate((el) => el.tagName === 'SELECT')) await el.selectOption(v)
      else await el.fill(String(v))
    }
    await menu.locator('footer .primary').click()
    const msg = menu.locator('.skill-result,.error')
    await msg.waitFor()
    const text = await msg.innerText()
    assert.equal(await menu.locator('.error').count(), 0, tool + ' ' + text)
    if (await menu.locator('.skill-result video').count())
      await page.waitForFunction(() => document.querySelector('.skill-result video')?.readyState >= 1)
    console.log('Passed', tool)
    return text
  }
  await click('打开工程 ⌘/Ctrl O')
  await clips.first().waitFor()
  const ruler = page.locator('.ruler')
  const box = await ruler.boundingBox()
  await ruler.click({ position: { x: box.width / 2, y: 8 }, modifiers: ['Alt'] })
  const prompt = page.locator('.composer textarea')
  await prompt.fill('定格 1.5 秒')
  await prompt.press('Enter')
  await menu.waitFor()
  assert.equal(await menu.locator('[data-tool]').count(), 42)
  assert.equal(await menu.locator('[name=hold]').inputValue(), '1.5')
  assert(Math.abs(Number(await menu.locator('[name=at]').inputValue()) - 1) < 0.05)
  await menu.getByLabel('结果位置').selectOption('append')
  await check('freeze')
  await click('关闭面板')
  await clips.nth(1).waitFor()
  await click('撤销 ⌘/Ctrl Z')
  await clips.nth(1).waitFor({ state: 'detached' })
  await open()
  await check('cropdetect')
  await click('使用建议矩形裁切')
  assert.equal(await menu.locator('[name=width]').inputValue(), '128')
  assert.equal(await menu.locator('[name=height]').inputValue(), '72')
  const rect = menu.locator('.crop-source span')
  const outline = await rect.boundingBox()
  const poster = await menu.locator('.crop-source img').boundingBox()
  assert(Math.abs(outline.x - poster.x - poster.width * 0.1) < 1)
  assert.equal(await rect.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
  if (process.env.CUTFLOW_SKILLS_SHOT)
    await page.screenshot({ path: process.env.CUTFLOW_SKILLS_SHOT, scale: 'css' })
  await click('预览单帧')
  const preview = menu.getByAltText('效果单帧预览')
  await preview.waitFor()
  await preview.evaluate((img) => img.decode())
  assert.equal(await preview.evaluate((img) => img.naturalWidth), 640)
  await menu.getByLabel('结果位置').selectOption('replace')
  await check('crop')
  assert.equal(await menu.getByLabel('结果位置').inputValue(), 'library')
  assert.equal(await menu.getByLabel('结果位置').locator('option[value=replace]').count(), 0)
  await check('cut', { start: 0.2, end: 1.5 })
  for (const name of ['reverse', 'pad', 'deinterlace', 'straighten', 'loop', 'proxy', 'look'])
    await check(name)
  await check('fit', { width: 96, height: 160 })
  await check('sphere', { width: 160, height: 96 })
  await check('grid', { cellWidth: 160, cellHeight: 96 })
  await check('sequence', { fps: 2 })
  await select('background')
  const initialFiles = (await readdir(dir)).sort()
  await menu.locator('[name=duration]').fill('300')
  await menu.locator('footer .primary').click()
  for (let i = 0; i < 100 && !(await readdir(dir)).some((name) => name.startsWith('.cutflow-skill-')); i++)
    await new Promise((resolve) => setTimeout(resolve, 25))
  assert((await readdir(dir)).some((name) => name.startsWith('.cutflow-skill-')))
  await click('取消任务')
  await menu.getByText('已取消任务。', { exact: true }).waitFor()
  assert.deepEqual((await readdir(dir)).sort(), initialFiles)
  await check('background', { mode: 'gradient', width: 160, height: 96, duration: 1 })
  await check('metadata', { title: '测试', chapters: '0:00 开场\n0:01 第二章' })
  for (const name of ['report', 'probe', 'check', 'loudness']) await check(name)
  assert.match(await check('verify'), /0 项失败/)
  await click('关闭面板')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(doc.assets.length, 17)
  assert.equal(doc.sequence.length, 1)
  await click('新建工程')
  await clips.first().waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await clips.first().waitFor()
  await open()
  assert.equal(await menu.getByLabel('原始素材').locator('option').count(), 16)
  const effects = {
    join: '交叠转场',
    overlay: '画中画',
    graphics: '动态图形',
    color: '基础调色',
    denoise: '视频降噪',
    stabilize: '镜头防抖',
    redact: '马赛克',
    audio: '人声增强',
    multicam: '多机位切换',
    sync: '多机位切换',
  }
  const dialogs = {
    speedramp: '变速',
    caption: '字幕',
    broll: '补充画面',
    scenes: '场景检索',
    export: '导出视频',
    waveform: '导出视频',
    batch: '导出视频',
    render: '导出视频',
  }
  for (const name of [...Object.keys(effects), ...Object.keys(dialogs)]) {
    await select(name)
    await click('打开编辑工具')
    const modal = page.locator('dialog[open]')
    await modal
      .getByRole('heading', { name: dialogs[name] ?? '添加效果', exact: true })
      .first()
      .waitFor()
    if (effects[name])
      assert.equal(await modal.locator('.fx-studio [aria-pressed=true]').first().innerText(), effects[name])
    if (name === 'render') await page.locator('.recipe-review').waitFor()
    if (name === 'waveform') assert.equal(await page.getByLabel('平台模板').inputValue(), 'audiogram')
    if (name === 'batch') assert.equal(await page.getByLabel('导出内容').inputValue(), 'batch')
    await page.keyboard.press('Escape')
    await modal.waitFor({ state: 'detached' })
    console.log('Opened', name)
    await open()
  }
  await select('silence')
  await click('开始检测静音')
  await page.getByText('没有找到需要移除的静音段', { exact: true }).waitFor()
  await open()
  await select('insert')
  await click('打开编辑工具')
  await clips.nth(2).waitFor()
  const files = await readdir(dir)
  assert(!files.some((f) => f.startsWith('.cutflow-')))
  assert.equal(files.filter((f) => f.endsWith('.html')).length, 1)
  for (const name of files.filter((f) => f.endsWith('.mp4'))) ff('-i', join(dir, name), '-f', 'null', '-')
  assert.deepEqual(await readFile(source), original)
  assert.deepEqual(errors, [])
  console.log(
    '22 tool runs, 20 editor routes, cancellation, frame preview, instance replacement, undo, project save/reopen, decoded outputs and source preservation passed',
  )
} finally {
  await app?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
