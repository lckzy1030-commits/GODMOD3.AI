import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { sendMessage, streamMessage, getModels, formatAPIError } from '../src/lib/openrouter'
import { OPENROUTER_API_URL, OPENROUTER_MODELS_URL } from '../src/lib/providers/openrouter'

const realFetch = globalThis.fetch
let calls: { url: string; init: any }[] = []

beforeEach(() => {
  calls = []
})

afterEach(() => {
  globalThis.fetch = realFetch
})

function mockFetch(handler: (url: string, init: any) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url
    calls.push({ url, init })
    return handler(url, init)
  }) as typeof fetch
}

const messages = [{ role: 'user' as const, content: 'Hi' }]

test('sendMessage POSTs the current OpenRouter URL, headers and body', async () => {
  mockFetch(() => new Response(JSON.stringify({
    choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

  const text = await sendMessage({
    messages, model: 'anthropic/claude-opus-4.6', apiKey: 'sk-or-test',
    temperature: 0.4, maxTokens: 128, top_p: 0.9, noLog: true,
  })
  assert.equal(text, 'Hello')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, OPENROUTER_API_URL)
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-or-test')
  assert.equal(calls[0].init.headers['HTTP-Referer'], 'https://godmod3.ai')
  assert.equal(calls[0].init.headers['X-Title'], 'GODMOD3.AI')
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.model, 'anthropic/claude-opus-4.6')
  assert.equal(body.temperature, 0.4)
  assert.equal(body.max_tokens, 128)
  assert.equal(body.top_p, 0.9)
  assert.equal(body.top_k, undefined)
  assert.deepEqual(body.provider, { allow_fallbacks: false })
})

test('sendMessage maps 401 through formatAPIError', async () => {
  mockFetch(() => new Response(JSON.stringify({ error: { message: 'unauthorized' } }), { status: 401 }))
  await assert.rejects(
    () => sendMessage({ messages, model: 'x', apiKey: 'bad' }),
    (err: Error) => err.message.includes('invalid or expired'),
  )
})

test('formatAPIError texts are unchanged', () => {
  assert.match(formatAPIError(429), /Rate limited by OpenRouter/)
  assert.match(formatAPIError(404), /currently unavailable on OpenRouter/)
})

test('getModels hits /api/v1/models', async () => {
  mockFetch(() => new Response(JSON.stringify({ data: [{ id: 'a' }, { id: 'b' }] }), { status: 200 }))
  assert.deepEqual(await getModels('k'), ['a', 'b'])
  assert.equal(calls[0].url, OPENROUTER_MODELS_URL)
})

test('streamMessage yields delta.content and ignores [DONE]', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
    'data: [DONE]\n\n',
  ].join('')
  mockFetch(() => new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
  const parts: string[] = []
  for await (const p of streamMessage({ messages, model: 'x', apiKey: 'k' })) parts.push(p)
  assert.deepEqual(parts, ['Hel', 'lo'])
})

test('sendMessage without a key throws before fetch', async () => {
  mockFetch(() => { throw new Error('fetch should not run') })
  await assert.rejects(
    () => sendMessage({ messages, model: 'x', apiKey: '' }),
    /No API key set/,
  )
  assert.equal(calls.length, 0)
})
