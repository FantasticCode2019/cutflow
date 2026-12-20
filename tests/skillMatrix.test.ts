import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { checkAppliedEffects, definition, effectDraft, effects } from '../src/core/effects'
import { fromRecipe, recipeSources, recipeSrt, toRecipe } from '../src/core/interchange'
import type { Asset, Project } from '../src/core/types'

const primary: Asset = {
  id: 'main',
  kind: 'video',
  duration: 4,
  width: 320,
  height: 180,
  fps: 30,
  name: 'A',
  path: 'A.mp4',
  hasAudio: true,
  url: '',
}
const assets: Asset[] = [
  primary,
  { ...primary, id: 'front', name: 'B', path: 'B.mp4' },
  { ...primary, id: 'bed', name: 'Music', path: 'music.wav', kind: 'audio' },
]
const cube = 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n'

// These are desktop effect IDs. One tool can cover multiple effects and
// some effects use an entirely different filter than the reference tool.
const editable = new Set(['transition', 'graphic', 'subtitle', 'loudness'])
const flattened = new Set([
  'pip',
  'key',
  'camera',
  'color',
  'grade',
  'lut',
  'mosaic',
  'blur',
  'denoise',
  'stabilize',
  'voice',
  'eq',
  'noise',
  'compressor',
  'duck',
])

function projectFor(id: string, style?: string) {
  const project: Project = { ...blank(), assets, sequence: ['main', 'main'] }
  const effect = effectDraft(id, project, 0, 8)
  if (style) effect.params!.style = style
  if (definition(id).text && style !== 'countdown' && style !== 'progress') effect.text = '标题'
  if (id === 'lut') effect.params!.cube = cube
  if (id === 'duck')
    project.operations.push({
      id: 'music',
      kind: 'music',
      assetId: 'bed',
      start: 0,
      end: 8,
      status: 'applied',
    })
  project.operations.push(effect)
  checkAppliedEffects([effect], checkProject(project))
  return project
}

test('every desktop effect has an explicit editable recipe or flattening policy', () => {
  assert.deepEqual([...editable, ...flattened].sort(), Object.keys(effects).sort())
})

test('every supported style survives JSON and SRT exchange including repeated sources', () => {
  for (const id of editable) {
    const field = definition(id).fields.style
    const styles = field && 'choices' in field ? Object.keys(field.choices) : [undefined]
    for (const style of styles) {
      const project = projectFor(id, style)
      const srt = recipeSrt(project)
      const doc = JSON.parse(JSON.stringify(toRecipe(project, 'sidecar.srt')))
      const sources = recipeSources(doc).map((file) => assets.find((asset) => asset.path === file)!)
      const restored = fromRecipe(doc, sources, '回读', srt)
      const found = restored.operations.find((o) => o.kind === 'effect' && o.effect === id)
      assert(found, id)
      assert.equal(found.params!.style, style, id)
      assert.deepEqual(toRecipe(restored, 'sidecar.srt'), doc, style ?? id)
      assert.equal(recipeSrt(restored), srt)
    }
  }
})

test('unsupported desktop effects are named on export instead of silently dropped', () => {
  for (const id of flattened) {
    const project = projectFor(id)
    assert.throws(() => toRecipe(project), new RegExp('无法转换效果 ' + id + '$'))
    // Disabled operations don't belong to the delivered edit.
    project.operations.at(-1)!.status = 'disabled'
    assert.doesNotThrow(() => toRecipe(project))
  }
})
