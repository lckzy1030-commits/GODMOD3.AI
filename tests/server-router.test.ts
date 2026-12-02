import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { complete, getServerProvider } from '../api/lib/server-router'

const realFetch = globalThis.fetch
after(() => { globalThis.fetch = realFetch })

test('Ollama models never fall through to OpenRouter', async () => {
  let openrouter = 0
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('openrouter.ai')) {
      openrouter++
      return new Response('no', { status: 500 })
    }
    throw new TypeError('fetch failed')
  }) as typeof fetch

  assert.equal(getServerProvider('ollama:dolphin-llama3:8b').id, 'ollama')
  await assert.rejects(
    () => complete({ model: 'ollama:x', messages: [{ role: 'user', content: 'hi' }] }),
    (err: any) => err.code === 'ollama_unavailable' && openrouter === 0,
  )
})
