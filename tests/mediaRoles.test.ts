import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank, checkProject, serialize } from '../src/core/document'
import { batchAssets, mediaRoles } from '../src/core/mediaRoles'
import { batchProjects } from '../src/core/delivery'
import { finishingOps } from '../src/core/finishing'
import { briefRequest } from '../src/core/modelBrief'
import { roughCut, parseBrief } from '../src/core/roughCut'
import { effectDraft } from '../src/core/effects'
import { newSticker } from '../src/core/layerEditing'
import { selectPackage } from '../src/core/packageScope'
import { priorSteps } from '../src/core/history'
import { projectText } from '../src/desktop/projectStore'
import { addInputs, load } from '../src/cli/projects'

const signal = new AbortController().signal
async function example() {
  return addInputs(
    blank(),
    [
      'samples/veo_sea.mp4',
      { path: 'resources/stickers/heart.gif', role: 'sticker' },
      { path: 'resources/stickers/star.png', role: 'sticker' },
    ],
    process.cwd(),
    signal,
  )
}
test('typed stickers, including unused images, are excluded from B-roll and batch but remain selectable', async () => {
  const p = await example()
  const [movie, gif, png] = p.assets
  p.operations.push(newSticker(checkProject(p), gif, 0))
  assert.deepEqual(p.sequence, [movie.id])
  assert.throws(() => finishingOps(p, checkProject(p), 'overlay', '匹配画面'), /请先导入/)
  assert.deepEqual(
    batchProjects(p).map((j) => j.name),
    [movie.name],
  )
  assert.deepEqual(batchAssets(p, [png.id, gif.id]), [gif, png])
  for (const invalid of [[], ['missing'], [movie.id, movie.id]]) assert.throws(() => batchAssets(p, invalid))
  assert.throws(() => checkProject({ ...p, mediaRoles: { [movie.id]: 'sticker' } }), /贴纸/)
  const compact = selectPackage(p, 'current')
  checkProject(compact)
  assert.deepEqual(compact.mediaRoles, { [gif.id]: 'sticker' })
  const legacy = { ...p, mediaRoles: undefined }
  assert.equal(mediaRoles(legacy).get(gif.id), 'sticker')
  assert.deepEqual(batchAssets(legacy), [movie, png])
  assert.equal(finishingOps(legacy, checkProject(legacy), 'overlay', '匹配画面')[0].assetId, png.id)
  p.mediaRoles![png.id] = 'broll'
  assert.equal(finishingOps(p, checkProject(p), 'overlay', '匹配画面')[0].assetId, png.id)
  assert.equal(JSON.parse(serialize(p)).version, 6)
})
test('model and effect defaults respect roles and keep existing footage in the full project', async () => {
  const p = await example()
  const [movie, gif, png] = p.assets
  p.transcript = [{ id: 'line', start: 0, end: Math.min(movie.duration, 4), text: '演示一个关键步骤' }]
  const brief = { ...parseBrief('精简到5秒，保留产品演示重点')!, overlay: true }
  assert.deepEqual(briefRequest(p, brief).payload.videos, [])
  assert.equal(effectDraft('pip', p, 0, 1).assetId, movie.id)
  p.mediaRoles![png.id] = 'main'
  assert.deepEqual(briefRequest(p, brief).payload.videos, [])
  p.mediaRoles![png.id] = 'broll'
  const request = briefRequest(p, brief)
  assert.equal(request.payload.videos.length, 1)
  const choice = request.decode({ ids: [0], overlays: [0] })
  assert.deepEqual([...choice.overlays], [png.id])
  assert.throws(() => request.decode({ ids: [0], overlays: [1] }), /画面无效/)
  assert.equal(effectDraft('pip', p, 0, 1).assetId, png.id)
  const plan = roughCut(p, brief, [], choice)
  assert.equal(plan.operations.find((o) => o.kind === 'overlay')?.assetId, png.id, plan.warnings.join())
  assert.equal(p.mediaRoles![gif.id], 'sticker')
  assert.equal(
    roughCut(p, brief, [], request.decode({ ids: [0], overlays: [] })).operations.some(
      (o) => o.kind === 'overlay',
    ),
    false,
  )
  png.offline = true
  assert.deepEqual(briefRequest(p, brief).payload.videos, [])
})

test('media roles survive reloading, undo and portable project ID reassignment', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-role-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const p = await example()
  const id = p.assets[2].id
  const next = { ...p, revision: 2, mediaRoles: { ...p.mediaRoles, [id]: 'main' as const } }
  const file = join(dir, 'roles.cutflow')
  await writeFile(
    file,
    projectText(
      next,
      priorSteps([
        { action: '输入', project: p },
        { action: '主图', project: next },
      ]),
    ),
  )
  const reopened = await load(file, signal)
  assert.equal(reopened.project.mediaRoles?.[id], 'main')
  assert.equal(reopened.history.at(-1)?.project.mediaRoles?.[id], 'sticker')
  const { openProject } = await import('../src/desktop/openProject')
  const fresh = await openProject(
    file,
    { ingest: async () => p.assets.map((a, i) => ({ ...a, id: 'new' + i })) },
    async () => null,
    signal,
  )
  assert.equal(fresh?.project.mediaRoles?.new2, 'main')
  assert.equal(fresh?.history.at(-1)?.project.mediaRoles?.new2, 'sticker')
})
