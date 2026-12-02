export type ProviderId = 'openrouter' | 'ollama'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface SamplingParams {
  temperature?: number
  maxTokens?: number
  topP?: number
  topK?: number
  frequencyPenalty?: number
  presencePenalty?: number
  repetitionPenalty?: number
}

/** Provider-specific knobs (Ollama num_ctx / min_p / keep_alive, etc.). */
export interface ProviderOptions {
  numCtx?: number
  minP?: number
  keepAlive?: string | number
}

export interface CompleteRequest {
  model: string
  messages: ChatMessage[]
  sampling?: SamplingParams
  providerOptions?: ProviderOptions
  stream?: boolean
  signal?: AbortSignal
  /** OpenRouter-only: disable provider fallbacks. Ignored elsewhere. */
  noLog?: boolean
  /** OpenRouter API key. Required for the OpenRouter provider. */
  apiKey?: string
  /** OpenRouter X-Title header. Defaults to GODMOD3.AI. */
  xTitle?: string
  /** OpenRouter: 'user' (default, formatAPIError) or 'raw' (HTTP body, used by queryModel). */
  errorStyle?: 'user' | 'raw'
}

export interface ModelInfo {
  id: string
  name: string
  provider: ProviderId
}

export interface LLMProvider {
  readonly id: ProviderId
  listModels(apiKey?: string): Promise<ModelInfo[]>
  complete(req: CompleteRequest): Promise<string>
  completeStream(req: CompleteRequest): AsyncGenerator<string, void, unknown>
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly cause?: unknown,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}
