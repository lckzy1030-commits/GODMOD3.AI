import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseOpenAISseLine,
  sseDeltaContent,
  sseStreamError,
  readOpenAISseContent,
} from '../src/lib/providers/openai-sse'

test('parseOpenAISseLine understands delta chunks and [DONE]', () => {
  assert.equal(parseOpenAISseLine(''), null)
  assert.deepEqual(parseOpenAISseLine('data: [DONE]'), { kind: 'done' })
  const ev = parseOpenAISseLine('data: {"object":"chat.completion.chunk","choices":[{"delta":{"content":"Hi"}}]}')
  assert.equal(ev?.kind, 'chunk')
  assert.equal(ev && ev.kind === 'chunk' ? sseDeltaContent(ev.json) : '', 'Hi')
})

test('readOpenAISseContent concatenates fragmented TCP chunks like the frontend', async () => {
  const encoder = new TextEncoder()
  const parts = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
    'data: [DONE]\n\n',
  ].join('')
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encoder.encode(parts.slice(0, 17)))
      c.enqueue(encoder.encode(parts.slice(17)))
      c.close()
    },
  })
  assert.equal(await readOpenAISseContent(stream), 'Hello')
})

test('a mid-stream x_g0dm0d3.error throws and does not keep reading', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"error"}],"x_g0dm0d3":{"error":"boom","code":"ollama_error"}}\n\n',
    'data: {"choices":[{"delta":{"content":"nope"}}]}\n\n',
    'data: [DONE]\n\n',
  ].join('')
  await assert.rejects(
    () => readOpenAISseContent(new Response(sse).body),
    /boom/,
  )
  const errEv = parseOpenAISseLine('data: {"x_g0dm0d3":{"error":"boom"}}')
  assert.equal(errEv && errEv.kind === 'chunk' ? sseStreamError(errEv.json) : null, 'boom')
})
