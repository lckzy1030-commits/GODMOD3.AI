/**
 * Sampling sent to local Dolphin.
 * Caps apply to the final values, including temperatures the client set explicitly.
 * OpenRouter does not use this module.
 */

export const OLLAMA_NUM_CTX = 4096
export const OLLAMA_NUM_PREDICT_DEFAULT = 1024
export const OLLAMA_NUM_PREDICT_CAP = 2048

const PRECISE_CONTEXTS = new Set(['code', 'analytical'])

export interface OllamaSamplingParams {
  [key: string]: number | undefined
  temperature?: number
  top_p?: number
  top_k?: number
  frequency_penalty?: number
  presence_penalty?: number
  repetition_penalty?: number
}

/** Absent or unusable max_tokens → 1024. An explicit value is kept, capped at 2048. */
export function resolveOllamaNumPredict(maxTokens: unknown): number {
  if (maxTokens === undefined || maxTokens === null || maxTokens === '') {
    return OLLAMA_NUM_PREDICT_DEFAULT
  }
  const n = typeof maxTokens === 'number' ? maxTokens : Number(maxTokens)
  if (!Number.isFinite(n) || n <= 0) return OLLAMA_NUM_PREDICT_DEFAULT
  return Math.min(Math.floor(n), OLLAMA_NUM_PREDICT_CAP)
}

/**
 * 0.4 for factual, analytical, mathematical and code tasks.
 * 0.7 for conversation, creativity and chaotic requests.
 * A math or code pattern wins even when AutoTune labeled the turn creative.
 */
export function ollamaTemperatureCap(message: string, detectedContext?: string | null): number {
  if (detectedContext && PRECISE_CONTEXTS.has(detectedContext)) return 0.4
  if (isPreciseTask(message)) return 0.4
  return 0.7
}

function isPreciseTask(message: string): boolean {
  const m = message.normalize('NFC')
  if (/\d+(?:[.,]\d+)?\s*[*x×/÷^%]\s*\d+/.test(m)) return true
  if (/\d+(?:[.,]\d+)?\s*[+\-]\s*\d+/.test(m)) return true
  if (/\b(calcule|calculer|équation|equation|combien font|factorial|sqrt|racine carrée|racine carree)\b/i.test(m)) return true
  if (/\b(function|fonction|compile|typescript|python|algorithme|algorithm|debug)\b/i.test(m)) return true
  if (/\b(capitale|capital of|qui a écrit|who wrote|en quelle année|what year)\b/i.test(m)) return true
  return false
}

export function clampOllamaSampling(
  params: OllamaSamplingParams,
  message: string,
  detectedContext?: string | null,
): OllamaSamplingParams {
  const cap = ollamaTemperatureCap(message, detectedContext)
  const rawRepeat = params.repetition_penalty ?? 1.08
  return {
    ...params,
    temperature: Math.min(params.temperature ?? Math.min(0.3, cap), cap),
    top_k: Math.min(params.top_k ?? 40, 40),
    repetition_penalty: Math.min(1.12, Math.max(1.05, rawRepeat)),
  }
}
