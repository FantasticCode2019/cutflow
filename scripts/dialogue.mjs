import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-dialogue-'))
const joinFile = (name) => join(dir, name)
const source = joinFile('分轨采访.mp4')
const ffmpeg = (args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args], {
    maxBuffer: 4 * 1024 * 1024,
  })
console.log('Dialogue test', dir)
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  'color=c=0x17293b:s=640x360:d=5',
  '-f',
  'lavfi',
  '-i',
  'aevalsrc=0.3*sin(2*PI*440*t)*lt(t\\,2)|0.3*sin(2*PI*550*t)*gte(t\\,2):d=5:s=48000',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  source,
])
await writeFile(
  joinFile('lines.vtt'),
  [
    'WEBVTT',
    '00:00.100 --> 00:01.900\n从哪里出发？',
    '00:02.100 --> 00:03.800\n从这里出发。',
    '00:04.000 --> 00:04.900\n<v 旁白>沿海岸向北。</v>',
  ].join('\n\n'),
)
await writeFile(
  joinFile('en.srt'),
  [
    '1\n00:00:00,100 --> 00:00:01,900\nWhere do we start?',
    '2\n00:00:02,150 --> 00:00:03,850\nFrom here.',
    '3\n00:00:06,000 --> 00:00:07,250\nNorth along the coast.',
  ].join('\n\n'),
)
const fixture = process.env.CUTFLOW_COMMAND_FIXTURE
if (fixture) {
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=0x233042:s=640x360:d=2.5',
    '-i',
    fixture,
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    joinFile('voice.mp4'),
  ])
  await writeFile(joinFile('zh.srt'), '1\n00:00:00,000 --> 00:00:02,400\n请帮我删除开头两秒。\n')
}
const executablePath = process.env.CUTFLOW_APP
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^CUTFLOW_(ASR|LLM|WHISPER)_/.test(key)) delete env[key]
const app = await electron.launch({
  executablePath,
  env,
  timeout: 30000,
  args: ['--user-data-dir=' + joinFile('profile'), ...(executablePath ? [] : [resolve('.')])],
})
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(18000)
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = (name) => button(name).click()
const shot = (name) => page.screenshot({ path: joinFile(name + '.png'), scale: 'css' })
try {
  await page.evaluate(() => (window.confirm = () => true))
  await app.evaluate(
    ({ dialog, BrowserWindow }, { dir, source }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1060, 700)
      const scripts = ['lines.vtt', 'en.srt', 'zh.srt']
      const videos = [source, dir + '/voice.mp4']
      dialog.showOpenDialog = async (_, opts) => {
        const extensions = opts.filters[0].extensions
        return {
          filePaths: [
            extensions.includes('cutflow')
              ? dir + '/edit.cutflow'
              : extensions.includes('vtt')
                ? dir + '/' + scripts.shift()
                : videos.shift(),
          ],
        }
      }
      dialog.showSaveDialog = async (_, opts) => ({
        filePath: dir + '/edit.' + opts.defaultPath.split('.').at(-1),
      })
    },
    { dir, source },
  )
  const verifyFit = async () => {
    const layout = await page.locator('.transcript').evaluate((el) => {
      const footer = el.querySelector('.line-footer')
      const tools = el.querySelector('.transcript-tools')
      const top = el.querySelector('.lines')
      return {
        height: top.clientHeight,
        spill: footer.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom,
        overflow: tools.scrollWidth - tools.clientWidth,
        viewport: [innerWidth, innerHeight],
      }
    })
    assert.ok(
      layout.spill <= 1 && layout.height > 40 && layout.overflow <= 1,
      'All transcript controls and a line should fit ' + JSON.stringify(layout),
    )
  }
  const lines = page.locator('.line')
  const labels = page.locator('.line-text small b')
  await click('导入素材')
  await page.locator('.asset').first().waitFor()
  await click('逐字稿')
  await click('导入 SRT / VTT')
  await lines.nth(2).waitFor()
  assert.deepEqual(await labels.allTextContents(), ['旁白'])
  await click('说话人')
  await click('按左右声道区分')
  await page.getByText('新标注 2 句', { exact: false }).waitFor()
  await page.getByTitle('更名或合并 · 左声道').click()
  await page.getByLabel('说话人名称').fill('主持人')
  await click('标注')
  await click('应用标注')
  assert.deepEqual(await labels.allTextContents(), ['主持人', '右声道', '旁白'])
  await lines.nth(1).getByRole('checkbox').check()
  await click('说话人')
  await page.getByLabel('说话人名称').fill('嘉宾')
  await click('标注')
  await click('应用标注')
  await verifyFit()
  const select = page.getByLabel('筛选说话人')
  await select.selectOption({ label: '嘉宾' })
  assert.equal(await lines.count(), 1)
  await click('全选')
  await click('仅保留')
  assert.match(await page.locator('.times').innerText(), /01\.70/)
  await click('撤销 ⌘/Ctrl Z')
  await select.selectOption({ label: '全部' })
  await click('双语字幕')
  await click('导入译文 SRT / VTT')
  await page.getByText('未匹配译文 1 / 1').waitFor()
  assert.equal(await page.getByLabel('第 1 句译文').inputValue(), 'Where do we start?')
  await click('下一处缺译')
  await click('追加到第 3 句')
  await page.getByLabel('第 2 句译文').fill('Right here.')
  await page.getByLabel('字幕排版', { exact: true }).selectOption('translation-first')
  await shot('bilingual')
  await click('应用字幕')
  await click('撤销 ⌘/Ctrl Z')
  await click('双语字幕')
  assert.equal(await page.getByLabel('第 2 句译文').inputValue(), '')
  await click('取消')
  await click('重做 ⌘/Ctrl ⇧ Z')
  await lines.first().locator('.line-text').click()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const edit = JSON.parse(await readFile(joinFile('edit.cutflow'), 'utf8'))
  assert.deepEqual(
    edit.transcript.map((c) => c.speaker),
    ['主持人', '嘉宾', '旁白'],
  )
  assert.equal(edit.transcript[1].text, '从这里出发。')
  assert.equal(edit.operations[1].text, 'Right here.\n从这里出发。')
  await click('新建工程')
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.asset').first().waitFor()
  await click('逐字稿')
  await lines.nth(2).waitFor()
  assert.deepEqual(await labels.allTextContents(), ['主持人', '嘉宾', '旁白'])
  await click('双语字幕')
  assert.equal(await page.getByLabel('第 3 句译文').inputValue(), 'North along the coast.')
  await click('取消')
  await click('导出成片 SRT')
  await page.getByText('已导出成片字幕').waitFor()
  const srt = await readFile(joinFile('edit.srt'), 'utf8')
  assert.match(srt, /Where do we start\?\n从哪里出发？/)
  assert.match(srt, /North along the coast\.\n沿海岸向北。/)
  assert.doesNotMatch(srt, /主持人|嘉宾|旁白/)
  await click('关闭提示')
  await lines.first().locator('.line-text').click()
  await page.waitForTimeout(300)
  await shot('interview')
  await click('导出')
  await page.getByLabel('画面尺寸').selectOption('720')
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor({ timeout: 120000 })
  const frame = ffmpeg([
    '-ss',
    '1',
    '-i',
    joinFile('edit.mp4'),
    '-frames:v',
    '1',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    '-',
  ])
  assert.equal(frame.length, 1280 * 720)
  for (const y of [546, 603]) {
    const count = frame.subarray(y * 1280, (y + 52) * 1280).filter((n) => n > 190).length
    assert.ok(count > 70, 'Missing a subtitle line at y=' + y)
  }
  if (fixture) {
    await click('新建工程')
    await click('导入素材')
    await page.locator('.asset').first().waitFor()
    await click('逐字稿')
    await click('导入 SRT / VTT')
    await click('双语字幕')
    await click('原声译英')
    const field = page.getByLabel('第 1 句译文')
    await page.waitForFunction(
      () => /[a-z]{3,}/i.test(document.querySelector('.translation-rows textarea')?.value),
      null,
      { timeout: 30000 },
    )
    console.log('English translation', await field.inputValue())
    await click('应用字幕')
  }
  assert.deepEqual(errors, [])
  console.log(
    'Stereo labelling, manual assignment, filtered cuts, original text, bilingual SRT, save/reopen and two rendered pixel rows passed',
  )
} catch (e) {
  console.error((await page.locator('body').innerText()).slice(-950))
  await shot('error')
  throw e
} finally {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
}
