// Build a standalone, executable macOS ZIP. Exercise its installed copy from
// a different directory using only documented entry points and real media.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const name = 'Cutflow-CLI-Skill'
const bundle = join(root, 'release', name + '.zip')
const temp = await mkdtemp(join(tmpdir(), 'Cutflow 技能-'))
const skill = 'cutflow-cli'

async function pack() {
  // Never copy developer overrides, CLI binaries, settings or cache files.
  const stage = join(temp, name)
  for (const file of [
    'README.md',
    'install.command',
    'cutflow-cli/SKILL.md',
    'cutflow-cli/agents/openai.yaml',
    'cutflow-cli/references/editing.md',
    'cutflow-cli/references/workflows.md',
    'cutflow-cli/scripts/cutflow.sh',
  ]) {
    const dest = join(stage, file)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(join(root, 'skills', file), dest)
  }
  const zip = join(temp, name + '.zip')
  execFileSync('ditto', ['-c', '-k', '--norsrc', '--keepParent', stage, zip])
  return zip
}

async function verify(zip) {
  const cwd = join(temp, '工作 目录')
  const home = join(temp, '本地用户')
  const cli = resolve(process.env.CUTFLOW_CLI || join(root, 'dist/cli.cjs'))
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/^(CUTFLOW_|ELECTRON_|NODE_OPTIONS$)/.test(k)),
    ),
    HOME: home,
    CODEX_HOME: join(home, '自定义 Codex'),
  }
  await mkdir(cwd)
  const installer = join(temp, '解压', name, 'install.command')
  execFileSync('ditto', ['-x', '-k', zip, join(temp, '解压')])
  execFileSync(installer, ['--cli', cli], { cwd, env })
  const dest = join(env.CODEX_HOME, 'skills', skill)
  const runner = join(dest, 'scripts/cutflow.sh')
  const call = (args, input, expected = 0) => {
    const result = spawnSync('/bin/sh', [runner, ...args, '--json'], {
      cwd,
      env,
      input,
      encoding: 'utf8',
      timeout: 90000,
    })
    if (result.error) throw result.error
    assert.equal(result.status, expected, result.stderr + result.stdout.slice(0, 1000))
    const reply = JSON.parse(result.stdout)
    assert.equal(reply.ok, expected === 0)
    return reply.result ?? reply.error
  }

  const installed = await readFile(join(dest, 'SKILL.md'), 'utf8')
  for (const link of installed.matchAll(/\]\((references\/[^)]+)\)/g))
    assert(existsSync(join(dest, link[1].split('#')[0])))
  assert(call(['doctor']).ffprobe)
  const testCli = join(temp, '含 空格的 CLI')
  await symlink(cli, testCli)
  const locate = (values) =>
    execFileSync('/bin/sh', [runner, '--locate'], { env: values, cwd, encoding: 'utf8' }).trim()
  assert.equal(locate(env), cli)
  assert.equal(locate({ ...env, CUTFLOW_CLI: testCli }), testCli)
  const bad = spawnSync('/bin/sh', [runner, 'doctor'], {
    cwd,
    env: { ...env, CUTFLOW_CLI: join(cwd, 'missing') },
  })
  assert.equal(bad.status, 127)
  assert.equal(bad.stdout.length, 0)

  // Replay the actual example shipped to the agent, rather than a second fixture.
  const guide = await readFile(join(dest, 'references/editing.md'), 'utf8')
  const example = JSON.parse(guide.match(/```json\n([\s\S]*?)\n```/)[1])
  for (const [from, to] of [
    ['samples/veo_sea.mp4', 'a.mp4'],
    ['samples/veo_rain.mp4', 'b.mp4'],
    ['resources/stickers/heart.gif', 'heart.gif'],
  ])
    await copyFile(join(root, from), join(cwd, to))
  // Discover the sticker shape from the installed binary. No local config or provider needed.
  const overview = call(['schema'])
  assert(overview.commands.find((c) => c.id === 'export').options.some((o) => o.name === 'segment-seconds'))
  assert(overview.commands.some((item) => item.id === 'edit') && overview.example)
  assert(overview.entries.some((item) => item.section === 'step' && item.name === 'overlay'))
  const details = call(['schema', 'step', 'overlay'])
  const sample = details.example
  const doc = '预演.cutflow'
  call(['create', doc, 'a.mp4'])
  for (const seconds of ['9', '601', '10.2']) {
    const failure = call(['export', doc, '-o', 'invalid.mp4', '--segment-seconds', seconds], undefined, 2)
    assert.equal(failure.code, 'USAGE')
    assert(!existsSync(join(cwd, 'invalid.mp4')))
  }
  call(['import', doc, 'heart.gif', '--library', '--role', 'sticker'])
  const handoff = call(['handoff', doc, '--target', 'jianying', '--dry-run'])
  assert.equal(handoff.originals.length, 1)
  assert(handoff.warnings.some((w) => w.includes('实验性')))
  assert.equal(overview.handoffTargets.finalcut.entry, 'timeline.fcpxml')
  assert.equal(call(['handoff', doc, '--target', '../draft', '--dry-run'], undefined, 2).code, 'USAGE')
  const initial = await readFile(join(cwd, doc))
  const trial = ['edit', doc, '--steps', '-', '--dry-run']
  const preview = call(trial, JSON.stringify([sample]))
  assert.equal(preview.timeline.overlays[0].layer.sticker, true)
  const steps = [
    { kind: 'split', start: 1 },
    { ...sample, layer: { ...sample.layer, track: 9 } },
  ]
  const badStep = call(trial, JSON.stringify(steps), 2)
  assert.equal(badStep.code, 'USAGE')
  assert.equal(badStep.path, 'steps[1].layer.track')
  assert.equal(badStep.step, 2)
  const badTask = call(
    ['run', '-', '--dry-run'],
    JSON.stringify({ source: doc, tasks: [{ task: 'edit', steps }] }),
    2,
  )
  assert.equal(badTask.path, 'tasks[0].steps[1].layer.track')
  assert.equal(badTask.step, 2)
  assert.deepEqual(await readFile(join(cwd, doc)), initial)
  const workflows = await readFile(join(dest, 'references/workflows.md'), 'utf8')
  const workflow = JSON.parse(workflows.split('## 批量和交付')[1].match(/```json\n([\s\S]*?)\n```/)[1])
  for (const dir of ['inputs', 'outputs']) await mkdir(join(cwd, dir))
  for (const file of ['a.mp4', 'b.mp4']) await copyFile(join(cwd, file), join(cwd, 'inputs', file))
  const inspected = call(['workflow', 'run', '-', '--dry-run', '--verify-edits'], JSON.stringify(workflow))
  assert.equal(inspected.checked.length, 2)
  assert.equal(inspected.targets.length, 6)
  assert(inspected.targets.every((file) => !existsSync(file)))
  const dry = call(['run', '-', '--dry-run'], JSON.stringify(example))
  assert.equal(dry.duration, 7)
  assert(!existsSync(join(cwd, example.project)) && !existsSync(join(cwd, example.output)))
  const task = '剪辑 任务.json'
  await writeFile(join(cwd, task), JSON.stringify(example))
  call(['run', task, '--progress'])
  const info = call(['info', example.project, '--full'])
  assert.equal(info.captions, 1)
  assert.equal(info.sequence.length, 2)
  const [overlay] = info.timeline.overlays
  assert.deepEqual([overlay.start, overlay.end, overlay.layer.sticker], [1, 5, true])
  // Query and inspect through the installed launcher, with no dependency on a
  // system FFmpeg, a service configuration, or the repository's working tree.
  assert(workflows.includes('cutflow preflight') && workflows.includes('cutflow inspect'))
  const source = await readFile(join(cwd, example.project))
  const preflight = call([
    'preflight',
    example.project,
    '--start',
    '1',
    '--end',
    '4',
    '--template',
    'shorts',
    '--height',
    '720',
  ])
  assert.equal(preflight.revision, info.revision)
  assert.equal(preflight.canExport, true)
  assert.deepEqual(preflight.size, { width: 720, height: 1280 })
  assert(preflight.issues.some((issue) => issue.kind === 'caption' && issue.start === 1))
  const sticker = join(cwd, 'heart.gif')
  await rename(sticker, sticker + '.away')
  try {
    const blocked = call(['preflight', example.project])
    assert(!blocked.canExport && blocked.issues.some((issue) => issue.kind === 'offline' && issue.blocking))
    assert(call(['preflight', example.project, '--start', '5', '--end', '7']).canExport)
  } finally {
    await rename(sticker + '.away', sticker)
  }
  assert.deepEqual(await readFile(join(cwd, example.project)), source)
  call(
    ['edit', doc, '--steps', '-', '-o', 'quiet.cutflow'],
    JSON.stringify([{ kind: 'volume', start: 0, end: 3, value: 0 }]),
  )
  const { inspection } = call([
    'export',
    'quiet.cutflow',
    '--end',
    '2.5',
    '--height',
    '720',
    '-o',
    'quiet.mp4',
    '--inspect',
  ])
  const [quiet] = inspection.reports
  const silence = quiet.issues.find((issue) => issue.kind === 'silence')
  assert(silence && silence.start === 0 && silence.end >= 2)
  assert.deepEqual(inspection.reviewFiles, [quiet.file])
  assert.deepEqual(call(['inspect', 'quiet.mp4', '--progress']), inspection)
  const reviewed = call(
    ['inspect', 'quiet.mp4', 'missing.mp4', example.output, '--intentional', '-'],
    JSON.stringify([{ file: 'quiet.mp4', ...silence }]),
  )
  assert(reviewed.reports[0].issues.some((issue) => issue.kind === 'silence' && issue.intentional))
  assert(reviewed.reports[1].error && reviewed.reviewFiles.includes(reviewed.reports[1].file))
  assert.equal(reviewed.reports[2].duration, 7)
  assert.deepEqual(
    reviewed.reviewFiles,
    reviewed.reports.filter((row) => row.needsReview).map((row) => row.file),
  )
  const motion = call([
    'plan',
    example.project,
    '--local',
    '--sticker',
    overlay.id,
    '--prompt',
    '让它从左下角移到右上角',
    '--proposal',
    'move.json',
  ])
  assert.equal(motion.applied, false)
  assert.equal(motion.steps[0].replace, true)
  call([
    'review',
    example.project,
    '--proposal',
    'move.json',
    '--digest',
    motion.digest,
    '--apply',
    '-o',
    'motion.cutflow',
  ])
  const moved = call(['info', 'motion.cutflow', '--full']).timeline.overlays
  assert.equal(moved.length, 1)
  assert.equal(moved[0].id, overlay.id)
  assert.deepEqual(
    moved[0].layer.keys.map((k) => [k.time, k.x, k.y]),
    [
      [0, 18, 82],
      [4, 82, 18],
    ],
  )
  const selection = call([
    'creative',
    example.project,
    'find',
    '--params',
    JSON.stringify({ query: '海边', kind: 'speech' }),
  ])
  assert.equal(selection.applied, false)
  assert.equal(selection.hits.length, 1)
  assert.deepEqual([selection.hits[0].ref, selection.hits[0].start, selection.hits[0].end], ['@1', 1, 3])
  await writeFile(join(cwd, 'chosen.json'), JSON.stringify(selection.params))
  call(['creative', example.project, 'find', '--params', '@chosen.json', '--apply', '-o', 'selected.cutflow'])
  assert.equal(call(['info', 'selected.cutflow', '--full']).duration, 9)
  const review = call([
    'creative',
    example.project,
    'grade',
    '--params',
    JSON.stringify({ reference: 1, clips: [2] }),
  ])
  assert.equal(review.applied, false)
  assert.equal(review.params.grades.length, 1)
  review.params.grades[0].mix = 67
  await writeFile(join(cwd, 'grade.json'), JSON.stringify(review.params))
  call(['creative', example.project, 'grade', '--params', '@grade.json', '--apply', '-o', 'matched.cutflow'])
  const matched = call(['info', 'matched.cutflow', '--full'])
  assert.equal(matched.timeline.effects.find((o) => o.effect === 'grade').params.mix, 67)
  const [video] = call(['probe', example.output])
  assert.deepEqual([video.width, video.height, video.duration], [1280, 720, 7])
  assert.equal(call(['run', task], undefined, 3).code, 'CONFLICT')
  await writeFile(join(dest, 'SKILL.md'), 'local edits')
  assert.equal(spawnSync(installer, [], { cwd, env }).status, 1)
  assert.equal(await readFile(join(dest, 'SKILL.md'), 'utf8'), 'local edits')
  console.log(
    'CLI skill passed: isolated install, launcher, stdin, 7s GIF + caption render, offline preflight, export inspection, per-file review, sticker keyframes, cross-media selection, shot matching and no overwrite',
  )
}

try {
  if (process.argv[2] === '--pack') {
    await mkdir(dirname(bundle), { recursive: true })
    await copyFile(await pack(), bundle)
    console.log(bundle)
  } else await verify(process.argv[2] ? resolve(process.argv[2]) : await pack())
} finally {
  await rm(temp, { recursive: true, force: true })
}
