// Mac developer audit. This uses the published bridge, not a direct import of
// the Python tools. The desktop renderer itself has no dependency on Python.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkProject } from '../src/core/document.ts'
import { fromRecipe, toRecipe } from '../src/core/interchange.ts'
import { proof } from '../src/desktop/delivery.ts'
import { probe, render } from '../src/desktop/media.ts'

assert(process.platform === 'darwin' && process.arch === 'arm64', 'This audit targets Apple Silicon')
const root = resolve(import.meta.dirname, '..')
const skill = resolve(root, '../ffmpeg-skill')
const bridge = join(root, 'scripts/skill.mjs')
const python = process.env.PYTHON || 'python3'
const runtime = join(root, 'bin/darwin-arm64')
const ffmpeg = join(runtime, 'ffmpeg')
process.env.CUTFLOW_FFMPEG = ffmpeg
process.env.CUTFLOW_FFPROBE = join(runtime, 'ffprobe')
delete process.env.FFMPEG_SKILL_USAGE_LOG

function run(cwd, command, args) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    timeout: 180_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

const { tools, skill: upstream } = JSON.parse(run(skill, python, ['-B', 'scripts/_contract.py', '--json']))
const names = run(root, process.execPath, [bridge, '--list']).trim().split(/\s+/)
assert.deepEqual(
  names.sort(),
  tools
    .filter((t) => !t.alias_of)
    .map((t) => t.name)
    .sort(),
)
assert.deepEqual(
  tools.filter((t) => t.alias_of).map((t) => [t.name, t.alias_of]),
  [['crop', 'fit']],
)
const all = [...names, 'crop'].sort()
const matrix = readFileSync(join(root, 'docs/mac-skill-matrix.md'), 'utf8')
assert.deepEqual([...matrix.matchAll(/^\| `([a-z]+)` \|/gm)].map((m) => m[1]).sort(), all)
console.log(
  'ffmpeg-skill',
  upstream.version,
  names.length,
  'tools + crop → fit. Contract, bridge and matrix agree.',
)

// Reuse only the checked-in fixtures and arguments. Old pass/fail results
// are intentionally ignored. Every output is created inside a fresh folder.
const { fixtures, cases } = JSON.parse(readFileSync(join(root, 'docs/ffmpeg-audit.json'), 'utf8'))
const samples = new Map(cases.map((c) => [c.case, c]))
const examples = { graphics: 'graphics-progress', join: 'join-fade' }
function argumentsFor(name) {
  if (name === 'verify') return ['small.mp4', '--json']
  const sample = samples.get(examples[name] ?? name)
  assert.equal(sample.tool, name)
  assert.equal(sample.argv[0], 'scripts/' + name + '.py')
  return sample.argv.slice(1).map((arg) => (arg.startsWith('demos/') ? join(skill, arg) : arg))
}
for (const name of all) argumentsFor(name)

function prepare(dir) {
  for (const dest of ['outputs', 'frames', 'folder']) mkdirSync(join(dir, dest))
  for (const [input, output] of [
    ['ai_talk_en', 'small'],
    ['veo_sea', 'sea'],
  ])
    run(dir, ffmpeg, [
      '-v',
      'error',
      '-nostdin',
      '-i',
      join(root, 'samples', input + '.mp4'),
      '-t',
      '4',
      '-vf',
      'scale=320:180',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-c:a',
      'aac',
      output + '.mp4',
    ])
  for (const dest of ['backup.mp4', 'folder/main.mp4']) copyFileSync(join(dir, 'small.mp4'), join(dir, dest))
  for (const i of [1, 2])
    copyFileSync(
      join(skill, 'demos/footage/slide_en_' + i + '.png'),
      join(dir, 'frames/frame_000' + i + '.png'),
    )
  for (const file of ['lines.srt', 'recipe.json', 'project.json']) {
    const content = fixtures[file]
    writeFileSync(join(dir, file), typeof content === 'string' ? content : JSON.stringify(content))
  }
}

function exercise(dir, name, args) {
  const result = JSON.parse(run(dir, process.execPath, [bridge, name, ...args]))
  assert(!result.error && result.ok !== false && result.status !== 'failed' && !result.dry_run)
  assert.deepEqual(result.diagnostics?.fallbacks ?? [], [])
  if (name === 'verify') {
    assert(result.total > 0 && result.failed === 0)
    console.log('verify checks', result.total)
  }
  if (name === 'probe') assert(result.video && result.audio && result.duration > 0)
  if (name === 'cropdetect') assert(Object.hasOwn(result, 'crop'))
  if (name === 'check') assert(result.ok && result.failed === 0)
  if (name === 'scenes') assert(result.scenes.length > 0)
  if (name === 'sync') assert(Math.abs(result.offset_seconds) < 0.01)
  if (name === 'batch') assert(result.total === 1 && result.results[0].ok)
  let file
  if (args.includes('-o')) file = args[args.indexOf('-o') + 1]
  if (name === 'batch') file = result.results[0].output
  if (name === 'render') file = args[0] === 'editable.json' ? 'final.mp4' : fixtures['project.json'].output
  if (file) {
    const path = resolve(dir, file)
    assert(statSync(path).size > 0)
    if (file.endsWith('.mp4'))
      run(dir, ffmpeg, [
        '-v',
        'error',
        '-nostdin',
        '-xerror',
        '-threads',
        '2',
        '-i',
        path,
        '-map',
        '0:v:0',
        '-map',
        '0:a?',
        '-f',
        'null',
        '-',
      ])
  }
}

async function interchange(dir) {
  const assets = await Promise.all(['small.mp4', 'sea.mp4'].map((file) => probe(join(dir, file))))
  // A valid external render can be outside the desktop's editable subset.
  assert.throws(() => fromRecipe(fixtures['project.json'], assets, '24 fps'), /frame.fps/)
  const clips = [
    { src: assets[0].path, in: 0.5, out: 2.5 },
    { src: assets[1].path, out: 1.5 },
  ]
  const project = fromRecipe(
    { clips, frame: { fps: 30 }, transition: { type: 'fade', duration: 0.3 } },
    assets,
    '30 fps',
  )
  const doc = toRecipe(project)
  const json = JSON.stringify(doc)
  const reopened = fromRecipe(JSON.parse(json), assets, '回读')
  assert.deepEqual(toRecipe(reopened), doc)
  const timeline = checkProject(reopened)
  assert.equal(Math.round(timeline.duration * 30), 96)
  const signal = AbortSignal.timeout(120_000)
  const preview = await proof(reopened, join(dir, 'proofs'), {}, () => {}, signal)
  const movie = join(dir, 'native.mp4')
  await render(reopened, timeline, movie, { width: 320, height: 180 }, {}, () => {}, signal)
  writeFileSync(join(dir, 'editable.json'), json)
  exercise(dir, 'render', ['editable.json', '--json'])
  for (const file of [preview, movie, join(dir, 'final.mp4')]) {
    const asset = await probe(file)
    assert(
      asset.hasAudio && Math.abs(asset.fps - 30) < 0.001 && Math.abs(asset.duration - 3.2) < 0.001,
      'unexpected round-trip media clock: ' + asset.name + ' ' + asset.fps + ' fps ' + asset.duration + ' s',
    )
  }
  console.log(
    'Editable JSON: desktop preview, desktop movie and external render have 30 fps, 3.2 s and audio.',
  )
}

const [target, ...extra] = process.argv.slice(2)
assert(
  !extra.length && (!target || target === '--inventory' || all.includes(target)),
  'Expected --inventory or one tool',
)
if (target !== '--inventory') {
  const dir = mkdtempSync(join(tmpdir(), 'cutflow-skill-'))
  try {
    prepare(dir)
    for (const name of target ? [target] : all) {
      try {
        exercise(dir, name, argumentsFor(name))
        if (name === 'render') await interchange(dir)
        console.log('PASS', name)
      } catch (error) {
        console.error('FAIL', name, error.message)
        process.exitCode = 1
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
