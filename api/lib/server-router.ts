/**
 * Server-only LLM router. Imported exclusively from api/.
 * Registers OpenRouter and Ollama. Never import ollama.ts from src/.
 */

import { parseModelRef } from '../../src/lib/providers/parse-model'
import { openRouterProvider } from '../../src/lib/providers/openrouter'
import { ProviderError, type CompleteRequest, type LLMProvider } from '../../src/lib/providers/types'
import { ollamaProvider } from './providers/ollama'

const providers: Partial<Record<'openrouter' | 'ollama', LLMProvider>> = {
  openrouter: openRouterProvider,
  ollama: ollamaProvider,
}

export function registerServerProvider(provider: LLMProvider) {
  providers[provider.id] = provider
}

export function getServerProvider(model: string): LLMProvider {
  const { provider } = parseModelRef(model)
  const impl = providers[provider]
  if (!impl) {
    throw new ProviderError(
      provider === 'ollama'
        ? 'Ollama is not enabled on this API server.'
        : `Unknown provider: ${provider}`,
      provider === 'ollama' ? 'ollama_unavailable' : 'unknown_provider',
    )
  }
  return impl
}

export async function complete(req: CompleteRequest): Promise<string> {
  return getServerProvider(req.model).complete(req)
}

export async function* completeStream(req: CompleteRequest): AsyncGenerator<string, void, unknown> {
  yield* getServerProvider(req.model).completeStream(req)
}
