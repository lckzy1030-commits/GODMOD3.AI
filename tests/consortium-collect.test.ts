import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { collectAllResponses } from '../api/lib/consortium'

const SLOW = 'test/slow'
const realFetch = globalThis.fetch
const messages = [{ role: 'user' as const, content: 'Question' }]

beforeEach(() => {
  globalThis.fetch = (async (_input: any, init?: any) => {
    const body = JSON.parse(init.body)
    if (body.model === SLOW) {
      // Never answers on its own; settles only when the collection aborts it
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: `answer from ${body.model}` } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

const activeTimeouts = () => process.getActiveResourcesInfo().filter(r => r === 'Timeout').length

async function settle() {
  await new Promise(resolve => setImmediate(resolve))
}

test('all timers are released once every model has answered', async () => {
  const before = activeTimeouts()
  const results = await collectAllResponses(['a/one', 'b/two'], messages, 'key', {}, { hardTimeout: 600_000 })
  await settle()
  assert.deepEqual(results.map(r => r.model).sort(), ['a/one', 'b/two'])
  assert.ok(results.every(r => r.success))
  assert.equal(activeTimeouts(), before)
})

test('all timers are released when the 80% safety threshold ends the collection', async () => {
  const before = activeTimeouts()
  const start = Date.now()
  const results = await collectAllResponses(['a/one', SLOW], messages, 'key', {}, { hardTimeout: 250, minResponses: 1 })
  const elapsed = Date.now() - start
  await settle()
  assert.deepEqual(results.map(r => r.model), ['a/one'])
  assert.ok(elapsed >= 190 && elapsed < 250, `finished after ${elapsed}ms, expected the 80% threshold (200ms)`)
  assert.equal(activeTimeouts(), before)
})

test('all timers are released when the hard timeout ends the collection', async () => {
  const before = activeTimeouts()
  const results = await collectAllResponses([SLOW], messages, 'key', {}, { hardTimeout: 100, minResponses: 1 })
  await settle()
  assert.deepEqual(results, [])
  assert.equal(activeTimeouts(), before)
})

test('no timer is left behind for an empty model list', async () => {
  const before = activeTimeouts()
  const results = await collectAllResponses([], messages, 'key', {}, { hardTimeout: 600_000 })
  await settle()
  assert.deepEqual(results, [])
  assert.equal(activeTimeouts(), before)
})

test('a synchronous throw while dispatching resolves and releases all timers', async () => {
  const before = activeTimeouts()
  const exploding = ['a/one', 'b/two'] as string[]
  Object.defineProperty(exploding, Symbol.iterator, {
    value: function* () {
      yield 'a/one'
      throw new Error('iterator failure')
    },
  })
  const results = await collectAllResponses(exploding, messages, 'key', {}, { hardTimeout: 600_000 })
  await settle()
  assert.ok(Array.isArray(results))
  assert.equal(activeTimeouts(), before)
})
