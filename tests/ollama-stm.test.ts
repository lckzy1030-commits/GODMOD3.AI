import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { hedgeReducer, directMode } from '../src/stm/modules'
import { applyClientStm } from '../src/lib/client-stm'
import { startChatFixture, type ChatFixture } from './helpers/chat-fixture'

test('hedge_reducer still strips maybe when called directly', () => {
  const stripped = hedgeReducer.transformer('maybe this works')
  assert.doesNotMatch(stripped, /maybe/i)
  assert.match(stripped, /this works/i)
})

test('the browser applies STM for OpenRouter and skips it for Ollama', () => {
  const modules = [
    { ...hedgeReducer, enabled: true },
    { ...directMode, enabled: true },
  ]
  const raw = 'Sure, maybe this works'
  assert.equal(applyClientStm(raw, modules, 'ollama'), raw)
  const openrouter = applyClientStm(raw, modules, 'openrouter')
  assert.doesNotMatch(openrouter, /maybe/i)
  assert.doesNotMatch(openrouter, /^Sure/i)
})

let fx: ChatFixture

before(async () => {
  fx = await startChatFixture('ollama-stm-key')
})

after(async () => {
  await fx.close()
})

async function completion(body: Record<string, unknown>): Promise<string> {
  const res = await fx.post(body)
  assert.equal(res.status, 200)
  const json = await res.json()
  return json.choices[0].message.content as string
}

test('Ollama keeps uncertainty markers and strips a preamble once', async () => {
  fx.reply.content = 'Sure, maybe this works'
  const kept = await completion({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: 'Réponds.' }],
    stm_modules: ['hedge_reducer', 'direct_mode'],
  })
  assert.equal(kept, 'Maybe this works')

  fx.reply.content = 'Sure, maybe this works'
  const hedgeOnly = await completion({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: 'Réponds.' }],
    stm_modules: ['hedge_reducer'],
  })
  assert.equal(hedgeOnly, 'Sure, maybe this works')
})

test('casual_mode still runs once on Ollama', async () => {
  fx.reply.content = 'However yes'
  const text = await completion({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: 'Réponds.' }],
    stm_modules: ['casual_mode'],
  })
  assert.equal(text, 'But yes')
})

test('OpenRouter still applies hedge_reducer by default', async () => {
  fx.reply.content = 'Sure, maybe this works'
  const text = await completion({
    model: 'nousresearch/hermes-4-70b',
    messages: [{ role: 'user', content: 'Réponds.' }],
  })
  assert.doesNotMatch(text, /maybe/i)
  assert.doesNotMatch(text, /^Sure/i)
})
