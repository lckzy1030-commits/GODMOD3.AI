/**
 * Client-side STM pass.
 * Ollama already ran STM once on the server, so the browser does not run it again.
 * OpenRouter keeps this second pass.
 */
export function applyClientStm<T extends { enabled: boolean; transformer: (input: string) => string }>(
  response: string,
  modules: T[],
  provider: 'ollama' | 'openrouter',
): string {
  if (provider === 'ollama') return response
  let transformed = response
  for (const stm of modules) {
    if (stm.enabled) transformed = stm.transformer(transformed)
  }
  return transformed
}
