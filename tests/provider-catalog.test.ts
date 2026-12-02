import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { fetchProviderCatalog, resetProviderCatalogCache } from '../src/lib/provider-catalog'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  resetProviderCatalogCache()
})

test('fetchProviderCatalog reuses one in-flight GET and the TTL cache', async () => {
  let hits = 0
  globalThis.fetch = (async () => {
    hits++
    return new Response(JSON.stringify({ providers: [{ id: 'ollama', available: false }] }), { status: 200 })
  }) as typeof fetch

  const a = fetchProviderCatalog('http://api.example', 'k')
  const b = fetchProviderCatalog('http://api.example', 'k')
  await Promise.all([a, b])
  assert.equal(hits, 1)
  await fetchProviderCatalog('http://api.example', 'k')
  assert.equal(hits, 1)
})
