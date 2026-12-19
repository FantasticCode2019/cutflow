import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { effectDraft } from '../src/core/effects'
import { fromRecipe, prepareRecipe, recipeSources, toRecipe } from '../src/core/interchange'
import { recipeAudit } from '../src/core/recipeAudit'
import type { Asset, Operation, Project } from '../src/core/types'
import { checkRequest, checkReply } from '../src/desktop/ipc/validation'
import { checkRecipeSources, checkSources, mediaFingerprint } from '../src/desktop/projectMedia'

const source: Asset = {
  id: 'a',
  path: 'A.mp4',
  name: 'A.mp4',
  width: 320,
  height: 180,
  duration: 10,
  fps: 30,
  kind: 'video',
  hasAudio: true,
  url: '',
}
const project = (): Project => ({
  ...blank(),
  assets: [source, { ...source, id: 'b', path: 'B.mp4', name: 'B.mp4' }],
  sequence: ['a'],
})
function step(id: string, kind: Operation['kind'], overrides: Partial<Operation> = {}): Operation {
  return { id, kind, start: 1, end: 3, status: 'applied', ...overrides }
}
function inspect(p: Project) {
  const t = checkProject(p)
  const result = prepareRecipe(p, t, 'captions.srt')
  const review = { conflicts: result.conflicts, missing: [] }
  return { ...result, groups: recipeAudit(p, t, review, false), flat: recipeAudit(p, t, review, true) }
}

test('recipe review groups every incompatible command before opening an output, without mutating edits', () => {
  const p = project()
  p.operations = [
    step('trim', 'cut', { start: 0, end: 0.5 }),
    step('speed', 'speed', { value: 2 }),
    step('size', 'zoom', { value: 1.2 }),
    step('mix', 'volume', { value: 0.8 }),
    step('broll', 'overlay', { assetId: 'b' }),
    step('black', 'fade'),
    step('wait', 'caption', { text: '待执行', status: 'pending' }),
    step('skip', 'zoom', { value: 1.6, status: 'disabled' }),
    { ...effectDraft('mosaic', p, 1, 3), id: 'effect', status: 'applied' },
  ]
  const before = structuredClone(p)
  const { groups, flat, json, conflicts } = inspect(p)
  assert.equal(json, undefined)
  assert.deepEqual(conflicts.flatMap((c) => c.operations).sort(), ['black', 'broll', 'effect', 'mix', 'size'])
  assert.deepEqual(
    groups.editable.map((x) => x.operation?.id ?? x.title),
    ['trim', 'speed', '素材 · A.mp4'],
  )
  assert.deepEqual(
    groups.omitted.map((x) => x.operation?.id),
    ['wait', 'skip'],
  )
  assert.deepEqual(
    groups.flatten.map((x) => x.operation?.id ?? x.title),
    ['size', 'mix', 'broll', 'black', 'effect', '素材 · B.mp4'],
  )
  assert.equal(flat.editable.length, 0)
  assert.equal(flat.flatten.length, groups.editable.length + groups.flatten.length)
  assert.throws(() => toRecipe(p), /缩放/)
  assert.deepEqual(p, before)
})

test('valid clips survive opening JSON plus SRT, unused assets and superseded edits are identified', () => {
  const p = project()
  p.sequence = ['a', 'a']
  p.operations = [
    step('size', 'zoom', { value: 1.3 }),
    step('cut', 'cut'),
    step('text', 'caption', { start: 5, end: 7, text: '今晚 & 明天' }),
    step('fast', 'speed', { start: 9, end: 12, value: 2 }),
  ]
  p.transcript = [{ id: 'cue', start: 2, end: 3, text: '保留逐字稿' }]
  const { groups, json, srt, conflicts } = inspect(p)
  assert.deepEqual(conflicts, [])
  assert.equal(groups.flatten.length, 0)
  assert.deepEqual(
    groups.omitted.map((x) => x.operation?.id ?? x.title),
    ['size', '素材 · B.mp4', '逐字稿与说话人'],
  )
  const saved = JSON.parse(JSON.stringify(json))
  const restored = fromRecipe(
    saved,
    recipeSources(saved).map(() => source),
    '回读',
    srt,
  )
  const t = checkProject(restored)
  assert.equal(t.duration, checkProject(p).duration)
  assert.equal(t.captions[0].text, '今晚 & 明天')
  assert.deepEqual(toRecipe(restored, 'captions.srt'), saved)
})

test('cannot offer an editable output that a local importer would refuse after SRT rounding', () => {
  const p = project()
  p.operations = [
    step('one', 'caption', { start: 1, end: 1.0001, text: '1' }),
    step('two', 'caption', { start: 1.0001, end: 1.005, text: '2' }),
  ]
  const { json, conflicts } = inspect(p)
  assert.equal(json, undefined)
  assert.match(conflicts[0].reason, /回读检查失败.*重叠/)
})

test('conflicts include active stills, joined edits and mixed subtitle styles', () => {
  const p = project()
  p.assets[1] = { ...p.assets[1], still: true }
  p.sequence = ['a', 'a', 'b']
  p.operations = [
    step('caption', 'caption', { text: '1' }),
    step('emphasis', 'caption', { text: '2', start: 3, end: 4, emphasis: true }),
    { ...effectDraft('transition', p, 0, 12), id: 'join', status: 'applied' },
  ]
  const { json, conflicts } = inspect(p)
  assert.equal(json, undefined)
  assert.deepEqual(
    conflicts.map((c) => c.asset ?? c.operations),
    ['b', ['join'], ['caption', 'emphasis']],
  )
})

test('media preflight reports all missing or replaced IDs, validates IPC types and rechecks before writing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'recipe-check-'))
  try {
    const path = join(dir, '片头.mp4')
    await writeFile(path, 'original')
    const p = project()
    p.sequence = ['a', 'b']
    p.assets = [
      { ...source, path, fingerprint: await mediaFingerprint(path) },
      { ...p.assets[1], path: join(dir, 'absent.mp4') },
    ]
    const controller = new AbortController()
    const inspectSources = () => checkRecipeSources(p, controller.signal)
    assert.deepEqual(await inspectSources(), ['b'])
    await writeFile(path, 'modified')
    const missing = await inspectSources()
    assert.deepEqual(missing, ['a', 'b'])
    const review = { conflicts: [], missing }
    assert.equal(recipeAudit(p, checkProject(p), review, false).missing.length, 2)
    assert.equal(recipeAudit(p, checkProject(p), review, true).missing.length, 2)
    checkRequest('inspectRecipe', [p])
    checkReply('inspectRecipe', review)
    assert.throws(() => checkReply('inspectRecipe', { ...review, missing: [null] }))
    assert.throws(() => checkRequest('inspectRecipe', [{ ...p, assets: [{ path }] }]))
    assert.throws(() =>
      checkReply('inspectRecipe', { ...review, conflicts: [{ operations: [0], reason: 'x' }] }),
    )
    await assert.rejects(checkSources(p), /片头/)
    controller.abort()
    await assert.rejects(inspectSources(), /abort/i)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
