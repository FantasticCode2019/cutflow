import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank, checkProject, serialize } from '../src/core/document'
import { batchAssets, mediaRoles } from '../src/core/mediaRoles'
import { batchProjects } from '../src/core/delivery'
import { finishingOps } from '../src/core/finishing'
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
