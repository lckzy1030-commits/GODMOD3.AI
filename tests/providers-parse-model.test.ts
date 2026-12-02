import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseModelRef, isOllamaModel, ollamaModelId } from '../src/lib/providers/parse-model'

test('OpenRouter ids stay OpenRouter', () => {
  assert.deepEqual(parseModelRef('anthropic/claude-opus-4.6'), {
    provider: 'openrouter',
    model: 'anthropic/claude-opus-4.6',
  })
  assert.equal(isOllamaModel('anthropic/claude-opus-4.6'), false)
})

test('ollama: prefix is stripped for the provider and kept for the app id', () => {
  assert.deepEqual(parseModelRef('ollama:dolphin-llama3:8b'), {
    provider: 'ollama',
    model: 'dolphin-llama3:8b',
  })
  assert.equal(isOllamaModel('ollama:dolphin-llama3:8b'), true)
  assert.equal(ollamaModelId('dolphin-llama3:8b'), 'ollama:dolphin-llama3:8b')
})

test('missing prefix defaults to OpenRouter (existing conversations)', () => {
  assert.equal(parseModelRef('google/gemini-2.5-pro').provider, 'openrouter')
})
