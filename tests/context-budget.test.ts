import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  estimateTokens,
  fitOllamaContext,
  historyForProvider,
  STOPPED_PLACEHOLDER,
  type BudgetMessage,
} from '../src/lib/context-budget'
import { DOLPHIN_SYSTEM_PROMPT } from '../api/lib/dolphin-prompt'
import { OLLAMA_NUM_CTX } from '../api/lib/ollama-sampling'
import { startChatFixture, type ChatFixture } from './helpers/chat-fixture'

const system: BudgetMessage[] = [{ role: 'system', content: 'S'.repeat(400) }]

test('thirty turns keep the latest user message and drop the oldest', () => {
  const messages = [...system]
  for (let i = 0; i < 30; i++) {
    messages.push({ role: 'user', content: `OLD-${i} ` + 'a'.repeat(400) })
    messages.push({ role: 'assistant', content: `ANS-${i} ` + 'b'.repeat(400) })
  }
  messages.push({ role: 'assistant', content: STOPPED_PLACEHOLDER })
  messages.push({ role: 'assistant', content: '**Error:** connection reset' })
  messages.push({ role: 'user', content: 'LAST-USER-QUESTION' })

  const fitted = fitOllamaContext({ messages, numCtx: 4096, numPredict: 1024 })
  assert.equal(fitted.ok, true)
  if (!fitted.ok) return
  const text = fitted.messages.map(m => m.content).join('\n')
  assert.equal(fitted.messages.at(-1)?.content, 'LAST-USER-QUESTION')
  assert.equal(text.includes('OLD-0'), false)
  assert.equal(text.includes(STOPPED_PLACEHOLDER), false)
  assert.equal(text.includes('**Error:**'), false)
  assert.ok(fitted.messages.some(m => m.role === 'system'))
})

test('a last user message that does not fit is reported and left intact', () => {
  const huge = 'Q'.repeat(20000)
  const messages: BudgetMessage[] = [...system, { role: 'user', content: huge }]
  const fitted = fitOllamaContext({ messages, numCtx: 4096, numPredict: 1024 })
  assert.equal(fitted.ok, false)
  if (fitted.ok) return
  assert.equal(fitted.code, 'context_budget_exceeded')
  assert.equal(fitted.lastUserTokens, estimateTokens(huge))
  assert.ok(fitted.budget < fitted.lastUserTokens)
  assert.equal(messages[1].content, huge)
})

test('the reserved reply is the requested num_predict, so a larger max shrinks history', () => {
  const filler = 'a'.repeat(4000)
  const messages: BudgetMessage[] = [
    ...system,
    { role: 'user', content: 'OLD ' + filler },
    { role: 'assistant', content: 'ANS ' + filler },
    { role: 'user', content: 'LAST ' + 'b'.repeat(2000) },
  ]
  const roomy = fitOllamaContext({ messages, numCtx: 4096, numPredict: 128 })
  const tight = fitOllamaContext({ messages, numCtx: 4096, numPredict: 2048 })
  assert.equal(roomy.ok, true)
  assert.equal(tight.ok, true)
  if (!roomy.ok || !tight.ok) return
  assert.equal(roomy.messages.some(m => m.content.startsWith('OLD ')), true)
  assert.equal(tight.messages.some(m => m.content.startsWith('OLD ')), false)
  assert.equal(tight.messages.at(-1)?.content.startsWith('LAST '), true)
})

test('OpenRouter history keeps placeholders; Ollama history drops them', () => {
  const history = [
    { role: 'user', content: 'question' },
    { role: 'assistant', content: STOPPED_PLACEHOLDER },
    { role: 'assistant', content: '**Error:** nope' },
    { role: 'assistant', content: 'a real answer' },
  ]
  assert.equal(historyForProvider(history, 'openrouter').length, 4)
  const ollama = historyForProvider(history, 'ollama')
  assert.deepEqual(ollama.map(m => m.content), ['question', 'a real answer'])
})

let fx: ChatFixture

before(async () => {
  fx = await startChatFixture('context-budget-key')
})

after(async () => {
  await fx.close()
})

test('Ollama rejects an oversized last user message instead of dropping it', async () => {
  const systemTokens = estimateTokens(DOLPHIN_SYSTEM_PROMPT)
  const budget2048 = OLLAMA_NUM_CTX - 2048 - systemTokens
  const budget1024 = OLLAMA_NUM_CTX - 1024 - systemTokens
  assert.ok(budget2048 > 100)
  const oversized = 'Q'.repeat((budget2048 + 1) * 4)
  assert.ok(estimateTokens(oversized) > budget2048)
  assert.ok(estimateTokens(oversized) <= budget1024)

  fx.ollamaBodies.length = 0
  const rejected = await fx.post({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: oversized }],
    max_tokens: 2048,
  })
  const errorBody = await rejected.json()
  assert.equal(rejected.status, 400)
  assert.equal(errorBody.error.code, 'context_budget_exceeded')
  assert.match(errorBody.error.message, /not shortened or removed/)
  assert.equal(fx.ollamaBodies.length, 0)

  const accepted = await fx.post({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: oversized }],
  })
  assert.equal(accepted.status, 200)
  await accepted.text()
  const sent = fx.ollamaBodies.at(-1).messages.filter((m: any) => m.role === 'user').at(-1).content
  assert.equal(sent, oversized)
})

test('Ollama drops old turns and placeholders; OpenRouter keeps both', async () => {
  const messages: { role: string; content: string }[] = []
  for (let i = 0; i < 20; i++) {
    messages.push({ role: 'user', content: `OLD-${i} ` + 'a'.repeat(800) })
    messages.push({ role: 'assistant', content: `ANS-${i} ` + 'b'.repeat(800) })
  }
  messages.push({ role: 'assistant', content: STOPPED_PLACEHOLDER })
  messages.push({ role: 'assistant', content: '**Error:** connection reset' })
  messages.push({ role: 'user', content: 'LAST-USER-QUESTION' })

  fx.ollamaBodies.length = 0
  const ollama = await fx.post({
    model: 'ollama:dolphin-llama3:8b',
    messages,
  })
  assert.equal(ollama.status, 200)
  await ollama.text()
  const ollamaText = fx.ollamaBodies.at(-1).messages.map((m: any) => m.content).join('\n')
  assert.match(ollamaText, /LAST-USER-QUESTION/)
  assert.doesNotMatch(ollamaText, /OLD-0/)
  assert.doesNotMatch(ollamaText, /Response stopped by user/)
  assert.doesNotMatch(ollamaText, /\*\*Error:\*\*/)

  fx.openrouterBodies.length = 0
  const openrouter = await fx.post({
    model: 'nousresearch/hermes-4-70b',
    messages,
  })
  assert.equal(openrouter.status, 200)
  await openrouter.text()
  const openrouterText = fx.openrouterBodies.at(-1).messages.map((m: any) => m.content).join('\n')
  assert.match(openrouterText, /OLD-0/)
  assert.match(openrouterText, /Response stopped by user/)
  assert.match(openrouterText, /\*\*Error:\*\*/)
  assert.match(openrouterText, /LAST-USER-QUESTION/)
})
