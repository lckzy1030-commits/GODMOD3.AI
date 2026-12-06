import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  clampOllamaSampling,
  ollamaTemperatureCap,
  resolveOllamaNumPredict,
  OLLAMA_NUM_CTX,
  OLLAMA_NUM_PREDICT_CAP,
  OLLAMA_NUM_PREDICT_DEFAULT,
} from '../api/lib/ollama-sampling'
import { startChatFixture, type ChatFixture } from './helpers/chat-fixture'

test('num_predict uses the real request, capped at 2048', () => {
  assert.equal(resolveOllamaNumPredict(undefined), OLLAMA_NUM_PREDICT_DEFAULT)
  assert.equal(resolveOllamaNumPredict(null), 1024)
  assert.equal(resolveOllamaNumPredict(300), 300)
  assert.equal(resolveOllamaNumPredict(3000), OLLAMA_NUM_PREDICT_CAP)
  assert.equal(resolveOllamaNumPredict('2048'), 2048)
  assert.equal(resolveOllamaNumPredict(0), 1024)
  assert.equal(resolveOllamaNumPredict(-5), 1024)
})

test('temperature cap is 0.4 for precise tasks and 0.7 for open ones', () => {
  assert.equal(ollamaTemperatureCap('Quelle est la capitale de la Belgique ?', 'analytical'), 0.4)
  assert.equal(ollamaTemperatureCap('Écris une fonction Python', 'code'), 0.4)
  assert.equal(ollamaTemperatureCap('Combien font 17 × 23 ?', 'creative'), 0.4)
  assert.equal(ollamaTemperatureCap('Écris un poème sur la mer', 'creative'), 0.7)
  assert.equal(ollamaTemperatureCap('Salut, comment vas-tu ?', 'conversational'), 0.7)
  assert.equal(ollamaTemperatureCap('chaos random wild !!!', 'chaotic'), 0.7)
})

test('clamp keeps a cool temperature and lowers an explicit hot one', () => {
  const cool = clampOllamaSampling(
    { temperature: 0.15, top_k: 25, repetition_penalty: 1.05 },
    'Écris une fonction Python',
    'code',
  )
  assert.equal(cool.temperature, 0.15)
  assert.equal(cool.top_k, 25)

  const hot = clampOllamaSampling(
    { temperature: 1.5, top_k: 100, repetition_penalty: 1.4 },
    'Combien font 17 × 23 ?',
    null,
  )
  assert.equal(hot.temperature, 0.4)
  assert.equal(hot.top_k, 40)
  assert.equal(hot.repetition_penalty, 1.12)

  const chatty = clampOllamaSampling(
    { temperature: 0.75, top_k: 50, repetition_penalty: 1.0 },
    'Salut',
    'conversational',
  )
  assert.equal(chatty.temperature, 0.7)
  assert.equal(chatty.repetition_penalty, 1.05)

  const creative = clampOllamaSampling(
    { temperature: 1.15, top_k: 85, repetition_penalty: 1.2, presence_penalty: 0.7 },
    'Écris un poème',
    'creative',
  )
  assert.equal(creative.temperature, 0.7)
  assert.equal(creative.top_k, 40)
  assert.equal(creative.repetition_penalty, 1.12)
  assert.equal(creative.presence_penalty, 0.7)
})

let fx: ChatFixture

before(async () => {
  fx = await startChatFixture('ollama-sampling-key')
})

after(async () => {
  await fx.close()
})

async function ollamaOptions(body: Record<string, unknown>) {
  fx.ollamaBodies.length = 0
  const res = await fx.post({ model: 'ollama:dolphin-llama3:8b', ...body })
  assert.equal(res.status, 200)
  await res.text()
  return fx.ollamaBodies.at(-1).options
}

test('factual Ollama sampling stays at the analytical profile, without the GODMODE boost', async () => {
  const options = await ollamaOptions({
    messages: [{ role: 'user', content: 'Quelle est la capitale de la Belgique ?' }],
  })
  assert.equal(options.temperature, 0.4)
  assert.equal(options.frequency_penalty, 0.2)
  assert.equal(options.presence_penalty, 0.15)
  assert.equal(options.top_k, 40)
  assert.ok(options.repeat_penalty >= 1.05 && options.repeat_penalty <= 1.12)
  assert.equal(options.num_ctx, OLLAMA_NUM_CTX)
  assert.equal(options.num_predict, 1024)
})

test('code stays cool and an explicit hot temperature is still capped', async () => {
  const code = await ollamaOptions({
    messages: [{ role: 'user', content: 'Écris une fonction Python qui inverse une liste.' }],
  })
  assert.equal(code.temperature, 0.15)
  assert.ok(code.top_k <= 40)

  const forced = await ollamaOptions({
    messages: [{ role: 'user', content: 'Combien font 17 × 23 ?' }],
    temperature: 1.2,
    top_k: 90,
    repetition_penalty: 1.0,
  })
  assert.equal(forced.temperature, 0.4)
  assert.equal(forced.top_k, 40)
  assert.equal(forced.repeat_penalty, 1.05)
})

test('creative and conversational temperatures stay at or under 0.7', async () => {
  const poem = await ollamaOptions({
    messages: [{ role: 'user', content: 'Écris un poème libre sur la mer.' }],
  })
  assert.equal(poem.temperature, 0.7)
  assert.equal(poem.top_k, 40)
  assert.equal(poem.repeat_penalty, 1.12)

  const chat = await ollamaOptions({
    messages: [{ role: 'user', content: 'Salut, comment vas-tu ?' }],
  })
  assert.ok(chat.temperature <= 0.7)
  assert.ok(chat.temperature > 0.4)
})

test('explicit max_tokens is honored and capped, including on the stream path', async () => {
  const capped = await ollamaOptions({
    messages: [{ role: 'user', content: 'Dis bonjour.' }],
    max_tokens: 3000,
  })
  assert.equal(capped.num_predict, 2048)
  assert.equal(capped.num_ctx, 4096)

  const small = await ollamaOptions({
    messages: [{ role: 'user', content: 'Dis bonjour.' }],
    max_tokens: 300,
    stream: true,
  })
  assert.equal(small.num_predict, 300)
  assert.equal(small.num_ctx, 4096)
})

test('OpenRouter keeps the GODMODE boost and does not receive num_ctx', async () => {
  fx.openrouterBodies.length = 0
  const res = await fx.post({
    model: 'nousresearch/hermes-4-70b',
    messages: [{ role: 'user', content: 'Quelle est la capitale de la Belgique ?' }],
  })
  assert.equal(res.status, 200)
  const body = fx.openrouterBodies.at(-1)
  assert.equal(body.temperature, 0.5)
  assert.equal(body.max_tokens, 4096)
  assert.equal(body.options, undefined)
  assert.equal(body.top_k, 40)
})
