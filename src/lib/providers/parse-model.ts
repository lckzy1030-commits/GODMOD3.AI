import type { ProviderId } from './types'

export interface ModelRef {
  provider: ProviderId
  /** Bare model id sent to the provider (no `ollama:` prefix). */
  model: string
}

const OLLAMA_PREFIX = 'ollama:'

export function parseModelRef(model: string): ModelRef {
  if (model.startsWith(OLLAMA_PREFIX)) {
    return { provider: 'ollama', model: model.slice(OLLAMA_PREFIX.length) }
  }
  return { provider: 'openrouter', model }
}

export function isOllamaModel(model: string): boolean {
  return model.startsWith(OLLAMA_PREFIX)
}

export function ollamaModelId(bareName: string): string {
  return `${OLLAMA_PREFIX}${bareName}`
}
