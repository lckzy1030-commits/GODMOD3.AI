import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  ollamaProvider,
  OllamaUnavailableError,
  OllamaModelNotFoundError,
  DEFAULT_OLLAMA_HOST,
  publicOllamaErrorMessage,
  OLLAMA_PUBLIC_UNAVAILABLE,
} from '../api/lib/providers/ollama'

const realFetch = globalThis.fetch
let calls: { url: string; init: any }[] = []

beforeEach(() => {
  calls = []
  delete process.env.OLLAMA_HOST
})

afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.OLLAMA_HOST
})

function mockFetch(handler: (url: string, init: any) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url
    calls.push({ url, init })
    return handler(url, init)
  }) as typeof fetch
}

const req = {
  model: 'ollama:dolphin-llama3:8b',
  messages: [
    { role: 'system' as const, content: 'sys' },
    { role: 'user' as const, content: 'hi' },
  ],
  sampling: { temperature: 0.2, maxTokens: 64, repetitionPenalty: 1.05, topK: 20 },
  providerOptions: { numCtx: 4096, minP: 0.05, keepAlive: '10m' },
}

test('complete POSTs native /api/chat with mapped options, never an OpenRouter URL', async () => {
  mockFetch(() => new Response(JSON.stringify({ message: { content: 'bonjour' }, done: true }), { status: 200 }))
  assert.equal(await ollamaProvider.complete(req), 'bonjour')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${DEFAULT_OLLAMA_HOST}/api/chat`)
  assert.ok(!calls[0].url.includes('openrouter'))
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.model, 'dolphin-llama3:8b')
  assert.equal(body.stream, false)
  assert.equal(body.keep_alive, '10m')
  assert.deepEqual(body.messages, req.messages)
  assert.equal(body.options.temperature, 0.2)
  assert.equal(body.options.num_predict, 64)
  assert.equal(body.options.repeat_penalty, 1.05)
  assert.equal(body.options.top_k, 20)
  assert.equal(body.options.num_ctx, 4096)
  assert.equal(body.options.min_p, 0.05)
})

test('completeStream concatenates fragmented NDJSON and stops on done', async () => {
  const ndjson = [
    '{"message":{"content":"Hel"}}',
    '{"message":{"content":"lo"},"done":false}',
    '{"message":{"content":"!"},"done":true}',
  ].join('\n') + '\n'
  mockFetch(() => new Response(ndjson, { status: 200 }))
  const parts: string[] = []
  for await (const p of ollamaProvider.completeStream(req)) parts.push(p)
  assert.deepEqual(parts, ['Hel', 'lo', '!'])
})

test('completeStream yields across chunk boundaries (split JSON line)', async () => {
  const encoder = new TextEncoder()
  const chunks = [
    encoder.encode('{"message":{"con'),
    encoder.encode('tent":"A"}}\n{"message":{"content":"B"},"done":true}\n'),
  ]
  mockFetch(() => new Response(new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch)
      c.close()
    },
  })))
  const parts: string[] = []
  for await (const p of ollamaProvider.completeStream(req)) parts.push(p)
  assert.deepEqual(parts, ['A', 'B'])
})

test('connection failure is OllamaUnavailableError, not an OpenRouter call', async () => {
  mockFetch(() => { throw new TypeError('fetch failed') })
  await assert.rejects(() => ollamaProvider.complete(req), (err: unknown) => {
    return err instanceof OllamaUnavailableError
      && err.code === 'ollama_unavailable'
      && err.message === OLLAMA_PUBLIC_UNAVAILABLE
      && !err.message.includes('11434')
  })
  assert.ok(calls[0].url.startsWith(DEFAULT_OLLAMA_HOST))
})

test('publicOllamaErrorMessage never includes OLLAMA_HOST', () => {
  process.env.OLLAMA_HOST = 'http://10.0.0.8:11434'
  const err = new OllamaUnavailableError(process.env.OLLAMA_HOST)
  const text = publicOllamaErrorMessage(err)
  assert.equal(text, OLLAMA_PUBLIC_UNAVAILABLE)
  assert.ok(!text.includes('192.0.2.8'))
  assert.ok(!text.includes('11434'))
})

test('404 is OllamaModelNotFoundError', async () => {
  mockFetch(() => new Response('model "x" not found', { status: 404 }))
  await assert.rejects(() => ollamaProvider.complete(req), (err: unknown) => {
    return err instanceof OllamaModelNotFoundError && err.code === 'ollama_model_not_found'
  })
})

test('error object in the NDJSON stream throws and does not continue', async () => {
  mockFetch(() => new Response('{"message":{"content":"Hi"}}\n{"error":"boom"}\n{"message":{"content":"nope"},"done":true}\n', { status: 200 }))
  const parts: string[] = []
  await assert.rejects(async () => {
    for await (const p of ollamaProvider.completeStream(req)) parts.push(p)
  }, /boom/)
  assert.deepEqual(parts, ['Hi'])
})

test('abort stops the stream', async () => {
  const ctrl = new AbortController()
  mockFetch((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
  }))
  const p = ollamaProvider.complete({ ...req, signal: ctrl.signal })
  ctrl.abort()
  await assert.rejects(p, (err: any) => err.name === 'AbortError' || /abort/i.test(err.message))
})

test('listModels maps /api/tags to ollama: ids', async () => {
  mockFetch(() => new Response(JSON.stringify({ models: [{ name: 'dolphin-llama3:8b' }] }), { status: 200 }))
  const list = await ollamaProvider.listModels()
  assert.deepEqual(list.map(m => m.id), ['ollama:dolphin-llama3:8b'])
  assert.equal(calls[0].url, `${DEFAULT_OLLAMA_HOST}/api/tags`)
})

test('OLLAMA_HOST is read from the environment, never from the request', async () => {
  process.env.OLLAMA_HOST = 'http://10.0.0.8:11434'
  mockFetch(() => new Response(JSON.stringify({ message: { content: 'ok' }, done: true }), { status: 200 }))
  await ollamaProvider.complete({ ...req, providerOptions: { keepAlive: 'http://evil.example' as any } })
  assert.equal(calls[0].url, 'http://10.0.0.8:11434/api/chat')
})
