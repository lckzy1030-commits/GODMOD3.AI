import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createApp } from '../api/app'
import { readOpenAISseContent } from '../src/lib/providers/openai-sse'
import { sendMessageViaProxy } from '../src/lib/openrouter'

const realFetch = globalThis.fetch
let apiServer: Server
let ollamaServer: Server
let baseUrl: string
let ollamaCalls = 0
let openrouterCalls = 0
type OllamaMode = 'ok' | 'fragmented' | 'mid-error' | 'hang'
let ollamaMode: OllamaMode = 'ok'

before(async () => {
  delete process.env.OPENROUTER_API_KEY
  process.env.GODMODE_API_KEY = 'ollama-test-key'
  process.env.GODMODE_TIER_KEYS = 'enterprise:ollama-test-key'

  ollamaServer = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: 'dolphin-llama3:8b' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/api/chat') {
      ollamaCalls++
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c as Buffer))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
        if (!body.stream) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ message: { content: 'local-ok' }, done: true }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        if (ollamaMode === 'mid-error') {
          res.write('{"message":{"content":"Hi"}}\n')
          res.write('{"error":"gpu exploded"}\n')
          res.end()
          return
        }
        if (ollamaMode === 'hang') {
          res.write('{"message":{"content":"Hi"}}\n')
          req.on('close', () => { try { res.end() } catch { /* */ } })
          return
        }
        if (ollamaMode === 'fragmented') {
          res.write('{"message":{"con')
          setImmediate(() => {
            res.write('tent":"Hel"}}\n{"message":{"content":"lo"},"done":true}\n')
            res.end()
          })
          return
        }
        res.write('{"message":{"content":"Hel"}}\n')
        res.write('{"message":{"content":"lo"}}\n')
        res.write('{"done":true}\n')
        res.end()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>(resolve => ollamaServer.listen(0, '127.0.0.1', () => resolve()))
  const ollamaPort = (ollamaServer.address() as AddressInfo).port
  process.env.OLLAMA_HOST = `http://127.0.0.1:${ollamaPort}`

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (String(url).includes('openrouter.ai')) {
      openrouterCalls++
      throw new Error('OpenRouter must not be called for Ollama')
    }
    return realFetch(input, init)
  }) as typeof fetch

  apiServer = createApp().listen(0, '127.0.0.1')
  await new Promise(resolve => apiServer.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`
})

after(() => {
  globalThis.fetch = realFetch
  delete process.env.OLLAMA_HOST
  apiServer.close()
  ollamaServer.close()
  delete process.env.GODMODE_API_KEY
  delete process.env.GODMODE_TIER_KEYS
})

beforeEach(() => {
  ollamaCalls = 0
  openrouterCalls = 0
  ollamaMode = 'ok'
})

function postChat(body: Record<string, unknown>, init: RequestInit = {}) {
  return realFetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ollama-test-key',
      ...(init.headers || {}),
    },
    body: JSON.stringify(body),
    signal: init.signal,
  })
}

const ollamaBody = {
  model: 'ollama:dolphin-llama3:8b',
  messages: [{ role: 'user', content: 'hi' }],
  parseltongue: false,
  stm_modules: [] as string[],
}

test('Ollama completions work without OPENROUTER_API_KEY and never hit OpenRouter', async () => {
  const res = await postChat(ollamaBody)
  const json: any = await res.json()
  assert.equal(res.status, 200, JSON.stringify(json))
  assert.equal(json.choices[0].message.content, 'local-ok')
  assert.equal(openrouterCalls, 0)
  assert.ok(ollamaCalls >= 1)
})

test('OpenRouter models still require a key', async () => {
  const res = await postChat({
    model: 'anthropic/claude-opus-4.6',
    messages: [{ role: 'user', content: 'hi' }],
  })
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error.code, 'missing_api_key')
  assert.equal(openrouterCalls, 0)
})

test('Ollama stream is OpenAI SSE, not NDJSON, and ends with [DONE]', async () => {
  const res = await postChat({ ...ollamaBody, stream: true })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/)
  const text = await res.text()
  assert.ok(!text.includes('"message":{"content"'), 'must not leak Ollama NDJSON')
  assert.ok(text.includes('chat.completion.chunk'))
  assert.ok(text.includes('data: [DONE]'))
  const deltas = [...text.matchAll(/"delta":\{"content":"([^"]*)"\}/g)].map(m => m[1])
  assert.deepEqual(deltas, ['Hel', 'lo'])
  assert.equal(openrouterCalls, 0)
})

test('fragmented Ollama NDJSON is rewritten to SSE the frontend parser accepts', async () => {
  ollamaMode = 'fragmented'
  const res = await postChat({ ...ollamaBody, stream: true })
  const text = await readOpenAISseContent(res.body)
  assert.equal(text, 'Hello')
  assert.equal(openrouterCalls, 0)
})

test('mid-stream Ollama error becomes SSE error + [DONE] and does not start OpenRouter', async () => {
  ollamaMode = 'mid-error'
  const res = await postChat({ ...ollamaBody, stream: true })
  const text = await res.text()
  assert.match(text, /gpu exploded/)
  assert.match(text, /"finish_reason":"error"/)
  assert.ok(text.includes('data: [DONE]'))
  assert.equal(openrouterCalls, 0)
  assert.equal(ollamaCalls, 1)
  await assert.rejects(
    () => readOpenAISseContent(new Response(text).body),
    /gpu exploded/,
  )
})

test('client abort does not start a second OpenRouter generation', async () => {
  ollamaMode = 'hang'
  const ctrl = new AbortController()
  const res = await postChat({ ...ollamaBody, stream: true }, { signal: ctrl.signal })
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  const first = await reader.read()
  assert.equal(first.done, false)
  ctrl.abort()
  await assert.rejects(
    async () => {
      while (true) {
        const { done } = await reader.read()
        if (done) throw new Error('stream closed without abort')
      }
    },
    (err: any) => err.name === 'AbortError' || /abort/i.test(String(err)),
  )
  assert.equal(openrouterCalls, 0)
})

test('sendMessageViaProxy consumes the same SSE the browser expects', async () => {
  const prev = globalThis.fetch
  globalThis.fetch = realFetch
  try {
    const text = await sendMessageViaProxy({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'ollama:dolphin-llama3:8b',
      apiBaseUrl: baseUrl,
      godmodeApiKey: 'ollama-test-key',
      stm_modules: [],
    })
    assert.equal(text, 'Hello')
    assert.equal(openrouterCalls, 0)
  } finally {
    globalThis.fetch = prev
  }
})

test('GET /v1/providers is behind GODMOD3 auth and does not expose OLLAMA_HOST', async () => {
  assert.equal((await realFetch(`${baseUrl}/v1/providers`)).status, 401)
  const res = await realFetch(`${baseUrl}/v1/providers`, { headers: { Authorization: 'Bearer ollama-test-key' } })
  assert.equal(res.status, 200)
  const body = await res.json()
  const ollama = body.providers.find((p: any) => p.id === 'ollama')
  assert.equal(ollama.available, true)
  assert.ok(!JSON.stringify(body).includes('11434'))
  assert.ok(!JSON.stringify(body).includes(process.env.OLLAMA_HOST || 'nohost'))
})
