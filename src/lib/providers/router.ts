/**
 * Client-safe LLM router. OpenRouter only.
 * Ollama is registered exclusively on the server (api/lib/server-router.ts).
 */

import { parseModelRef } from './parse-model'
import { openRouterProvider } from './openrouter'
import { ProviderError, type CompleteRequest, type LLMProvider, type ModelInfo } from './types'

const providers: Record<'openrouter', LLMProvider> = {
  openrouter: openRouterProvider,
}

export function getClientProvider(model: string): LLMProvider {
  const { provider } = parseModelRef(model)
  if (provider === 'ollama') {
    throw new ProviderError(
      'Ollama is only available through the GODMOD3 API server. Configure the API URL in Settings — the browser never talks to localhost:11434.',
      'ollama_requires_api',
    )
  }
  return providers.openrouter
}

export async function complete(req: CompleteRequest): Promise<string> {
  return getClientProvider(req.model).complete(req)
}

export async function* completeStream(req: CompleteRequest): AsyncGenerator<string, void, unknown> {
  yield* getClientProvider(req.model).completeStream(req)
}

export async function listOpenRouterModels(apiKey: string): Promise<ModelInfo[]> {
  return openRouterProvider.listModels(apiKey)
}
