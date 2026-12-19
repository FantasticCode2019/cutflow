import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareRelease } from '../src/core/updates'
import { checkUpdate, releasePage } from '../src/desktop/updates'

const release = { draft: false, prerelease: false, tag_name: 'v0.10.1' }

test('stable releases compare numerically and ignore build metadata', () => {
  for (const installed of ['0.9.20', '0.10.0', '0.10.1-rc.2+build']) {
    assert.deepEqual(compareRelease(installed, release), { status: 'available', latest: '0.10.1' })
  }
  assert.deepEqual(compareRelease('v0.10.1+local', { ...release, tag_name: '0.10.1+ci.1' }), {
    status: 'current',
    latest: '0.10.1',
  })
  assert.deepEqual(compareRelease('1.0.0', release), { status: 'ahead', latest: '0.10.1' })
})

test('drafts and prereleases are ineligible, malformed responses stay out of the UI', () => {
  for (const data of [{ draft: true }, { prerelease: true }, { tag_name: '0.11.0-beta.2' }]) {
    assert.deepEqual(compareRelease('0.1.0', { ...release, ...data }), { status: 'none' })
  }
  for (const data of [
    null,
    { tag_name: 'v1.2.3' },
    { ...release, draft: 'false' },
    { ...release, tag_name: 'v1.02.3' },
    { ...release, tag_name: '9007199254740992.0.0' },
    { ...release, tag_name: 'v1.2.3 https://example.invalid/' },
  ]) {
    assert.deepEqual(compareRelease('0.1.0', data), { status: 'invalid' })
  }
  assert.deepEqual(compareRelease('invalid', release), { status: 'invalid' })
})

test('release checks send only static headers to the official endpoint, never accepting links', async () => {
  const result = await checkUpdate('0.8.0+private', async (url, init) => {
    assert.equal(url, 'https://api.github.com/repos/FantasticCode2019/cutflow/releases/latest')
    assert.ok(init?.signal instanceof AbortSignal)
    assert.deepEqual(init, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Cutflow',
      },
      credentials: 'omit',
      redirect: 'error',
      signal: init.signal,
    })
    return Response.json({ ...release, html_url: 'https://example.invalid/', body: 'ignore' })
  })
  assert.deepEqual(result, { status: 'available', latest: '0.10.1' })
  assert.equal(releasePage, 'https://github.com/FantasticCode2019/cutflow/releases')
})

test('no release, rate limits, malformed JSON and network errors give distinct safe results', async () => {
  const mock = (status: number, headers?: HeadersInit) =>
    checkUpdate('0.9.0', async () => new Response('broken', { status, headers }))
  assert.deepEqual(await mock(404), { status: 'none' })
  assert.deepEqual(await mock(429), { status: 'limited' })
  assert.deepEqual(await mock(403, { 'X-RateLimit-Remaining': '0' }), { status: 'limited' })
  assert.deepEqual(await mock(200), { status: 'invalid' })
  for (const status of [302, 403, 500]) assert.deepEqual(await mock(status), { status: 'network' })
  const error = await checkUpdate('0.9.0', async () => {
    throw Error('private proxy details')
  })
  assert.deepEqual(error, { status: 'network' })
})

test('abort covers request and response parsing, ignoring late successes', async () => {
  const controller = new AbortController()
  let calls = 0
  const request = async () => {
    calls++
    const response = Response.json(release)
    response.json = async () => {
      controller.abort()
      return release
    }
    return response
  }
  assert.deepEqual(await checkUpdate('0.9.0', request, controller.signal), { status: 'timeout' })
  assert.deepEqual(await checkUpdate('0.9.0', request, controller.signal), { status: 'timeout' })
  assert.equal(calls, 1)
})
