/**
 * Server-only LLM router. Imported exclusively from api/.
 * Registers OpenRouter always; Ollama is added in a later commit via
 * api/lib/providers/ollama.ts — never import that module from src/.
 */

import { parseModelRef } from '../../src/lib/providers/parse-model'
import { openRouterProvider } from '../../src/lib/providers/openrouter'
import { ProviderError, type CompleteRequest, type LLMProvider } from '../../src/lib/providers/types'

const providers: Partial<Record<'openrouter' | 'ollama', LLMProvider>> = {
  openrouter: openRouterProvider,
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
