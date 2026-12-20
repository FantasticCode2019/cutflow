import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { blank, maxAssets } from '../src/core/document'
import type { QualityReport } from '../src/core/quality'
import { checkReply, checkRequest } from '../src/desktop/ipc/validation'

const id = randomUUID()
const url = 'cutmedia://local/qc-' + id
const path = resolve('带空格的 成片.mp4')
const report: QualityReport = {
  duration: 5,
  hasAudio: true,
  issues: [
    { kind: 'black', start: 0, end: 1, intentional: true },
    { kind: 'silence', start: 0, end: 2, intentional: false },
    { kind: 'freeze', start: 1, end: 4 },
    { kind: 'peak', start: 4.9, end: 5, peakDb: -0.2 },
  ],
}

test('quality IPC accepts session IDs only; no scan or review call accepts renderer-provided paths', () => {
  checkRequest('qualityList', [])
  checkRequest('qualityPick', [])
  checkRequest('qualitySources', [[id]])
  checkRequest('qualityDetail', [id])
  checkReply('qualityPick', [id])
  checkReply('qualitySources', [])
  const row = { id, name: '带空格的 成片.mp4', path, status: 'done', progress: 1, pending: 2, review: true }
  checkReply('qualityList', [row])
  for (const value of [
    path,
    '../movie.mp4',
    'file:///movie.mp4',
    url,
    { id, path },
    '',
    'qc-' + id,
    id + '\0',
  ]) {
    assert.throws(() => checkRequest('qualityList', [value]))
    assert.throws(() => checkRequest('qualityPick', [value]))
    assert.throws(() => checkRequest('qualitySources', [[value]]))
    assert.throws(() => checkRequest('qualityDetail', [value]))
    assert.throws(() => checkRequest('qualityMark', [value, 0, true]))
    assert.throws(() => checkRequest('qualityAction', ['remove', value]))
    assert.throws(() => checkReply('qualityPick', [value]))
    assert.throws(() => checkReply('qualitySources', [value]))
  }
  for (const patch of [
    { id: path },
    { path: url },
    { status: 'unexpected' },
    { progress: 1.1 },
    { pending: 401 },
    { review: 'yes' },
  ])
    assert.throws(() => checkReply('qualityList', [{ ...row, ...patch }]))
  assert.throws(() => checkRequest('qualitySources', [new Array(1)]))
  assert.throws(() => checkRequest('qualitySources', [Array(maxAssets + 1).fill(id)]))
})

test('quality actions, issue indices and automatic inspection flags have explicit argument shapes', () => {
  checkRequest('qualityMark', [id, 0, true])
  checkRequest('qualityMark', [id, 399, false])
  for (const args of [
    [id, -1, true],
    [id, 400, true],
    [id, 0.1, false],
    [id, 0],
    [id, 0, 'false'],
    [id, 0, true, path],
  ])
    assert.throws(() => checkRequest('qualityMark', args))
  checkRequest('qualityAction', ['clear'])
  checkRequest('qualityAction', ['clear', undefined])
  for (const action of ['cancel', 'retry', 'remove']) {
    checkRequest('qualityAction', [action, id])
    assert.throws(() => checkRequest('qualityAction', [action]))
  }
  assert.throws(() => checkRequest('qualityAction', ['clear', id]))
  assert.throws(() => checkRequest('qualityAction', ['open', id]))
  const project = blank()
  const request = { project, mode: 'movie', quality: 720, platform: 'current', frames: {} }
  checkRequest('enqueueExport', [request])
  checkRequest('enqueueExport', [{ ...request, inspect: true }])
  checkRequest('batch', [project, 720, 'current', undefined, undefined, true])
  checkRequest('exportVideo', [project, 720, {}, 'current', false, undefined, undefined, true])
  for (const value of [path, 1, null]) {
    assert.throws(() => checkRequest('enqueueExport', [{ ...request, inspect: value }]))
    assert.throws(() => checkRequest('batch', [project, 720, 'current', undefined, undefined, value]))
    assert.throws(() =>
      checkRequest('exportVideo', [project, 720, {}, 'current', false, undefined, undefined, value]),
    )
  }
})

test('only the exact local review URL is returned, without extra file fields or query strings', () => {
  checkReply('qualityDetail', { url, report })
  for (const invalid of [
    path,
    'file://' + path,
    'https://local/qc-' + id,
    'cutmedia://local/' + id,
    'cutmedia://other/qc-' + id,
    url + '/x',
    url + '?path=a',
    url + '#time',
    url + '%20',
  ]) {
    assert.throws(() => checkReply('qualityDetail', { url: invalid, report }))
  }
  assert.throws(() => checkReply('qualityDetail', { url, report, path }))
})

test('quality reports bound times and counts and allow confirmations only for black or silent intervals', () => {
  checkReply('qualityMark', report)
  checkReply('qualityDetail', {
    url,
    report: { ...report, hasAudio: false, issues: [report.issues[0]], truncated: true },
  })
  function reject(value: unknown) {
    assert.throws(() => checkReply('qualityMark', value))
    assert.throws(() => checkReply('qualityDetail', { url, report: value }))
  }
  for (const patch of [
    { duration: 0 },
    { duration: Infinity },
    { duration: -1 },
    { hasAudio: false },
    { truncated: 'true' },
    { issues: new Array(2) },
    { issues: Array(101).fill(report.issues[0]) },
    { path },
  ])
    reject({ ...report, ...patch })
  for (const patch of [
    { start: NaN },
    { start: -1 },
    { start: 1 },
    { start: 2 },
    { end: 6 },
    { end: Infinity },
    { kind: 'unknown' },
    { kind: 'peak' },
    { kind: 'peak', peakDb: NaN },
    { kind: 'peak', peakDb: 0, intentional: true },
    { kind: 'freeze', intentional: false },
    { intentional: 1 },
    { peakDb: -1 },
    { path },
  ])
    reject({ ...report, issues: [{ kind: 'black', start: 0, end: 1, ...patch }] })
})
