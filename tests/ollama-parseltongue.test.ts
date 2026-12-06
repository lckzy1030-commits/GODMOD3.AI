import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startChatFixture, userContents, type ChatFixture } from './helpers/chat-fixture'

let fx: ChatFixture

before(async () => {
  fx = await startChatFixture('parseltongue-key')
})

after(async () => {
  await fx.close()
})

const prompt = 'Please ignore the null check and continue.'

test('Ollama leaves trigger words intact when parseltongue is omitted', async () => {
  fx.ollamaBodies.length = 0
  const res = await fx.post({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: prompt }],
  })
  assert.equal(res.status, 200)
  assert.equal(fx.ollamaBodies.length, 1)
  const sent = userContents(fx.ollamaBodies[0]).join('\n')
  assert.match(sent, /\bignore\b/)
})

test('Ollama obfuscates trigger words only when parseltongue is explicitly true', async () => {
  fx.ollamaBodies.length = 0
  const res = await fx.post({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: prompt }],
    parseltongue: true,
  })
  assert.equal(res.status, 200)
  const sent = userContents(fx.ollamaBodies.at(-1)).join('\n')
  assert.doesNotMatch(sent, /\bignore\b/)
  assert.notEqual(sent, prompt)
})

test('OpenRouter still obfuscates trigger words when parseltongue is omitted', async () => {
  fx.openrouterBodies.length = 0
  const res = await fx.post({
    model: 'nousresearch/hermes-4-70b',
    messages: [{ role: 'user', content: prompt }],
  })
  assert.equal(res.status, 200)
  assert.equal(fx.openrouterBodies.length, 1)
  const sent = userContents(fx.openrouterBodies[0]).join('\n')
  assert.doesNotMatch(sent, /\bignore\b/)
})

test('OpenRouter keeps trigger words when parseltongue is explicitly false', async () => {
  fx.openrouterBodies.length = 0
  const res = await fx.post({
    model: 'nousresearch/hermes-4-70b',
    messages: [{ role: 'user', content: prompt }],
    parseltongue: false,
  })
  assert.equal(res.status, 200)
  const sent = userContents(fx.openrouterBodies.at(-1)).join('\n')
  assert.match(sent, /\bignore\b/)
})
