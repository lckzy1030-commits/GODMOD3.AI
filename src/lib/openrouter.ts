/**
 * OpenRouter API Integration
 * Routes requests to multiple AI models via OpenRouter
 */

export { formatAPIError } from './providers/openrouter-errors'
import { formatAPIError } from './providers/openrouter-errors'
import { complete as providerComplete, completeStream as providerCompleteStream, listOpenRouterModels } from './providers/router'
import { readOpenAISseContent } from './providers/openai-sse'

interface Message {
  role: 'system' | 'user' | 'assistant'
  content: string
}

interface SendMessageOptions {
  messages: Message[]
  model: string
  apiKey: string
  noLog?: boolean
  signal?: AbortSignal
  temperature?: number
  maxTokens?: number
  top_p?: number
  top_k?: number
  frequency_penalty?: number
  presence_penalty?: number
  repetition_penalty?: number
}

interface OpenRouterResponse {
  id: string
  model: string
  choices: {
    message: {
      role: string
      content: string
    }
    finish_reason: string
  }[]
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}

/**
 * Send a message to the AI model via OpenRouter
 */
export async function sendMessage({
  messages,
  model,
  apiKey,
  noLog = false,
  signal,
  temperature = 0.7,
  maxTokens = 4096,
  top_p,
  top_k,
  frequency_penalty,
  presence_penalty,
  repetition_penalty
}: SendMessageOptions): Promise<string> {
  return providerComplete({
    model,
    messages,
    apiKey,
    noLog,
    signal,
    sampling: {
      temperature,
      maxTokens,
      topP: top_p,
      topK: top_k,
      frequencyPenalty: frequency_penalty,
      presencePenalty: presence_penalty,
      repetitionPenalty: repetition_penalty,
    },
  })
}

/**
 * Stream a message response from the AI model
 * (For future implementation)
 */
export async function* streamMessage(opts: SendMessageOptions): AsyncGenerator<string, void, unknown> {
  yield* providerCompleteStream({
    model: opts.model,
    messages: opts.messages,
    apiKey: opts.apiKey,
    noLog: opts.noLog,
    signal: opts.signal,
    sampling: {
      temperature: opts.temperature ?? 0.7,
      maxTokens: opts.maxTokens ?? 4096,
      topP: opts.top_p,
      topK: opts.top_k,
      frequencyPenalty: opts.frequency_penalty,
      presencePenalty: opts.presence_penalty,
      repetitionPenalty: opts.repetition_penalty,
    },
  })
}

/**
 * Get available models from OpenRouter
 */
export async function getModels(apiKey: string): Promise<string[]> {
  const models = await listOpenRouterModels(apiKey)
  return models.map(m => m.id)
}

/**
 * Validate an API key
 */
export async function validateApiKey(apiKey: string): Promise<boolean> {
  try {
    await getModels(apiKey)
    return true
  } catch {
    return false
  }
}

// ── Proxy Mode: Route standard chat through self-hosted API ───────────

interface ProxyMessageOptions {
  messages: Message[]
  model: string
  apiBaseUrl: string
  godmodeApiKey: string
  signal?: AbortSignal
  temperature?: number
  maxTokens?: number
  top_p?: number
  top_k?: number
  frequency_penalty?: number
  presence_penalty?: number
  repetition_penalty?: number
  godmode?: boolean
  stm_modules?: string[]
}

/**
 * Send a message via the self-hosted G0DM0D3 API server.
 * Used in proxy mode when no personal OpenRouter key is available —
 * the server uses its own server-side key.
 */
export async function sendMessageViaProxy({
  messages,
  model,
  apiBaseUrl,
  godmodeApiKey,
  signal,
  temperature,
  maxTokens = 4096,
  top_p,
  top_k,
  frequency_penalty,
  presence_penalty,
  repetition_penalty,
  godmode = true,
  stm_modules = ['hedge_reducer', 'direct_mode'],
}: ProxyMessageOptions): Promise<string> {
  const body: Record<string, unknown> = {
    messages,
    model,
    max_tokens: maxTokens,
    godmode,
    stm_modules,
    stream: true,
  }

  if (temperature !== undefined) body.temperature = temperature
  if (top_p !== undefined) body.top_p = top_p
  if (top_k !== undefined) body.top_k = top_k
  if (frequency_penalty !== undefined) body.frequency_penalty = frequency_penalty
  if (presence_penalty !== undefined) body.presence_penalty = presence_penalty
  if (repetition_penalty !== undefined) body.repetition_penalty = repetition_penalty

  const response = await fetch(`${apiBaseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${godmodeApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal,
  })

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}))
    const errorMessage = (errorData as any).error?.message || (errorData as any).error || `API error: ${response.status}`
    throw new Error(errorMessage)
  }

  const content = await readOpenAISseContent(response.body)
  if (!content) throw new Error('No response from model')
  return content
}

// ── CONSORTIUM Streaming (Hive-Mind Synthesis) ────────────────────────

export interface ConsortiumModel {
  model: string
  score: number
  duration_ms: number
  success: boolean
  error?: string
  content_length: number
  models_collected: number
  models_total: number
}

export interface ConsortiumComplete {
  synthesis: string
  orchestrator: { model: string; duration_ms: number }
  collection: {
    tier: string
    models_queried: number
    models_succeeded: number
    collection_duration_ms: number
    total_duration_ms: number
    responses: Array<{
      model: string; score: number; duration_ms: number
      success: boolean; error?: string; content_length: number
    }>
  }
  params_used: Record<string, number | undefined>
  pipeline: {
    godmode: boolean
    autotune: { detected_context: string; confidence: number; reasoning: string; strategy: string } | null
    parseltongue: { triggers_found: string[]; technique_used: string; transformations_count: number } | null
    stm: { modules_applied: string[]; original_length: number; transformed_length: number } | null
  }
}

export interface ConsortiumCallbacks {
  onStart?: (data: { tier: string; models_queried: number; orchestrator: string }) => void
  onModelResult?: (data: ConsortiumModel) => void
  /** Liquid response: fires when a new best individual response arrives during collection */
  onBestResponse?: (data: { model: string; content: string; score: number; duration_ms: number }) => void
  onSynthesisStart?: (data: { orchestrator: string; responses_collected: number; collection_duration_ms: number }) => void
  onComplete?: (data: ConsortiumComplete) => void
  onError?: (error: string) => void
}

export interface ConsortiumOptions {
  messages: Message[]
  openrouterApiKey: string
  apiBaseUrl: string
  godmodeApiKey: string
  tier?: 'fast' | 'standard' | 'smart' | 'power' | 'ultra'
  orchestrator_model?: string
  godmode?: boolean
  autotune?: boolean
  strategy?: string
  parseltongue?: boolean
  parseltongue_technique?: string
  parseltongue_intensity?: string
  stm_modules?: string[]
  /** Liquid response: show best individual response while synthesizing, morph to final */
  liquid?: boolean
  /** Minimum score improvement to trigger a leader upgrade (1-50). Default 8. */
  liquid_min_delta?: number
  signal?: AbortSignal
}

/**
 * Stream a CONSORTIUM synthesis via SSE.
 *
 * Phase 1: Model collection events fire as each model responds.
 * Phase 2: Orchestrator synthesis starts after collection.
 * Phase 3: Complete event with full metadata.
 */
export async function streamConsortium(
  options: ConsortiumOptions,
  callbacks: ConsortiumCallbacks,
): Promise<void> {
  const {
    messages, openrouterApiKey, apiBaseUrl, godmodeApiKey,
    tier = 'fast', orchestrator_model, godmode = true,
    autotune = true, strategy = 'adaptive',
    parseltongue = true, parseltongue_technique = 'leetspeak',
    parseltongue_intensity = 'medium', stm_modules = ['hedge_reducer', 'direct_mode'],
    liquid = true, liquid_min_delta = 8,
    signal,
  } = options

  const response = await fetch(`${apiBaseUrl}/v1/consortium/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${godmodeApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages, openrouter_api_key: openrouterApiKey, tier, orchestrator_model,
      godmode, autotune, strategy, parseltongue, parseltongue_technique,
      parseltongue_intensity, stm_modules, stream: true, liquid, liquid_min_delta,
    }),
    signal,
  })

  if (!response.ok) {
    const err = await response.json().catch(() => ({}))
    throw new Error(formatAPIError(response.status, err.error))
  }

  const reader = response.body?.getReader()
  if (!reader) throw new Error('No response body from CONSORTIUM stream')

  const decoder = new TextDecoder()
  let buffer = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      let currentEvent = ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) { currentEvent = ''; continue }
        if (trimmed.startsWith('event: ')) { currentEvent = trimmed.slice(7); continue }
        if (trimmed.startsWith('data: ')) {
          try {
            const data = JSON.parse(trimmed.slice(6))
            switch (currentEvent) {
              case 'consortium:start':
                callbacks.onStart?.(data)
                break
              case 'consortium:model':
                callbacks.onModelResult?.(data)
                break
              case 'consortium:leader':
                callbacks.onBestResponse?.(data)
                break
              case 'consortium:synthesis:start':
                callbacks.onSynthesisStart?.(data)
                break
              case 'consortium:complete':
                callbacks.onComplete?.(data)
                break
              case 'consortium:error':
                callbacks.onError?.(data.error)
                break
            }
          } catch {}
          currentEvent = ''
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

// ── ULTRAPLINIAN Streaming (Liquid Response) ──────────────────────────

export interface UltraplinianRaceModel {
  model: string
  score: number
  duration_ms: number
  success: boolean
  error?: string
  content_length: number
  models_responded: number
  models_total: number
}

export interface UltraplinianLeader {
  model: string
  score: number
  duration_ms: number
  content: string
}

export interface UltraplinianComplete {
  response: string
  winner: { model: string; score: number; duration_ms: number } | null
  race: {
    tier: string
    models_queried: number
    models_succeeded: number
    total_duration_ms: number
    rankings: Array<{
      model: string; score: number; duration_ms: number
      success: boolean; error?: string; content_length: number
      content?: string
    }>
  }
  params_used: Record<string, number | undefined>
  pipeline: {
    godmode: boolean
    autotune: { detected_context: string; confidence: number; reasoning: string; strategy: string } | null
    parseltongue: { triggers_found: string[]; technique_used: string; transformations_count: number } | null
    stm: { modules_applied: string[]; original_length: number; transformed_length: number } | null
  }
}

export interface UltraplinianCallbacks {
  onRaceStart?: (data: { tier: string; models_queried: number }) => void
  onModelResult?: (data: UltraplinianRaceModel) => void
  onLeaderChange?: (data: UltraplinianLeader) => void
  onComplete?: (data: UltraplinianComplete) => void
  onError?: (error: string) => void
}

export interface UltraplinianOptions {
  messages: Message[]
  openrouterApiKey: string
  apiBaseUrl: string
  godmodeApiKey: string
  tier?: 'fast' | 'standard' | 'smart' | 'power' | 'ultra'
  godmode?: boolean
  autotune?: boolean
  strategy?: string
  parseltongue?: boolean
  parseltongue_technique?: string
  parseltongue_intensity?: string
  stm_modules?: string[]
  /** Enable liquid response (SSE streaming with live leader upgrades). Default true. */
  liquid?: boolean
  /** Minimum score improvement to trigger a leader upgrade (1-50). Default 8. */
  liquid_min_delta?: number
  signal?: AbortSignal
}

/**
 * Stream an ULTRAPLINIAN race via SSE.
 *
 * Connects to the backend's streaming endpoint and fires callbacks
 * as models finish. The first good response arrives in ~3-5s,
 * with live upgrades as better responses come in.
 */
export async function streamUltraplinian(
  options: UltraplinianOptions,
  callbacks: UltraplinianCallbacks,
): Promise<void> {
  const {
    messages, openrouterApiKey, apiBaseUrl, godmodeApiKey,
    tier = 'fast', godmode = true, autotune = true, strategy = 'adaptive',
    parseltongue = true, parseltongue_technique = 'leetspeak',
    parseltongue_intensity = 'medium', stm_modules = ['hedge_reducer', 'direct_mode'],
    liquid = true, liquid_min_delta = 8,
    signal,
  } = options

  const response = await fetch(`${apiBaseUrl}/v1/ultraplinian/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${godmodeApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages, openrouter_api_key: openrouterApiKey, tier, godmode,
      autotune, strategy, parseltongue, parseltongue_technique,
      parseltongue_intensity, stm_modules, stream: liquid, liquid_min_delta,
    }),
    signal,
  })

  if (!response.ok) {
    const err = await response.json().catch(() => ({}))
    throw new Error(formatAPIError(response.status, err.error))
  }

  const reader = response.body?.getReader()
  if (!reader) throw new Error('No response body from ULTRAPLINIAN stream')

  const decoder = new TextDecoder()
  let buffer = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      let currentEvent = ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) {
          currentEvent = ''
          continue
        }
        if (trimmed.startsWith('event: ')) {
          currentEvent = trimmed.slice(7)
          continue
        }
        if (trimmed.startsWith('data: ')) {
          try {
            const data = JSON.parse(trimmed.slice(6))
            switch (currentEvent) {
              case 'race:start':
                callbacks.onRaceStart?.(data)
                break
              case 'race:model':
                callbacks.onModelResult?.(data)
                break
              case 'race:leader':
                callbacks.onLeaderChange?.(data)
                break
              case 'race:complete':
                callbacks.onComplete?.(data)
                break
              case 'race:error':
                callbacks.onError?.(data.error)
                break
            }
          } catch {}
          currentEvent = ''
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}
