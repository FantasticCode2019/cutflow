// Exercise installed CLI processes with an isolated home and durable task directory.
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, writeFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
const cwd = await mkdtemp(join(tmpdir(), 'cutflow 后台任务-'))
const root = join(cwd, 'jobs')
const cli = process.env.CUTFLOW_CLI || process.execPath
const script = process.env.CUTFLOW_CLI ? [] : [resolve('dist/cli.cjs')]
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CUTFLOW_|ELECTRON_|NODE_OPTIONS)/.test(k)),
  ),
  CUTFLOW_JOBS_DIR: root,
  HOME: cwd,
}
function call(args, input, exit = 0) {
  const r = spawnSync(cli, [...script, ...args, '--json'], {
    cwd,
    env,
    encoding: 'utf8',
    input: input && JSON.stringify(input),
    timeout: 90000,
  })
  assert.equal(r.status, exit, [args.join(' '), r.stdout, r.stderr].join('\n').slice(0, 1200))
  const response = JSON.parse(r.stdout)
  assert.equal(response.ok, !exit)
  return exit ? response.error : response.result
}
const file = (f) => join(cwd, f)
const jobs = (action, id, exit) => call(['jobs', action, id], undefined, exit)
const task = {
  inputs: ['input/海边.mp4'],
  tasks: [
    { task: 'edit', steps: [{ kind: 'cut', start: 0, end: 1 }] },
    {
      task: 'creative',
      kind: 'animation',
      params: { layers: [{ text: '第一章', start: 0, end: 1, style: 'chapter' }] },
    },
  ],
  project: 'test.cutflow',
  renders: [
    { file: '横版.mp4', start: 0, end: 1, height: 720 },
    { file: '竖版.mp4', start: 0, end: 1, height: 720, template: 'shorts' },
  ],
}
try {
  await mkdir(file('input'))
  const sample = resolve('samples/veo_sea.mp4')
  await copyFile(sample, file('input/海边.mp4'))
  await writeFile(file('input/bad.mp4'), 'bad video')
  const flow = {
    folder: 'input',
    template: { name: '{name}', inputs: ['{file}'], project: '{index}.cutflow' },
  }
  const preview = call(['workflow', 'run', '-', '--dry-run'], flow)
  assert.equal(preview.items, 2)
  assert(!(await readdir(cwd)).some((f) => f.endsWith('.cutflow')))
  assert.equal(call(['workflow', 'run', '-', '--dry-run'], { jobs: [task, task] }, 2).code, 'USAGE')
  assert.equal(
    call(
      ['workflow', 'run', '-', '--dry-run'],
      {
        jobs: [{ ...task, tasks: [{ task: 'creative', kind: 'animation', params: { script: 'ignored' } }] }],
      },
      2,
    ).code,
    'USAGE',
  )
  const first = call(['workflow', 'run', '-', '--background'], flow)
  assert.equal(jobs('wait', first.id, 1).code, 'FAILED')
  const partial = jobs('status', first.id)
  assert.equal(partial.completed, 1)
  const orig = await stat(file('002.cutflow'), { bigint: true })
  await copyFile(sample, file('input/bad.mp4'))
  jobs('retry', first.id)
  assert.equal(jobs('wait', first.id).attempt, 2)
  assert.equal((await stat(file('002.cutflow'), { bigint: true })).mtimeNs, orig.mtimeNs)
  jobs('retry', first.id, 3)
  jobs('remove', first.id)
  assert.equal(call(['jobs', 'list']).length, 0)
  const { id } = call(['jobs', 'submit', '-'], task)
  const job = jobs('wait', id)
  assert.equal(job.status, 'done')
  assert.equal(job.items[0].files.length, 3)
  assert.equal(call(['info', 'test.cutflow']).operations, 2)
  assert.deepEqual(
    call(['probe', '横版.mp4', '竖版.mp4']).map((x) => [x.width, x.height, x.duration]),
    [
      [1280, 720, 1],
      [720, 1280, 1],
    ],
  )
  jobs('remove', id)
  const recipe = {
    clips: [{ src: 'input/海边.mp4' }, { src: 'input/海边.mp4', out: 1 }],
    transition: { type: 'none' },
  }
  await writeFile(file('recipe.json'), JSON.stringify(recipe))
  const quit = call(['jobs', 'submit', '-'], {
    source: 'recipe.json',
    inputs: [{ path: 'input/海边.mp4', library: true }],
    tasks: task.tasks,
    project: 'resume.cutflow',
    renders: [{ file: 'resume.mp4', height: 1080 }],
  })
  const folder = join(root, quit.id)
  for (let k = 0; k < 300; k++) {
    if ((await readdir(folder)).includes('item-0-2.cutflow')) break
    await sleep(50)
  }
  const saved = await readFile(join(folder, 'item-0-2.cutflow'), 'utf8')
  jobs('cancel', quit.id)
  assert.equal(jobs('wait', quit.id, 1).code, 'CANCELLED')
  assert(!(await readdir(cwd)).some((n) => n.startsWith('resume.') || n.startsWith('.cutflow-cli-')))
  jobs('retry', quit.id)
  const resumed = jobs('wait', quit.id)
  assert.equal(resumed.attempt, 2)
  const after = JSON.parse(await readFile(file('resume.cutflow'), 'utf8'))
  assert.deepEqual(after.operations, JSON.parse(saved).operations)
  assert.equal(call(['info', 'resume.cutflow']).undo, 1)
  call(['undo', 'resume.cutflow', '-o', 'before.cutflow'])
  const before = call(['info', 'before.cutflow'])
  assert.equal(before.operations, 0)
  assert.equal(before.assets.length, 1)
  assert.deepEqual(before.sequence, [after.assets[0].id, after.assets[0].id])
  jobs('remove', quit.id)
  console.log(
    'Background workflow passed · preflight, 2 formats, partial retry, cancellation, snapshot recovery, recipe undo and cleanup',
  )
} finally {
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
}
