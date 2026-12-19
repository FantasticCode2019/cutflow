import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { resolveMediaBinary } from '../src/desktop/binaries'

const platform = `${process.platform}-${process.arch}`
const suffix = process.platform === 'win32' ? '.exe' : ''
const root = resolve(import.meta.dirname, '..')
const bundled = join(root, 'bin', platform)

for (const name of ['ffmpeg', 'ffprobe'] as const) {
  test(`${name} prefers overrides, platform resources, legacy resources, then system tools`, async (t) => {
    const key = `CUTFLOW_${name.toUpperCase()}`
    const previous = process.env[key]
    const resources = await mkdtemp(join(tmpdir(), 'cutflow resources-'))
    t.after(async () => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
      await rm(resources, { recursive: true, force: true })
    })
    delete process.env[key]
    const file = name + suffix
    const system =
      process.platform === 'darwin'
        ? ['/opt/homebrew/bin', '/usr/local/bin']
            .map((dir) => join(dir, file))
            .find((path) => existsSync(path))
        : undefined
    assert.equal(resolveMediaBinary(name, resources), system ?? file)
    const legacy = join(resources, 'bin', file)
    const current = join(resources, 'bin', platform, file)
    await mkdir(join(resources, 'bin', platform), { recursive: true })
    await writeFile(legacy, '')
    assert.equal(resolveMediaBinary(name, resources), legacy)
    await writeFile(current, '')
    assert.equal(resolveMediaBinary(name, resources), current)
    process.env[key] = join(resources, 'custom tools', file)
    assert.equal(resolveMediaBinary(name, resources), process.env[key])
  })
}

test('installer rejects a corrupt cached archive before touching an existing runtime', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow setup-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const script = join(dir, 'scripts', 'setup-ffmpeg.mjs')
  const cache = join(dir, '.tools', 'ffmpeg')
  const dest = join(dir, 'bin', 'win32-x64')
  for (const path of [join(dir, 'scripts'), cache, dest]) await mkdir(path, { recursive: true })
  await copyFile(join(root, 'scripts', 'setup-ffmpeg.mjs'), script)
  const archive = (await readFile(script, 'utf8')).match(/ffmpeg-[\w.-]+\.zip/)?.[0]
  assert.ok(archive)
  await writeFile(join(cache, archive), 'corrupt')
  await writeFile(join(dest, 'ffmpeg.exe'), 'previous')
  assert.throws(() => execFileSync(process.execPath, [script, 'win32-x64'], { stdio: 'pipe' }), /SHA-256/)
  assert.equal(await readFile(join(dest, 'ffmpeg.exe'), 'utf8'), 'previous')
})

// Inspect both build manifests on a cross-packaging host, even when only one can execute.
for (const target of ['darwin-arm64', 'win32-x64']) {
  const report = join(root, 'bin', target, 'FFmpeg-BUILDINFO.txt')
  if (!existsSync(report)) continue
  test(`${target} build lists the required filters and encoders`, async () => {
    const manifest = await readFile(report, 'utf8')
    const check = (section: string, names: string[]) => {
      const list = manifest.split(`Enabled ${section}:`)[1]?.split('Enabled ')[0].split(/\s+/)
      for (const name of names) assert.ok(list?.includes(name), `Missing ${name} in ${section}`)
    }
    check('filters', ['drawtext', 'subtitles', 'ass', 'vidstabdetect', 'vidstabtransform', 'zscale'])
    check('encoders', ['hap', 'libvorbis', 'libx264', 'libx265', 'aac'])
  })
}

// Never let a PATH installation mask an incomplete release runtime.
test('bundled FFmpeg processes subtitles, stabilization, scaling and all required encoders', async (t) => {
  const ffmpeg = join(bundled, 'ffmpeg' + suffix)
  const ffprobe = join(bundled, 'ffprobe' + suffix)
  if (!existsSync(ffmpeg) && !existsSync(ffprobe) && !process.env.CUTFLOW_TEST_RUNTIME) {
    return t.skip('Run node scripts/setup-ffmpeg.mjs to install the native runtime')
  }
  const cwd = await mkdtemp(join(tmpdir(), 'cutflow media-'))
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }))
  const run = (program: string, ...args: string[]) =>
    execFileSync(program, ['-hide_banner', '-loglevel', 'error', ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
    })
  const codecs = (file: string): string[] => {
    const output = run(ffprobe, '-show_entries', 'stream=codec_name', '-of', 'json', file)
    return JSON.parse(output).streams.map((s: { codec_name: string }) => s.codec_name)
  }
  const font =
    process.platform === 'win32'
      ? join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'arial.ttf')
      : '/System/Library/Fonts/Supplemental/Arial.ttf'
  await copyFile(font, join(cwd, 'font.ttf'))
  await writeFile(join(cwd, 'text.srt'), '1\n00:00:00,000 --> 00:00:00,800\nTest\n')
  run(ffmpeg, '-i', 'text.srt', 'text.ass')
  const filters = [
    'drawtext=fontfile=font.ttf:text=Cutflow',
    'subtitles=text.srt',
    'ass=text.ass',
    'zscale=w=256:h=144',
    'vidstabdetect=result=motion.trf',
  ].join(',')
  run(
    ffmpeg,
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x180:r=12:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=duration=1',
    '-vf',
    filters,
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    'normal.mp4',
  )
  assert.deepEqual(codecs('normal.mp4'), ['h264', 'aac'])
  run(
    ffmpeg,
    '-i',
    'normal.mp4',
    '-vf',
    'vidstabtransform=input=motion.trf,format=rgba',
    '-an',
    '-c:v',
    'hap',
    'stabilized.mov',
    '-vn',
    '-c:a',
    'libvorbis',
    'audio.ogg',
  )
  assert.deepEqual(codecs('stabilized.mov'), ['hap'])
  assert.deepEqual(codecs('audio.ogg'), ['vorbis'])
})
