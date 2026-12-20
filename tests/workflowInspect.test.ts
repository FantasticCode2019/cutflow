import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse, schema } from '../src/cli/args'
import { CliError, Outputs } from '../src/cli/io'
import { jobsCommand } from '../src/cli/jobs'
import { addInputs } from '../src/cli/projects'
import { blank } from '../src/core/document'
import { expandJobs } from '../src/desktop/folderExpansion'
import { run } from '../src/desktop/media/runtime'
import { projectText } from '../src/desktop/projectStore'

const verify = ['--dry-run', '--verify-edits']
const sea = resolve('samples/veo_sea.mp4')
const city = resolve('samples/real_city.mp4')
const cut = { kind: 'cut', start: 1, end: 2 }

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-流程校验-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, '流程.json')
  const progress: (string | number)[] = []
  const ctrl = new AbortController()
  const { signal } = ctrl
  async function cli(manifest: unknown, flags = verify) {
    await writeFile(file, JSON.stringify(manifest))
    const a = parse(['workflow', 'run', file, ...flags, '--json'])
    if (!a.args) throw Error('missing command')
    const out = new Outputs(signal)
    try {
      const result = await jobsCommand(a, {
        signal,
        out,
        remote: a.flag('allow-remote'),
        dry: a.flag('dry-run'),
        progress: (v) => progress.push(v),
      })
      assert.deepEqual(await out.commit(), [])
      return result
    } finally {
      await out.clean()
    }
  }
  return { dir, cli, progress, ctrl }
}

test('folder inspection probes and edits every input, preserves target order and writes nothing', async (t) => {
  const { dir, cli, progress } = await fixture(t)
  const folder = join(dir, '原片')
  const dest = join(dir, '成片')
  await mkdir(folder)
  await mkdir(dest)
  await copyFile(sea, join(folder, 'B 海.mp4'))
  await copyFile(city, join(folder, 'A 城市.mov'))
  await writeFile(join(folder, '说明.txt'), 'ignore')
  const manifest = {
    folder: '原片',
    template: {
      inputs: [{ path: '{file}', in: 0, out: 4 }],
      tasks: [{ task: 'edit', steps: [cut] }],
      steps: [{ kind: 'cut', start: 0, end: 0.5, clock: 'output' }],
      project: '成片/{index}-{name}.cutflow',
      output: '成片/{index}-{name}.mp4',
      export: { start: 0, end: 1 },
      renders: [{ file: '成片/{index}-{name}-竖版.mp4', template: 'shorts' }],
    },
  }
  const checked = ['A 城市.mov', 'B 海.mp4'].map((name, i) => {
    const path = join(dest, '00' + (i + 1) + '-' + name.slice(0, -4))
    return {
      input: join(folder, name),
      duration: 2.5,
      files: [path + '.cutflow', path + '.mp4', path + '-竖版.mp4'],
    }
  })
  const targets = checked.flatMap((row) => row.files)
  assert.deepEqual(await cli(manifest), { dryRun: true, items: 2, targets, checked })
  assert.deepEqual(progress, [0.5, 1])
  assert.deepEqual(await readdir(dest), [])
  assert.deepEqual(await cli(manifest, ['--dry-run']), { dryRun: true, items: 2, targets })
})

test('workflow run - accepts stdin and prints JSON and progress on separate streams', async (t) => {
  const { dir } = await fixture(t)
  const output = join(dir, 'expected.mp4')
  const command = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/cli/main.ts', 'workflow', 'run', '-', ...verify, '--json', '--progress'],
    {
      encoding: 'utf8',
      input: JSON.stringify({
        jobs: [{ inputs: [{ path: 'samples/veo_sea.mp4', out: 3 }], steps: [cut], output }],
      }),
      env: { ...process.env, CUTFLOW_FFMPEG: join(dir, 'never-render') },
      timeout: 30_000,
    },
  )
  assert.equal(command.status, 0, command.stdout + command.stderr)
  assert.deepEqual(JSON.parse(command.stdout), {
    ok: true,
    command: 'workflow',
    result: {
      dryRun: true,
      items: 1,
      targets: [output],
      checked: [{ input: sea, duration: 2, files: [output] }],
    },
  })
  assert.match(command.stderr, /"progress":1\}/)
  assert.deepEqual(await readdir(dir), [])
})

test('a local source project is probed without modifying it or mistaking a library asset for input', async (t) => {
  const { dir, cli, ctrl } = await fixture(t)
  const project = await addInputs(
    blank(),
    [
      { path: city, library: true },
      { path: sea, out: 3 },
    ],
    dir,
    ctrl.signal,
  )
  const source = join(dir, '源.cutflow')
  const destination = join(dir, '另存.cutflow')
  const original = projectText(project)
  await writeFile(source, original)
  const jobs = [{ source: '源.cutflow', project: '另存.cutflow', steps: [cut] }]
  assert.deepEqual(await cli({ jobs }), {
    dryRun: true,
    items: 1,
    targets: [destination],
    checked: [{ input: sea, duration: 2, files: [destination] }],
  })
  assert.equal(await readFile(source, 'utf8'), original)
  assert.deepEqual((await readdir(dir)).sort(), ['流程.json', '源.cutflow'])
})

test('folder expansion stops at the first row beyond the UTF-8 manifest limit', () => {
  const files = Array.from({ length: 500 }, (_, i) => 'clip-' + (i + 1) + '.mp4')
  const template = { name: '片'.repeat(Math.ceil((512 * 1024) / 3)), inputs: ['{file}'] }
  assert.throws(() => expandJobs(template, '.', files), /第 32 项 · clip-32\.mp4 .*16 MB/)
})

test('only local edit tasks are admitted and all rows are checked before any probe or assistant', async (t) => {
  const { cli, dir, progress } = await fixture(t)
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('offline check attempted a request'))
  const first = { inputs: ['missing.mp4'], project: 'first.cutflow' }
  for (const task of ['tts', 'creative', 'transcribe', 'plan', 'unknown']) {
    const row = { inputs: [sea], tasks: [{ task }], output: 'second.mp4' }
    await assert.rejects(cli({ jobs: [first, row] }), /第 2 项 · veo_sea\.mp4 .*仅支持本地 edit/)
  }
  await assert.rejects(cli({}, ['--verify-edits']), /--dry-run/)
  await assert.rejects(cli({}, [...verify, '--allow-remote']), /--allow-remote/)
  await assert.rejects(cli({}, [...verify, '--background']), /--background/)
  assert.throws(() => parse(['run', '-', ...verify]), /不支持 --verify-edits/)
  assert.ok(
    schema()
      .commands.find((c) => c.id === 'workflow')
      ?.options.some((o) => o.name === 'verify-edits' && o.type === 'boolean'),
  )
  assert.deepEqual(progress, [])
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await readdir(dir), ['流程.json'])
})

test('existing, duplicate and aliased outputs fail before any probe and keep conflict codes', async (t) => {
  const { cli, dir, progress } = await fixture(t)
  const existing = join(dir, 'already.mp4')
  await writeFile(existing, 'do not replace')
  const first = { inputs: [city], output: 'new.mp4', steps: [{ kind: 'bad' }] }
  const pair = (output: string) => ({ jobs: [first, { inputs: [sea], output }] })
  await assert.rejects(
    cli(pair(existing)),
    (e) => e instanceof CliError && e.exit === 3 && /第 2 项 · veo_sea\.mp4 .*already\.mp4/.test(e.message),
  )
  await assert.rejects(cli(pair('new.mp4')), /第 2 项 · veo_sea\.mp4 .*输出路径重复/)
  if (process.platform !== 'win32') {
    await symlink(dir, join(dir, 'same'))
    await assert.rejects(cli(pair('same/new.mp4')), /第 2 项 · veo_sea\.mp4 .*输出路径重复/)
  }
  assert.equal(await readFile(existing, 'utf8'), 'do not replace')
  assert.deepEqual(progress, [])
})

test('unknown steps, bad input and output ranges, and empty edits identify the failing row', async (t) => {
  const { dir, cli, progress } = await fixture(t)
  const valid = { inputs: [city], project: 'first.cutflow' }
  const base = { inputs: [{ path: sea, out: 3 }], output: 'second.mp4' }
  const check = (patch: object) => cli({ jobs: [valid, { ...base, ...patch }] })
  await assert.rejects(
    check({ steps: [{ kind: 'no-such-step' }] }),
    /第 2 项 · veo_sea\.mp4 .*第 1 步.*no-such-step/,
  )
  assert.deepEqual(progress, [0.5])
  await assert.rejects(
    check({ tasks: [{ task: 'edit', steps: [{ ...cut, end: 9 }] }] }),
    /第 2 项 · veo_sea\.mp4 .*第 1 步.*end/,
  )
  await assert.rejects(check({ steps: [cut], export: { end: 2.1 } }), /第 2 项 · veo_sea\.mp4 .*导出选区超出/)
  await assert.rejects(check({ steps: [{ ...cut, start: 0, end: 3 }] }), /第 2 项 · veo_sea\.mp4 .*一帧/)
  await assert.rejects(check({ inputs: [{ path: sea, out: 1000 }] }), /第 2 项 · veo_sea\.mp4/)
  await assert.rejects(check({ export: { fps: -1 } }), /第 2 项 · veo_sea\.mp4 .*帧率/)
  await assert.rejects(
    check({ fps: 60, inputs: [{ path: sea, out: 1 / 60 }], export: { fps: 24 } }),
    /第 2 项 · veo_sea\.mp4 .*不足一帧/,
  )
  assert.deepEqual(await readdir(dir), ['流程.json'])
})

test('requires a playable original video, even for project-only jobs, and honors cancellation', async (t) => {
  const { dir, cli, ctrl } = await fixture(t)
  const single = (inputs?: unknown[]) => cli({ jobs: [{ inputs, project: 'preview.cutflow' }] })
  await assert.rejects(single(), /第 1 项 · preview\.cutflow .*原片/)
  await assert.rejects(single(['missing.mp4']), /第 1 项 · missing\.mp4/)
  await assert.rejects(single([{ path: sea, library: true }]), /第 1 项 · veo_sea\.mp4 .*主轨/)
  const bad = join(dir, 'bad.mp4')
  await writeFile(bad, 'not a movie')
  await cli({ jobs: [{ inputs: [bad], project: 'preview.cutflow', steps: [{ kind: 'unknown' }] }] }, [
    '--dry-run',
  ])
  await assert.rejects(single([bad]), /第 1 项 · bad\.mp4/)
  const audio = join(dir, 'silence.wav')
  await run('ffmpeg', ['-f', 'lavfi', '-i', 'anullsrc', '-t', '0.2', audio])
  await assert.rejects(single([audio]), /第 1 项 · silence\.wav .*主轨/)
  ctrl.abort(Error('cancelled'))
  await assert.rejects(single([city]), /cancelled/)
  assert.deepEqual((await readdir(dir)).sort(), ['bad.mp4', 'silence.wav', '流程.json'])
})
