import assert from 'node:assert/strict'
import { test } from 'node:test'
import { editProject } from '../src/cli/edit'
import { CliError } from '../src/cli/io'
import { captionFonts, captionRanges, defaultCaptionStyle } from '../src/core/captionStyle'
import { blank, checkProject, editVersion } from '../src/core/document'
import { effects } from '../src/core/effects'
import { stepLimits } from '../src/core/folderWorkflow'
import { layerEasings, layerRanges, layerTracks, maxLayerKeys, validateLayer } from '../src/core/layers'
import { ParameterError, validateParameters, type Schema } from '../src/core/parameters'
import { captionStyleSchema, timedParameters } from '../src/core/timedParameters'
import type { Asset, Project, VideoLayer } from '../src/core/types'

const main: Asset = {
  id: 'main',
  kind: 'video',
  duration: 2,
  width: 1920,
  height: 1080,
  fps: 30,
  hasAudio: true,
  name: 'demo.mp4',
  path: 'demo.mp4',
  url: '',
}
const project: Project = {
  ...blank(),
  sequence: [main.id],
  assets: [
    main,
    {
      ...main,
      id: 'sticker',
      name: 'sticker.gif',
      path: 'sticker.gif',
      gif: true,
      duration: 0.3,
      hasAudio: false,
      gifFrameTimes: [0, 0.1, 0.2],
    },
    { ...main, id: 'song', kind: 'audio', name: 'music.wav', path: 'music.wav' },
  ],
}
const overlay = { kind: 'overlay', assetId: '@2', start: 0, end: 1.5 }
const pose: VideoLayer = { track: 1, x: 30, y: 50, scale: 20, rotation: 0, opacity: 100 }
const key = { time: 0, x: 35, y: 50 }
const rangeOf = (schema: Schema) => [schema.minimum, schema.maximum]

test('all timed schemas and examples are serializable and runnable through CLI editing', () => {
  assert.equal(Object.keys(timedParameters).length, 11)
  for (const [kind, entry] of Object.entries(timedParameters)) {
    assert.deepEqual(JSON.parse(JSON.stringify(entry)), entry)
    const { schema, example } = entry
    assert.deepEqual(schema.required?.slice(0, 2), ['kind', 'start'])
    assert.equal(schema.required?.includes('end'), kind !== 'split')
    assert.equal(schema.properties?.kind.const, kind)
    assert.equal(schema.properties?.clock.default, 'source')
    assert.equal(schema.properties?.start['x-unit'], 's')
    assert.equal(schema.additionalProperties, false)
    validateParameters(schema, example, kind)
    const edited = editProject(project, [example])
    assert.equal(edited.operations[0].kind, kind)
    assert.ok(editVersion(edited) >= entry.minProjectVersion)
    assert.throws(() => validateParameters(schema, { ...example, status: 'disabled' }, kind))
  }
  const effect = timedParameters.effect.schema.properties!
  assert.deepEqual(effect.effect.enum, Object.keys(effects))
  assert.equal(effect.params.additionalProperties, true)
})

test('overlay example loops a real GIF clock beyond its first cycle and exposes editable fields only', () => {
  const { schema, example } = timedParameters.overlay
  assert.equal(example.assetId, '@2')
  assert.equal(example.clock, 'source')
  const edited = editProject(project, [example])
  const result = checkProject(edited).overlays![0]
  assert.deepEqual([result.assetId, result.start, result.end], ['sticker', 0, 1.5])
  assert.equal(result.layer?.sticker, true)
  assert.equal(result.layer?.keys?.at(-1)?.time, 1.5)
  assert.equal(editVersion(edited), 6)
  const layer = schema.properties!.layer
  const { track, sticker, keys } = layer.properties!
  assert.equal(layer['x-projectVersion'], 3)
  assert.equal(sticker['x-projectVersion'], 6)
  assert.deepEqual(track.enum, layerTracks)
  assert.equal(keys.maxItems, maxLayerKeys)
  assert.deepEqual(keys.items?.required, ['time', 'x', 'y'])
  assert.equal(keys.items?.additionalProperties, false)
  assert.deepEqual(keys.items?.properties?.easing.enum, layerEasings)
  assert.equal(keys.items?.properties?.easing['x-projectVersion'], 4)
  assert.equal(keys.items?.properties?.auto, undefined)
  for (const [name, limits] of Object.entries(layerRanges)) {
    assert.deepEqual(rangeOf(layer.properties![name]), limits)
    assert.deepEqual(rangeOf(keys.items!.properties![name]), limits)
    assert.ok(layer.required?.includes(name))
  }
})

test('keeps legacy layer and generated tracking data readable without allowing client-written auto keys', () => {
  const version = (fields: Record<string, unknown>) =>
    editVersion(editProject(project, [{ ...overlay, ...fields }]))
  assert.equal(version({}), 1)
  assert.equal(version({ mediaOffset: 0.1 }), 2)
  assert.equal(version({ layer: { ...pose, keys: [key] } }), 3)
  assert.equal(version({ layer: { ...pose, keys: [{ ...key, easing: 'hold' }] } }), 4)
  const layer = { ...pose, keys: [{ ...key, auto: true }] }
  const internal: Project = {
    ...project,
    operations: [{ ...overlay, kind: 'overlay', id: 'a', status: 'applied', assetId: 'sticker', layer }],
  }
  assert.equal(editVersion(internal), 10)
  assert.ok(checkProject(internal).overlays?.[0].layer?.keys?.[0].auto)
  assert.throws(() => editProject(project, [{ ...overlay, layer }]), /auto/)
})

test('CLI paths report the failing nested field even for time ordering and asset-dependent checks', () => {
  const fail = (fields: Record<string, unknown>, path: string) => {
    assert.throws(
      () =>
        editProject(project, [
          { kind: 'split', start: 1 },
          { ...overlay, ...fields },
        ]),
      (e: unknown) => e instanceof CliError && e.step === 2 && e.path === 'steps[1].' + path,
      path,
    )
  }
  fail({ layer: { ...pose, track: 5 } }, 'layer.track')
  fail({ layer: { ...pose, scale: 201 } }, 'layer.scale')
  fail({ layer: { ...pose, keys: [{ ...key, easing: 'jump' }] } }, 'layer.keys[0].easing')
  fail({ layer: { ...pose, keys: [{ ...key, time: 0.5 }] } }, 'layer.keys[0].time')
  fail({ layer: { ...pose, sticker: true, keys: [key, key] } }, 'layer.keys[1].time')
  fail({ mediaOffset: 0.3 }, 'mediaOffset')
  fail({ assetId: 'main', layer: { ...pose, sticker: true } }, 'layer.sticker')
  assert.throws(
    () => validateLayer({ ...pose, keys: [key, { ...key, time: 0.2, x: -1 }] }, 1),
    (e: unknown) => e instanceof ParameterError && e.path === 'layer.keys[1].x',
  )
})

test('caption style patches, defaults and number ranges follow desktop controls', () => {
  assert.equal(captionStyleSchema['x-projectVersion'], 7)
  const fields = captionStyleSchema.properties!
  for (const [name, value] of Object.entries(defaultCaptionStyle())) assert.equal(fields[name].default, value)
  assert.deepEqual(fields.font.enum, Object.keys(captionFonts))
  for (const [name, limits] of Object.entries(captionRanges)) assert.deepEqual(rangeOf(fields[name]), limits)
  for (const style of [
    null,
    {},
    { color: '#123' },
    { color: 'red' },
    { size: 181 },
    { font: 'custom' },
    { lineHeight: 0 },
  ])
    assert.throws(() => validateParameters(captionStyleSchema, style, 'captionStyle'))
  for (const [kind, limits] of Object.entries(stepLimits)) {
    const { value } = timedParameters[kind].schema.properties!
    assert.deepEqual(rangeOf(value), limits)
    for (const n of limits) editProject(project, [{ ...timedParameters[kind].example, value: n }])
  }
  const music = editProject(project, [{ kind: 'music', assetId: '@3', start: 0, end: 1 }])
  assert.equal(timedParameters.music.schema.properties?.value.default, checkProject(music).music[0].volume)
})
