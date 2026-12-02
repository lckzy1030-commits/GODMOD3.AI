import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createHash } from 'node:crypto'
import { createApp } from '../api/app'
import { getDataset } from '../api/lib/dataset'

const realFetch = globalThis.fetch
let server: Server
let baseUrl: string

before(async () => {
  delete process.env.GODMODE_API_KEY
  delete process.env.GODMODE_API_KEYS
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (!url.startsWith('https://openrouter.ai/')) return realFetch(input, init)
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Bruxelles est la capitale de la Belgique.' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  server = createApp().listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(() => {
  globalThis.fetch = realFetch
  server.close()
})

afterEach(() => {
  delete process.env.GODMODE_API_KEYS
})

const auth = (key?: string): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {})

async function contribute(key?: string): Promise<string> {
  const res = await realFetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth(key) },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Quelle est la capitale de la Belgique ?' }],
      openrouter_api_key: 'sk-or-test',
      contribute_to_dataset: true,
    }),
  })
  const body: any = await res.json()
  assert.equal(res.status, 200, JSON.stringify(body))
  const id = body.x_g0dm0d3.dataset.entry_id
  assert.equal(typeof id, 'string')
  return id
}

const remove = (id: string, key?: string) =>
  realFetch(`${baseUrl}/v1/dataset/${id}`, { method: 'DELETE', headers: auth(key) })

test('with auth enabled, only the contributing key can delete its entry', async () => {
  process.env.GODMODE_API_KEYS = 'key-a,key-b'
  const id = await contribute('key-a')

  const noKey = await remove(id)
  assert.equal(noKey.status, 401)

  const otherKey = await remove(id, 'key-b')
  assert.equal(otherKey.status, 404)
  assert.ok(getDataset().some(e => e.id === id), 'entry must survive a foreign delete')

  const owner = await remove(id, 'key-a')
  assert.equal(owner.status, 200)
  assert.deepEqual(await owner.json(), { deleted: true, id })
  assert.ok(!getDataset().some(e => e.id === id))

  assert.equal((await remove(id, 'key-a')).status, 404)
})

test('a foreign entry and a missing entry return the same 404 body', async () => {
  process.env.GODMODE_API_KEYS = 'key-a,key-b'
  const id = await contribute('key-a')
  const foreign = await remove(id, 'key-b')
  const missing = await remove('00000000-0000-0000-0000-000000000000', 'key-b')
  assert.equal(foreign.status, 404)
  assert.equal(missing.status, 404)
  assert.deepEqual(Object.keys(await foreign.json()), Object.keys(await missing.json()))
})

test('without auth configured, deletion keeps working as before', async () => {
  const id = await contribute()
  const res = await remove(id)
  assert.equal(res.status, 200)
  assert.ok(!getDataset().some(e => e.id === id))
})

test('the owner identifier never appears in the exported dataset', async () => {
  process.env.GODMODE_API_KEYS = 'key-a'
  const id = await contribute('key-a')
  const ownerHash = createHash('sha256').update('key-a').digest('hex').slice(0, 16)
  const exported = JSON.stringify(getDataset())
  assert.ok(exported.includes(id))
  assert.ok(!exported.includes(ownerHash), 'owner hash leaked into the dataset')
  assert.ok(!exported.includes('key-a'))
  const entry = getDataset().find(e => e.id === id)!
  assert.deepEqual(
    Object.keys(entry).filter(k => /owner|api_?key/i.test(k)),
    [],
  )
})
