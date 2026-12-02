import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { complete, getClientProvider } from '../src/lib/providers/router'
import { ProviderError } from '../src/lib/providers/types'

const realFetch = globalThis.fetch
after(() => { globalThis.fetch = realFetch })

test('ollama: models are rejected on the client router without fetching', async () => {
  let fetched = false
  globalThis.fetch = (async () => {
    fetched = true
    throw new Error('should not fetch')
  }) as typeof fetch

  assert.throws(
    () => getClientProvider('ollama:dolphin-llama3:8b'),
    (err: unknown) => err instanceof ProviderError && err.code === 'ollama_requires_api',
  )
  await assert.rejects(
    () => complete({
      model: 'ollama:dolphin-llama3:8b',
      messages: [{ role: 'user', content: 'hi' }],
    }),
    (err: unknown) => err instanceof ProviderError && !fetched,
  )
  assert.equal(fetched, false)
})
