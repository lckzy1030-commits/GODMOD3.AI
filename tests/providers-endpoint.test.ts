import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createApp } from '../api/app'
import { resetOllamaStatusCache, OLLAMA_PUBLIC_UNAVAILABLE } from '../api/lib/providers/ollama'

const INTERNAL_HOST = 'http://127.0.0.1:59999'
const DEFAULT_DOWN = 'http://127.0.0.1:1'
let server: Server
let baseUrl: string
let tagsHits = 0
let mockOllama: Server | null = null

before(async () => {
  delete process.env.OPENROUTER_API_KEY
  process.env.GODMODE_API_KEY = 'providers-endpoint-key'
  server = createApp().listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(() => {
  server.close()
  mockOllama?.close()
  delete process.env.GODMODE_API_KEY
  delete process.env.OLLAMA_HOST
  resetOllamaStatusCache()
})

beforeEach(() => {
  resetOllamaStatusCache()
  tagsHits = 0
})

function authFetch(path: string, init: RequestInit = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: 'Bearer providers-endpoint-key',
      ...(init.headers || {}),
    },
  })
}

test('GET /v1/providers with Ollama down uses a generic error and no default host', async () => {
  process.env.OLLAMA_HOST = DEFAULT_DOWN
  const res = await authFetch('/v1/providers')
  assert.equal(res.status, 200)
  const body = await res.json()
  const dumped = JSON.stringify(body)
  const ollama = body.providers.find((p: any) => p.id === 'ollama')
  assert.equal(ollama.available, false)
  assert.equal(ollama.error.code, 'ollama_unavailable')
  assert.equal(ollama.error.message, OLLAMA_PUBLIC_UNAVAILABLE)
  assert.ok(!dumped.includes('11434'))
  assert.ok(!dumped.includes('127.0.0.1'))
})

test('GET /v1/providers with a custom internal OLLAMA_HOST does not leak it', async () => {
  process.env.OLLAMA_HOST = INTERNAL_HOST
  const res = await authFetch('/v1/providers')
  const body = await res.json()
  const dumped = JSON.stringify(body)
  const ollama = body.providers.find((p: any) => p.id === 'ollama')
  assert.equal(ollama.available, false)
  assert.ok(!dumped.includes('59999'))
  assert.ok(!dumped.includes('11434'))
  assert.ok(
    ollama.error.message === OLLAMA_PUBLIC_UNAVAILABLE
    || (typeof ollama.error.message === 'string' && !/\d+\.\d+\.\d+\.\d+/.test(ollama.error.message)),
  )
})

test('POST /v1/chat/completions with Ollama down does not leak OLLAMA_HOST', async () => {
  process.env.OLLAMA_HOST = INTERNAL_HOST
  const res = await authFetch('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'ollama:dolphin-llama3:8b',
      messages: [{ role: 'user', content: 'hi' }],
      parseltongue: false,
      stm_modules: [],
    }),
  })
  assert.equal(res.status, 503)
  const dumped = JSON.stringify(await res.json())
  assert.ok(dumped.includes(OLLAMA_PUBLIC_UNAVAILABLE))
  assert.ok(!dumped.includes('59999'))
  assert.ok(!dumped.includes('11434'))
})

test('streaming chat error with Ollama down does not leak OLLAMA_HOST', async () => {
  process.env.OLLAMA_HOST = INTERNAL_HOST
  const res = await authFetch('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'ollama:dolphin-llama3:8b',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      parseltongue: false,
      stm_modules: [],
    }),
  })
  const text = await res.text()
  assert.ok(text.includes(OLLAMA_PUBLIC_UNAVAILABLE))
  assert.ok(!text.includes('59999'))
  assert.ok(!text.includes('11434'))
})

test('ollama: ids do not enter ULTRAPLINIAN routing', async () => {
  process.env.OLLAMA_HOST = INTERNAL_HOST
  const res = await authFetch('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'ollama:dolphin-llama3:8b',
      messages: [{ role: 'user', content: 'hi' }],
      parseltongue: false,
      stm_modules: [],
    }),
  })
  const json = await res.json()
  assert.equal(res.status, 503)
  assert.equal(json.error.code, 'ollama_unavailable')
  assert.notEqual(json.error.code, 'race_failed')
  assert.notEqual(json.error.code, 'missing_api_key')
})

test('GET /v1/providers is cached and does not consume the free lifetime quota', async () => {
  mockOllama = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      tagsHits++
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: 'dolphin-llama3:8b' }] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>(resolve => mockOllama!.listen(0, '127.0.0.1', () => resolve()))
  const port = (mockOllama.address() as AddressInfo).port
  process.env.OLLAMA_HOST = `http://127.0.0.1:${port}`

  const first = await authFetch('/v1/providers')
  const second = await authFetch('/v1/providers')
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal(tagsHits, 1, 'second GET must be served from the status cache')

  for (let i = 0; i < 4; i++) {
    const r = await authFetch('/v1/providers')
    assert.equal(r.status, 200)
  }
  const autotune = await authFetch('/v1/autotune/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Pourquoi le ciel est-il bleu ?' }),
  })
  assert.equal(autotune.status, 200, 'provider probes must not exhaust the free chat quota')
})
