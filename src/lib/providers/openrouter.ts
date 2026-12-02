import { formatAPIError } from './openrouter-errors'
import type { CompleteRequest, LLMProvider, ModelInfo } from './types'
import { parseModelRef } from './parse-model'

export const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions'
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'

const OPENROUTER_HEADERS = {
  'Content-Type': 'application/json',
  'HTTP-Referer': 'https://godmod3.ai',
  'X-Title': 'GODMOD3.AI',
} as const

function samplingBody(req: CompleteRequest, stream: boolean): Record<string, unknown> {
  const s = req.sampling
  const body: Record<string, unknown> = {
    model: parseModelRef(req.model).model,
    messages: req.messages,
    temperature: s?.temperature ?? 0.7,
    max_tokens: s?.maxTokens ?? 4096,
  }
  if (stream) body.stream = true
  if (s?.topP !== undefined) body.top_p = s.topP
  if (s?.topK !== undefined) body.top_k = s.topK
  if (s?.frequencyPenalty !== undefined) body.frequency_penalty = s.frequencyPenalty
  if (s?.presencePenalty !== undefined) body.presence_penalty = s.presencePenalty
  if (s?.repetitionPenalty !== undefined) body.repetition_penalty = s.repetitionPenalty
  if (req.noLog) body.provider = { allow_fallbacks: false }
  return body
}

function authHeaders(apiKey: string, xTitle = 'GODMOD3.AI'): Record<string, string> {
  return { ...OPENROUTER_HEADERS, 'X-Title': xTitle, Authorization: `Bearer ${apiKey}` }
}

export const openRouterProvider: LLMProvider = {
  id: 'openrouter',

  async listModels(apiKey?: string): Promise<ModelInfo[]> {
    if (!apiKey) throw new Error('Failed to fetch models')
    const response = await fetch(OPENROUTER_MODELS_URL, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://godmod3.ai',
        'X-Title': 'GODMOD3.AI',
      },
    })
    if (!response.ok) throw new Error('Failed to fetch models')
    const data = await response.json()
    return (data.data as { id: string }[]).map(m => ({
      id: m.id,
      name: m.id,
      provider: 'openrouter' as const,
    }))
  },

  async complete(req: CompleteRequest): Promise<string> {
    if (!req.apiKey) {
      throw new Error('No API key set. Go to Settings → API Key and enter your OpenRouter key from [openrouter.ai/keys](https://openrouter.ai/keys).')
    }
    const response = await fetch(OPENROUTER_API_URL, {
      method: 'POST',
      headers: authHeaders(req.apiKey, req.xTitle),
      body: JSON.stringify(samplingBody(req, false)),
      signal: req.signal,
    })
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}))
      const raw = (errorData as any).error?.message || `HTTP ${response.status}`
      throw new Error(req.errorStyle === 'raw' ? raw : formatAPIError(response.status, (errorData as any).error?.message))
    }
    const data = await response.json()
    if (!data.choices || data.choices.length === 0) {
      throw new Error('No response from model')
    }
    return data.choices[0].message.content
  },

  async *completeStream(req: CompleteRequest): AsyncGenerator<string, void, unknown> {
    if (!req.apiKey) {
      throw new Error('No API key set. Go to Settings → API Key and enter your OpenRouter key from [openrouter.ai/keys](https://openrouter.ai/keys).')
    }
    const response = await fetch(OPENROUTER_API_URL, {
      method: 'POST',
      headers: authHeaders(req.apiKey, req.xTitle),
      body: JSON.stringify(samplingBody(req, true)),
      signal: req.signal,
    })
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}))
      throw new Error(formatAPIError(response.status, (errorData as any).error?.message))
    }
    const reader = response.body?.getReader()
    if (!reader) throw new Error('No response body')
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed || trimmed === 'data: [DONE]') continue
          if (!trimmed.startsWith('data: ')) continue
          try {
            const json = JSON.parse(trimmed.slice(6))
            const content = json.choices?.[0]?.delta?.content
            if (content) yield content
          } catch {
            // Skip invalid JSON
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  },
}
