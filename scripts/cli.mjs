// End-to-end contract from a caller's working directory. Do not import the
// editor or CLI modules: both the package launcher and Node bundle must work.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const launcher = process.env.CUTFLOW_CLI && resolve(process.env.CUTFLOW_CLI)
const binary = join(
  root,
  'bin',
  process.platform + '-' + process.arch,
  process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe',
)
const probe = process.env.CUTFLOW_FFPROBE || (existsSync(binary) ? binary : 'ffprobe')
const cwd = await mkdtemp(join(tmpdir(), 'cutflow CLI 验收-'))
const home = join(cwd, 'profile')
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CUTFLOW_|ELECTRON_|NODE_OPTIONS$)/i.test(k)),
  ),
  HOME: home,
  USERPROFILE: home,
  APPDATA: home,
  LOCALAPPDATA: home,
  XDG_CONFIG_HOME: home,
}
const project = '剪辑 示例.cutflow'
const movie = '片段 01.mp4'
const source = join('素材', movie)
const read = (path) => readFile(join(cwd, path))
const info = (file = project) => call(['info', file, '--full'])

function call(args, { stdin, fail = false } = {}) {
  const flags = [...args, '--json']
  const child = spawnSync(
    launcher || process.execPath,
    launcher ? flags : [join(root, 'dist', 'cli.cjs'), ...flags],
    {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 4 * 1024 ** 2,
      input: stdin === undefined ? undefined : JSON.stringify(stdin),
    },
  )
  if (child.error) throw child.error
  const details = [args.join(' '), child.stdout, child.stderr].join('\n').slice(0, 2400)
  assert.equal(child.signal, null, details)
  assert.equal(child.status === 0, !fail, details)
  // Parsing all stdout catches accidental banners and progress mixed in.
  let reply
  try {
    reply = JSON.parse(child.stdout)
  } catch {
    assert.fail(details)
  }
  assert.equal(reply.ok, !fail, details)
  if (fail) {
    assert.equal(typeof reply.error.code, 'string', details)
    assert(reply.error.message?.trim(), details)
    return reply.error
  }
  assert.equal(reply.command, args[0], details)
  assert(Object.hasOwn(reply, 'result'), details)
  return reply.result
}

function checkMovie(file, seconds) {
  const data = JSON.parse(
    execFileSync(
      probe,
      ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file],
      { cwd, env, encoding: 'utf8', timeout: 30000 },
    ),
  )
  const video = data.streams.find((stream) => stream.codec_type === 'video')
  assert.equal(video?.height, 720)
  assert.equal(video.width, 1280)
  assert(data.streams.some((stream) => stream.codec_type === 'audio'))
  assert(Math.abs(Number(data.format.duration) - seconds) < 0.05, file + ' duration ' + data.format.duration)
}

try {
  await mkdir(home)
  await mkdir(join(cwd, '素材'))
  await copyFile(join(root, 'samples', 'veo_sea.mp4'), join(cwd, source))
  const original = await read(source)
  const health = call(['doctor'])
  assert.match(health.ffmpeg, /ffmpeg/i)
  assert.match(health.ffprobe, /ffprobe/i)
  call(['create', project, source])
  const start = info()
  assert(start.duration >= 5)
  assert.deepEqual(start.steps, [])
  const snapshot = await read(project)
  assert.equal(
    call(['edit', project, '--command', '剪掉开头 1 秒', '-o', './' + project], { fail: true }).code,
    'CONFLICT',
  )
  assert.deepEqual(await read(project), snapshot)
  const steps = [
    { kind: 'cut', start: 0, end: 1 },
    { kind: 'speed', start: 1, end: 3, value: 2 },
    { kind: 'caption', start: 1, end: 3, text: '你好，Cutflow' },
  ]
  call(['edit', project, '--steps', JSON.stringify(steps), '--dry-run'])
  assert.deepEqual(await read(project), snapshot)
  call(['edit', project, '--steps', '-'], {
    stdin: [...steps, { kind: 'cut', start: 3, end: 2 }],
    fail: true,
  })
  assert.deepEqual(await read(project), snapshot)
  call(['edit', project, '--steps', '-'], { stdin: steps })
  const edited = info()
  assert.equal(edited.revision, start.revision + 1)
  assert.equal(edited.duration, start.duration - 2)
  assert.equal(edited.steps.length, steps.length)
  assert.equal(edited.timeline.captions[0].text, steps[2].text)
  assert.equal(edited.timeline.captions[0].start, 0)
  assert.equal(edited.timeline.captions[0].end, 1)
  const output = '成片 选区.mp4'
  const exportArgs = ['export', project, '-o', output, '--height', '720', '--start', '0', '--end', '1']
  call(exportArgs)
  checkMovie(output, 1)
  const exported = await read(output)
  assert.equal(call(exportArgs, { fail: true }).code, 'CONFLICT')
  assert.deepEqual(await read(output), exported)
  call(['undo', project])
  const restored = info()
  assert.equal(restored.revision, edited.revision + 1)
  assert.deepEqual(restored.steps, start.steps)
  assert.equal(restored.duration, start.duration)

  // A second writer or an old automation must not silently edit a newer revision.
  assert.equal(
    call(['edit', project, '--if-revision', String(start.revision), '--command', '剪掉开头 1 秒'], {
      fail: true,
    }).code,
    'CONFLICT',
  )
  assert.equal(info().assets[0].id, start.assets[0].id)
  assert.equal(call(['plan', project, '--prompt', '降低音量'], { fail: true }).code, 'REMOTE_DENIED')
  assert.equal(call(['mcp', 'list'], { fail: true }).code, 'REMOTE_DENIED')
  const version = await read(project)
  const suggestion = call(['creative', project, 'animation', '--params', '-'], {
    stdin: { layers: [{ start: 0, end: 1, text: '片头', style: 'chapter' }] },
  })
  assert.equal(suggestion.applied, false)
  assert.deepEqual(await read(project), version)
  call(
    [
      'creative',
      project,
      'animation',
      '--params',
      '-',
      '--apply',
      '--if-revision',
      String(suggestion.revision),
      '-o',
      'with title.cutflow',
    ],
    { stdin: suggestion.params },
  )
  assert.equal(info('with title.cutflow').steps[0].effect, 'graphic')
  assert.deepEqual(await read(project), version)
  call(['settings', project, '--locks', 'video'])
  call(['edit', project, '--command', '剪掉开头 1 秒'], { fail: true })
  assert.equal(info().duration, restored.duration)
  call(['settings', project, '--locks', 'none'])
  call(['edit', project, '--command', '剪掉开头 1 秒'])
  assert.equal(info().duration, restored.duration - 1)
  await writeFile(join(cwd, 'source.srt'), '1\n00:00:01,000 --> 00:00:02,500\n测试\n')
  call(['import-srt', project, 'source.srt'])
  call(['srt', project, '-o', 'movie.srt'])
  assert.match(String(await read('movie.srt')), /00:00:00,000 --> 00:00:01,500/)
  const portable = call(['package', project, '-o', '.', '--scope', 'current'])
  const packed = info(portable.file)
  assert.equal(packed.duration, restored.duration - 1)
  assert.match(packed.assets[0].path, /media[\\/]0001\.mp4$/)
  assert.ok(call(['tools']).probe)
  assert.ok(call(['tool', 'probe', source]))
  const job = {
    inputs: [{ path: movie, in: 0, out: 3 }],
    steps: [{ kind: 'caption', start: 0, end: 2, text: '你好' }],
    project: '分镜.cutflow',
    output: '分镜.mp4',
    export: { height: 720 },
  }
  const recipe = join('素材', '任务.json')
  await writeFile(join(cwd, recipe), JSON.stringify(job))
  call(['run', recipe])
  checkMovie(join('素材', job.output), 3)
  assert.equal(info(join('素材', job.project)).timeline.captions[0].text, '你好')
  assert(!existsSync(join(cwd, job.project)))
  assert(!existsSync(join(cwd, job.output)))

  // File jobs resolve paths at the recipe. Stdin jobs resolve at cwd.
  const piped = { ...job, inputs: [{ path: source, in: 1, out: 3 }] }
  const prior = await readdir(cwd)
  call(['run', '-'], { stdin: { ...piped, steps: [{ kind: 'cut', start: 0, end: 99 }] }, fail: true })
  assert.deepEqual(await readdir(cwd), prior)
  call(['run', '-'], { stdin: piped })
  assert.equal(info(job.project).duration, 2)
  checkMovie(job.output, 2)
  assert.deepEqual(await read(source), original)
  for (const path of [cwd, join(cwd, '素材')])
    assert(!(await readdir(path)).some((name) => name.startsWith('.cutflow-') || name.endsWith('.cli.lock')))
  console.log(
    'CLI passed · JSON, dry run, editing and undo, selection export, file and stdin jobs, failure safety and real A/V durations.',
  )
} finally {
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
}
