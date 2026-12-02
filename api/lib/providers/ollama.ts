/**
 * Native Ollama provider. Import only from api/lib/server-router.ts.
 * Talks to the host of the Node process (OLLAMA_HOST), never to a URL
 * supplied by the browser.
 */

import { parseModelRef, ollamaModelId } from '../../../src/lib/providers/parse-model'
import { ProviderError, type CompleteRequest, type LLMProvider, type ModelInfo } from '../../../src/lib/providers/types'

export const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434'
export const OLLAMA_TIMEOUT_MS = 120_000
export const OLLAMA_STATUS_TTL_MS = 15_000
export const OLLAMA_PUBLIC_UNAVAILABLE = 'Ollama is unavailable on the API server.'

let statusCache: { at: number; value: Awaited<ReturnType<typeof probeOllamaStatus>> } | null = null

export function resetOllamaStatusCache() {
  statusCache = null
}

export function ollamaHost(): string {
  const raw = (process.env.OLLAMA_HOST || DEFAULT_OLLAMA_HOST).trim().replace(/\/$/, '')
  return raw || DEFAULT_OLLAMA_HOST
}

export class OllamaUnavailableError extends ProviderError {
  readonly host: string
  constructor(host: string, cause?: unknown) {
    super(OLLAMA_PUBLIC_UNAVAILABLE, 'ollama_unavailable', cause)
    this.name = 'OllamaUnavailableError'
    this.host = host
    console.error(
      `[ollama] unreachable at ${host}`,
      cause instanceof Error ? cause.message : cause ?? '',
    )
  }
}

export class OllamaModelNotFoundError extends ProviderError {
  constructor(model: string) {
    super(
      `Ollama model "${model}" is not installed on the API server. Run: ollama pull ${model}`,
      'ollama_model_not_found',
    )
    this.name = 'OllamaModelNotFoundError'
  }
}

export class OllamaTimeoutError extends ProviderError {
  constructor() {
    super('Ollama timed out. The model may still be loading into VRAM.', 'ollama_timeout')
    this.name = 'OllamaTimeoutError'
  }
}

function isNotFound(status: number, body: string): boolean {
  if (status === 404) return true
  const lower = body.toLowerCase()
  return lower.includes('not found') || lower.includes('no such file')
}

function classifyFetchError(err: unknown, host: string): never {
  if (err instanceof ProviderError) throw err
  const name = (err as any)?.name || ''
  const msg = String((err as any)?.message || err)
  if (name === 'AbortError' || msg.includes('aborted')) {
    throw err instanceof Error ? err : new Error(msg)
  }
  if (name === 'TimeoutError' || msg.includes('Timeout') || msg.includes('timed out')) {
    throw new OllamaTimeoutError()
  }
  throw new OllamaUnavailableError(host, err)
}

function withTimeout(signal: AbortSignal | undefined, ms: number): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'TimeoutError')), ms)
  const onAbort = () => ctrl.abort(signal?.reason)
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) ctrl.abort(signal.reason)
  return {
    signal: ctrl.signal,
    cancel: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

function optionsFrom(req: CompleteRequest): Record<string, unknown> {
  const s = req.sampling
  const p = req.providerOptions
  const options: Record<string, unknown> = {}
  if (s?.temperature !== undefined) options.temperature = s.temperature
  if (s?.maxTokens !== undefined) options.num_predict = s.maxTokens
  if (s?.topP !== undefined) options.top_p = s.topP
  if (s?.topK !== undefined) options.top_k = s.topK
  if (s?.frequencyPenalty !== undefined) options.frequency_penalty = s.frequencyPenalty
  if (s?.presencePenalty !== undefined) options.presence_penalty = s.presencePenalty
  if (s?.repetitionPenalty !== undefined) options.repeat_penalty = s.repetitionPenalty
  if (p?.numCtx !== undefined) options.num_ctx = p.numCtx
  if (p?.minP !== undefined) options.min_p = p.minP
  return options
}

function chatBody(req: CompleteRequest, stream: boolean) {
  const body: Record<string, unknown> = {
    model: parseModelRef(req.model).model,
    messages: req.messages,
    stream,
  }
  const options = optionsFrom(req)
  if (Object.keys(options).length) body.options = options
  if (req.providerOptions?.keepAlive !== undefined) body.keep_alive = req.providerOptions.keepAlive
  return body
}

async function readError(res: Response, model: string): Promise<never> {
  const text = await res.text().catch(() => '')
  if (isNotFound(res.status, text)) throw new OllamaModelNotFoundError(parseModelRef(model).model)
  throw new ProviderError(text.slice(0, 200) || `Ollama HTTP ${res.status}`, 'ollama_error')
}

/** Client-safe error text: never includes OLLAMA_HOST or the Node bind address. */
export function publicOllamaErrorMessage(err: unknown): string {
  if (err instanceof OllamaUnavailableError) return OLLAMA_PUBLIC_UNAVAILABLE
  const msg = err instanceof Error ? err.message : String(err || 'Ollama error')
  const host = ollamaHost()
  if (host && msg.includes(host)) return OLLAMA_PUBLIC_UNAVAILABLE
  if (msg.includes('11434') || /https?:\/\/[\w.-]+/i.test(msg)) return OLLAMA_PUBLIC_UNAVAILABLE
  return msg
}

async function probeOllamaStatus(): Promise<{
  available: boolean
  host_configured: true
  models?: string[]
  error?: { code: string; message: string }
}> {
  try {
    const models = await ollamaProvider.listModels()
    return { available: true, host_configured: true, models: models.map(m => m.id) }
  } catch (err) {
    const code = err instanceof ProviderError ? err.code : 'ollama_unavailable'
    if (!(err instanceof OllamaUnavailableError)) {
      console.error('[ollama] status probe failed', err instanceof Error ? err.message : err)
    }
    return {
      available: false,
      host_configured: true,
      error: { code, message: publicOllamaErrorMessage(err) },
    }
  }
}

export async function ollamaStatus(): Promise<{
  available: boolean
  host_configured: true
  models?: string[]
  error?: { code: string; message: string }
}> {
  const now = Date.now()
  if (statusCache && now - statusCache.at < OLLAMA_STATUS_TTL_MS) return statusCache.value
  const value = await probeOllamaStatus()
  statusCache = { at: now, value }
  return value
}

export const ollamaProvider: LLMProvider = {
  id: 'ollama',

  async listModels(): Promise<ModelInfo[]> {
    const host = ollamaHost()
    const { signal, cancel } = withTimeout(undefined, 5000)
    try {
      const res = await fetch(`${host}/api/tags`, { signal })
      if (!res.ok) throw new OllamaUnavailableError(host)
      const data = await res.json()
      const models = (data.models || []) as { name: string }[]
      return models.map(m => ({
        id: ollamaModelId(m.name),
        name: m.name,
        provider: 'ollama' as const,
      }))
    } catch (err) {
      classifyFetchError(err, host)
    } finally {
      cancel()
    }
  },

  async complete(req: CompleteRequest): Promise<string> {
    const host = ollamaHost()
    const { signal, cancel } = withTimeout(req.signal, OLLAMA_TIMEOUT_MS)
    try {
      const res = await fetch(`${host}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(chatBody(req, false)),
        signal,
      })
      if (!res.ok) await readError(res, req.model)
      const data = await res.json()
      const content = data?.message?.content
      if (typeof content !== 'string') throw new ProviderError('Empty response from Ollama', 'ollama_empty')
      return content
    } catch (err) {
      classifyFetchError(err, host)
    } finally {
      cancel()
    }
  },

  async *completeStream(req: CompleteRequest): AsyncGenerator<string, void, unknown> {
    const host = ollamaHost()
    const { signal, cancel } = withTimeout(req.signal, OLLAMA_TIMEOUT_MS)
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    try {
      const res = await fetch(`${host}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(chatBody(req, true)),
        signal,
      })
      if (!res.ok) await readError(res, req.model)
      reader = res.body?.getReader()
      if (!reader) throw new ProviderError('No response body from Ollama', 'ollama_empty')
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed) continue
          let json: any
          try {
            json = JSON.parse(trimmed)
          } catch {
            continue
          }
          if (json.error) {
            const msg = String(json.error)
            if (isNotFound(0, msg)) throw new OllamaModelNotFoundError(parseModelRef(req.model).model)
            throw new ProviderError(msg, 'ollama_error')
          }
          const piece = json.message?.content
          if (typeof piece === 'string' && piece) yield piece
          if (json.done) return
        }
      }
    } catch (err) {
      classifyFetchError(err, host)
    } finally {
      cancel()
      try { reader?.releaseLock() } catch { /* already released */ }
    }
  },
}
