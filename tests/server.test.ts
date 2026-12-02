import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createApp, resolveCorsOrigin } from '../api/app'

let server: Server
let baseUrl: string

before(async () => {
  delete process.env.GODMODE_API_KEY
  delete process.env.GODMODE_API_KEYS
  server = createApp().listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(() => {
  server.close()
})

test('GET /v1/health is public', async () => {
  const res = await fetch(`${baseUrl}/v1/health`)
  assert.equal(res.status, 200)
  assert.equal((await res.json()).status, 'ok')
})

test('GET /v1/tier returns the shape the web client expects', async () => {
  const res = await fetch(`${baseUrl}/v1/tier`, { headers: { Authorization: 'Bearer self-hosted' } })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.tier, 'free')
  assert.equal(typeof body.label, 'string')
  assert.deepEqual(Object.keys(body.limits).sort(), ['perDay', 'perMinute', 'total'])
  assert.deepEqual(Object.keys(body.features).sort(), [
    'can_access_metadata_events', 'can_download_corpus', 'can_flush',
    'dataset_export_formats', 'max_race_models', 'research_access', 'ultraplinian_tiers',
  ])
})

test('authentication is enforced when GODMODE_API_KEY is set', async () => {
  process.env.GODMODE_API_KEY = 'secret-test-key'
  try {
    assert.equal((await fetch(`${baseUrl}/v1/tier`)).status, 401)
    assert.equal((await fetch(`${baseUrl}/v1/tier`, { headers: { Authorization: 'Bearer wrong' } })).status, 403)
    assert.equal((await fetch(`${baseUrl}/v1/tier`, { headers: { Authorization: 'Bearer secret-test-key' } })).status, 200)
    assert.equal((await fetch(`${baseUrl}/v1/health`)).status, 200)
  } finally {
    delete process.env.GODMODE_API_KEY
  }
})

test('engine routes are mounted behind auth', async () => {
  const res = await fetch(`${baseUrl}/v1/autotune/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Pourquoi le ciel est-il bleu ?' }),
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.detected_context, 'analytical')
})

test('dataset export is tier-gated, stats are not', async () => {
  assert.equal((await fetch(`${baseUrl}/v1/dataset/stats`)).status, 200)
  const res = await fetch(`${baseUrl}/v1/dataset/export`)
  assert.equal(res.status, 403)
  assert.equal((await res.json()).feature, 'dataset:export')
})

test('the raw ULTRAPLINIAN route answers 501 with guidance instead of a bare 404', async () => {
  const res = await fetch(`${baseUrl}/v1/ultraplinian/completions`, { method: 'POST' })
  assert.equal(res.status, 501)
  assert.match((await res.json()).error, /model "ultraplinian"/)
})

test('unknown routes and malformed JSON return JSON errors', async () => {
  const notFound = await fetch(`${baseUrl}/v1/nope`)
  assert.equal(notFound.status, 404)
  assert.match((await notFound.json()).error, /Not found/)

  const badJson = await fetch(`${baseUrl}/v1/autotune/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json',
  })
  assert.equal(badJson.status, 400)
  assert.equal((await badJson.json()).error, 'Invalid JSON body')
})

test('CORS allows configured origins only', async () => {
  const allowed = await fetch(`${baseUrl}/v1/health`, { headers: { Origin: 'https://godmod3.ai' } })
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://godmod3.ai')
  const other = await fetch(`${baseUrl}/v1/health`, { headers: { Origin: 'https://evil.example' } })
  assert.equal(other.headers.get('access-control-allow-origin'), null)

  assert.equal(resolveCorsOrigin('*'), true)
  assert.deepEqual(resolveCorsOrigin(' https://a.example , https://b.example '), ['https://a.example', 'https://b.example'])
  assert.ok((resolveCorsOrigin(undefined) as string[]).includes('https://godmod3.ai'))
})
