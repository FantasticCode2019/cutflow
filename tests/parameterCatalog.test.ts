import assert from 'node:assert/strict'
import { test } from 'node:test'
import { version } from '../package.json'
import { editProject } from '../src/cli/edit'
import { CliError } from '../src/cli/io'
import { parameterCatalog, parameterSections, stepKinds } from '../src/cli/parameterCatalog'
import { blank, editVersion } from '../src/core/document'
import { editParameters } from '../src/core/editParameters'
import { effects } from '../src/core/effects'
import { validateParameters } from '../src/core/parameters'
import type { Project, Asset } from '../src/core/types'

const video: Asset = {
  id: 'v',
  path: 'a.mp4',
  name: 'a.mp4',
  width: 640,
  height: 360,
  kind: 'video',
  fps: 25,
  duration: 2,
  url: '',
  hasAudio: true,
}
const project: Project = {
  ...blank(),
  assets: [
    video,
    { ...video, id: 'v2', name: 'b.mp4', path: 'b.mp4' },
    { ...video, id: 'song', kind: 'audio', path: 'a.wav', name: 'a.wav' },
  ],
  sequence: ['v'],
}

test('parameter index has stable sections and each JSON example validates against its published schema', () => {
  const all = parameterCatalog()
  assert.ok('entries' in all)
  assert.equal(all.appVersion, version)
  assert.equal(all.protocol, 1)
  assert.deepEqual(all.sections, parameterSections)
  for (const category of parameterSections) {
    const list = parameterCatalog(category)
    assert.ok('entries' in list)
    assert.deepEqual(
      list.entries,
      all.entries.filter((e) => e.section === category),
    )
    if (category === 'step')
      assert.deepEqual(
        list.entries.map((e) => e.name),
        stepKinds,
      )
    if (category === 'effect')
      assert.deepEqual(
        list.entries.map((e) => e.name),
        Object.keys(effects),
      )
    for (const item of list.entries) {
      const definition = parameterCatalog(category, item.name)
      assert.ok('schema' in definition)
      assert.equal(definition.minProjectVersion, item.minProjectVersion)
      assert.ok(definition.description && definition.title && item.minProjectVersion >= 1)
      const { schema, example } = JSON.parse(JSON.stringify(definition))
      validateParameters(schema, example, item.name)
      assert.throws(() => validateParameters(schema, { ...example, unexpected: true }, item.name))
    }
  }
  for (const [category, name] of [
    [undefined, 'cut'],
    ['step', '__proto__'],
    ['constructor', 'toString'],
    ['creative', null],
    ['effect', {}],
    ['task', ''],
  ]) {
    assert.throws(
      () => parameterCatalog(category, name),
      (e: unknown) =>
        e instanceof CliError && e.code === 'USAGE' && (e.path === 'section' || e.path === 'name'),
    )
  }
})

test('every published effect runs through the generic contract and editor with its required timeline context', () => {
  for (const id of Object.keys(effects)) {
    const detail = parameterCatalog('effect', id)
    assert.ok('schema' in detail)
    const { example } = detail
    validateParameters(editParameters.effect.schema, example, id)
    const before =
      id === 'transition'
        ? [{ kind: 'split', start: 1 }]
        : id === 'duck'
          ? [{ kind: 'music', start: 0, end: 2, assetId: 'song' }]
          : []
    const edited = editProject(project, [...before, example])
    assert.equal(edited.operations.at(-1)?.effect, id)
    assert.equal(editVersion(edited), detail.minProjectVersion)
  }
})

test('conditional fields and effect-specific errors resolve to the offending step and field', () => {
  const effect = { kind: 'effect', start: 0, end: 1 }
  for (const [step, path] of [
    [{ ...effect, effect: 'transition', params: { duration: 8 } }, 'params.duration'],
    [{ ...effect, effect: 'lut', params: {} }, 'params.cube'],
    [{ ...effect, effect: 'graphic' }, 'text'],
    [{ ...effect, effect: 'lut', params: { cube: 'invalid' } }, 'params.cube'],
    [{ ...effect, effect: 'pip', assetId: '@2', params: { offset: 3 } }, 'params.offset'],
    [
      {
        kind: 'mixer',
        bus: 'music',
        keys: [
          { time: 0, gain: 1 },
          { time: 0, gain: 0 },
        ],
      },
      'keys[1].time',
    ],
    [{ kind: 'tracking', clip: 1, keys: [{ time: 3, x: 50, y: 50 }] }, 'keys[0].time'],
    [
      { kind: 'reframe', clip: 1, frame: { x: 50, y: 50, keys: [{ time: 3, x: 50, y: 50 }] } },
      'frame.keys[0].time',
    ],
    [{ ...effect, effect: 'pip' }, 'assetId'],
    [{ ...effect, effect: 'stabilize', params: { radius: 17 } }, 'params.radius'],
    [
      { kind: 'tracking', clip: 1, target: 'blur', strength: 61, keys: [{ time: 0, x: 50, y: 50 }] },
      'strength',
    ],
    [{ kind: 'tracking', clip: 1, target: 'sticker', keys: [{ time: 0, x: 50, y: 50 }] }, 'id'],
    [{ kind: 'grade', clips: [1], params: { mix: -1 } }, 'params.mix'],
    [{ kind: 'move', ids: ['test'], frames: 0 }, 'frames'],
    [
      { kind: 'reframe', clip: 1, frame: { x: 30, y: 50, keys: [{ time: 0, x: 50, y: -1 }] } },
      'frame.keys[0].y',
    ],
    [{ kind: 'mixer', bus: 'sound', keys: [{ time: 1, gain: 3 }] }, 'keys[0].gain'],
    [{ kind: 'command', text: '在这里分割', at: 3 }, 'at'],
  ] as const) {
    assert.throws(
      () => editProject(project, [{ kind: 'split', start: 1 }, step]),
      (e: unknown) =>
        e instanceof CliError && e.code === 'USAGE' && e.step === 2 && e.path === 'steps[1].' + path,
      path,
    )
  }
  assert.equal(project.operations.length, 0)
})
