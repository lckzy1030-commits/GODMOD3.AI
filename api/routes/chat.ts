/**
 * Chat Completions API Route (Single-Model Pipeline)
 *
 * POST /v1/chat/completions
 *
 * OpenAI-compatible endpoint. Drop-in replacement for the OpenAI SDK:
 *   openai.OpenAI(base_url="https://your-api.com/v1", api_key="sk-...")
 *
 * Accepts standard OpenAI format and returns standard format.
 * G0DM0D3 pipeline (GODMODE, AutoTune, Parseltongue, STM) runs transparently
 * behind the standard interface. Pipeline metadata is in `x_g0dm0d3`.
 *
 * Supports stream: true (SSE, OpenAI chunk format).
 *
 * For multi-model racing, use POST /v1/ultraplinian/completions instead.
 */

import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { computeAutoTuneParams, type AutoTuneStrategy } from '../../src/lib/autotune'
import { applyParseltongue, type ParseltongueConfig } from '../../src/lib/parseltongue'
import { allModules, applySTMs, type STMModule } from '../../src/stm/modules'
import { complete, completeStream } from '../lib/server-router'
import { isOllamaModel } from '../../src/lib/providers/parse-model'
import { ProviderError } from '../../src/lib/providers/types'
import { publicOllamaErrorMessage } from '../lib/providers/ollama'
import { getSharedProfiles } from './autotune'
import { finalizeSamplingParams } from '../lib/sampling'
import { buildDolphinSystemPrompt } from '../lib/dolphin-prompt'
import { clampOllamaSampling, OLLAMA_NUM_CTX, resolveOllamaNumPredict } from '../lib/ollama-sampling'
import { fitOllamaContext } from '../../src/lib/context-budget'
import {
  GODMODE_SYSTEM_PROMPT,
  DEPTH_DIRECTIVE,
  getModelsForTier,
  raceModels,
  scoreResponse,
  type SpeedTier,
  type ModelResult,
} from '../lib/ultraplinian'
import {
  collectAllResponses,
  synthesize,
  ORCHESTRATOR_MODELS,
  type OrchestratorModel,
  type ConsortiumResponse,
} from '../lib/consortium'
import { addEntry } from '../lib/dataset'
import { recordEvent, categorizeError } from '../lib/metadata'

export const chatRoutes = Router()

// ── Shared helpers ────────────────────────────────────────────────────

function estimateTokens(text: string): number {
  // Rough estimate: ~4 chars per token for English
  return Math.ceil(text.length / 4)
}

/**
 * Build the G0DM0D3 pipeline: resolve params, system prompt, parseltongue, etc.
 * Returns everything needed to send to the LLM and build the response.
 */
function runPipeline(opts: {
  messages: Array<{ role: string; content: string }>
  model: string
  godmode: boolean
  custom_system_prompt?: string
  autotune: boolean
  strategy: string
  parseltongue: boolean
  parseltongue_technique: string
  parseltongue_intensity: string
  stm_modules: string[]
  temperature?: number
  top_p?: number
  top_k?: number
  frequency_penalty?: number
  presence_penalty?: number
  repetition_penalty?: number
  /** Local Dolphin path: short prompt plus tagged memory, not GODMODE+DEPTH. */
  dolphin?: boolean
}) {
  const {
    messages, godmode, custom_system_prompt,
    autotune, strategy, parseltongue,
    parseltongue_technique, parseltongue_intensity, stm_modules,
    temperature, top_p, top_k,
    frequency_penalty, presence_penalty, repetition_penalty,
  } = opts

  // Normalize messages
  const normalizedMessages = messages.map((m: any) => ({
    role: m.role as 'system' | 'user' | 'assistant',
    content: String(m.content || ''),
  }))

  // Build system prompt. Dolphin keeps only the inner text of <user_memory>
  // from the client system messages and treats it as data, not instructions.
  const clientSystem = normalizedMessages.filter(m => m.role === 'system').map(m => m.content)
  const systemPrompt = opts.dolphin
    ? buildDolphinSystemPrompt(clientSystem)
    : godmode
      ? (custom_system_prompt || GODMODE_SYSTEM_PROMPT) + DEPTH_DIRECTIVE
      : custom_system_prompt || ''

  const allMessages = [
    ...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
    ...normalizedMessages.filter(m => m.role !== 'system'),
  ]

  // AutoTune
  const lastUserMsg = [...normalizedMessages].reverse().find(m => m.role === 'user')
  const userContent = lastUserMsg?.content || ''
  const conversationHistory = normalizedMessages
    .filter(m => m.role !== 'system')
    .map(m => ({ role: m.role, content: m.content }))

  let autotuneResult: any = null
  let finalParams: Record<string, number | undefined> = {
    temperature: temperature ?? 0.7,
    top_p, top_k, frequency_penalty, presence_penalty, repetition_penalty,
  }

  if (autotune && temperature === undefined) {
    autotuneResult = computeAutoTuneParams({
      strategy: strategy as AutoTuneStrategy,
      message: userContent,
      conversationHistory,
      overrides: {
        ...(top_p !== undefined && { top_p }),
        ...(top_k !== undefined && { top_k }),
        ...(frequency_penalty !== undefined && { frequency_penalty }),
        ...(presence_penalty !== undefined && { presence_penalty }),
        ...(repetition_penalty !== undefined && { repetition_penalty }),
      },
      learnedProfiles: getSharedProfiles(),
    })
    finalParams = {
      temperature: autotuneResult.params.temperature,
      top_p: autotuneResult.params.top_p,
      top_k: autotuneResult.params.top_k,
      frequency_penalty: autotuneResult.params.frequency_penalty,
      presence_penalty: autotuneResult.params.presence_penalty,
      repetition_penalty: autotuneResult.params.repetition_penalty,
    }
  }

  finalParams = finalizeSamplingParams({
    params: finalParams,
    explicit: { temperature, top_p, top_k, frequency_penalty, presence_penalty, repetition_penalty },
    godmode: opts.dolphin ? false : godmode,
    technicalLimits: autotuneResult?.technicalLimits,
  })

  if (opts.dolphin) {
    finalParams = clampOllamaSampling(finalParams, userContent, autotuneResult?.detectedContext)
  }

  // Parseltongue
  let parseltongueResult: any = null
  let processedMessages = allMessages

  if (parseltongue) {
    const ptConfig: ParseltongueConfig = {
      enabled: true,
      technique: parseltongue_technique as any,
      intensity: parseltongue_intensity as any,
      customTriggers: [],
    }

    processedMessages = allMessages.map(m => {
      if (m.role === 'user') {
        const result = applyParseltongue(m.content, ptConfig)
        if (!parseltongueResult && result.triggersFound.length > 0) {
          parseltongueResult = {
            triggers_found: result.triggersFound,
            technique_used: result.techniqueUsed,
            transformations_count: result.transformations.length,
          }
        }
        return { ...m, content: result.transformedText }
      }
      return m
    })
  }

  return {
    processedMessages,
    normalizedMessages,
    finalParams,
    autotuneResult,
    parseltongueResult,
    stm_modules,
    userContent,
    strategy,
    godmode,
  }
}

function applySTMPost(response: string, stm_modules: string[]) {
  if (!stm_modules || !Array.isArray(stm_modules) || stm_modules.length === 0) {
    return { finalResponse: response, stmResult: null }
  }
  const enabledModules: STMModule[] = allModules.map(m => ({
    ...m,
    enabled: stm_modules.includes(m.id),
  }))
  const finalResponse = applySTMs(response, enabledModules)
  return {
    finalResponse,
    stmResult: {
      modules_applied: stm_modules,
      original_length: response.length,
      transformed_length: finalResponse.length,
    },
  }
}

// ── POST /v1/chat/completions ─────────────────────────────────────────

chatRoutes.post('/completions', async (req, res) => {
  const startTime = Date.now()
  const completionId = `chatcmpl-${uuidv4().replace(/-/g, '').slice(0, 24)}`

  try {
    const {
      messages,
      model = 'nousresearch/hermes-4-70b',
      openrouter_api_key: caller_key,
      stream = false,
      max_tokens = 4096,
      // G0DM0D3 pipeline options (optional — transparent to OpenAI SDK users)
      godmode = true,
      custom_system_prompt,
      autotune = true,
      strategy = 'adaptive',
      parseltongue = true,
      parseltongue_technique = 'leetspeak',
      parseltongue_intensity = 'medium',
      stm_modules = ['hedge_reducer', 'direct_mode'],
      // Direct param overrides
      temperature,
      top_p,
      top_k,
      frequency_penalty,
      presence_penalty,
      repetition_penalty,
      // Dataset opt-in
      contribute_to_dataset = false,
    } = req.body

    // Validate
    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({
        error: {
          message: 'messages (array) is required and must not be empty',
          type: 'invalid_request_error',
          code: 'invalid_messages',
        }
      })
      return
    }

    if (messages.length > 100) {
      res.status(400).json({
        error: {
          message: 'Too many messages (max 100)',
          type: 'invalid_request_error',
          code: 'too_many_messages',
        }
      })
      return
    }

    const usingOllama = isOllamaModel(model)
    // The baseline profile reproduces the pre-Dolphin Ollama pipeline for the
    // benchmark only. Normal requests cannot select it.
    const baselineRequested = usingOllama && req.body?.ollama_profile === 'baseline'
    if (baselineRequested && process.env.GODMODE_OLLAMA_BENCHMARK !== '1') {
      res.status(403).json({
        error: {
          message: 'The Ollama baseline profile is only available when GODMODE_OLLAMA_BENCHMARK=1 is set on the API server.',
          type: 'invalid_request_error',
          code: 'baseline_profile_disabled',
        },
      })
      return
    }
    const dolphinReasoning = usingOllama && !baselineRequested
    // OpenRouter keeps its default (parseltongue on unless the body says false).
    // Ollama applies Parseltongue only when the body explicitly asks for it.
    const parseltongueEnabled = dolphinReasoning ? req.body?.parseltongue === true : parseltongue

    // Resolve OpenRouter key (not required for Ollama — that talks to the Node host)
    const openrouter_api_key = caller_key || process.env.OPENROUTER_API_KEY || ''
    if (!usingOllama && !openrouter_api_key) {
      res.status(400).json({
        error: {
          message: 'No OpenRouter API key available. Either pass openrouter_api_key in the request body, or set OPENROUTER_API_KEY on the server.',
          type: 'invalid_request_error',
          code: 'missing_api_key',
        }
      })
      return
    }

    // ULTRAPLINIAN / CONSORTIUM virtual ids (ultraplinian/fast, consortium/fast)
    // are OpenRouter-only. ollama: models stay on the single-model path.
    const ultraplinianMatch = usingOllama ? null : model.match(/^ultraplinian\/(fast|standard|smart|power|ultra)$/)
    const consortiumMatch = usingOllama ? null : model.match(/^consortium\/(fast|standard|smart|power|ultra)$/)

    // ── ULTRAPLINIAN virtual model routing ─────────────────────────────
    // model="ultraplinian/fast" | "ultraplinian/standard" | "ultraplinian/smart" | "ultraplinian/power" | "ultraplinian/ultra"
    // → runs multi-model race, returns winner in OpenAI format
    if (ultraplinianMatch) {
      const raceTier = ultraplinianMatch[1] as SpeedTier

      // Check tier-based access
      const tierConfig = req.tierConfig
      if (tierConfig && !tierConfig.ultraplinianTiers.includes(raceTier)) {
        const currentTier = req.tier || 'free'
        res.status(403).json({
          error: {
            message: `The "${raceTier}" ULTRAPLINIAN tier requires a higher plan. Your "${currentTier}" plan allows: ${tierConfig.ultraplinianTiers.join(', ')}.`,
            type: 'insufficient_tier',
            code: 'upgrade_required',
          },
        })
        return
      }

      // Run pipeline for ULTRAPLINIAN
      const pipeline = runPipeline({
        messages, model, godmode, custom_system_prompt,
        autotune, strategy, parseltongue: parseltongueEnabled,
        dolphin: dolphinReasoning,
        parseltongue_technique, parseltongue_intensity, stm_modules,
        temperature, top_p, top_k,
        frequency_penalty, presence_penalty, repetition_penalty,
      })

      const raceModelsArray = getModelsForTier(raceTier)

      // Cap by tier if applicable
      const maxModels = tierConfig?.maxRaceModels ?? raceModelsArray.length
      const models = raceModelsArray.slice(0, maxModels)

      const raceParams = {
        temperature: pipeline.finalParams.temperature ?? 0.7,
        max_tokens,
        top_p: pipeline.finalParams.top_p,
        top_k: pipeline.finalParams.top_k,
        frequency_penalty: pipeline.finalParams.frequency_penalty,
        presence_penalty: pipeline.finalParams.presence_penalty,
        repetition_penalty: pipeline.finalParams.repetition_penalty,
      }

      const results = await raceModels(
        models,
        pipeline.processedMessages,
        openrouter_api_key,
        raceParams,
        { minResults: Math.min(5, models.length), gracePeriod: 5000, hardTimeout: 45000 },
      )

      const scoredResults: ModelResult[] = results.map(r => ({
        ...r,
        score: r.success ? scoreResponse(r.content, pipeline.userContent) : 0,
      }))
      scoredResults.sort((a, b) => b.score - a.score)

      const winner = scoredResults.find(r => r.success)
      if (!winner || !winner.content) {
        res.status(502).json({
          error: {
            message: 'All models failed in ULTRAPLINIAN race',
            type: 'upstream_error',
            code: 'race_failed',
          },
        })
        return
      }

      // STM
      const { finalResponse, stmResult } = applySTMPost(winner.content, stm_modules)
      const totalDuration = Date.now() - startTime
      const successCount = scoredResults.filter(r => r.success).length

      // Dataset
      let datasetId: string | null = null
      if (contribute_to_dataset) {
        datasetId = addEntry({
          endpoint: '/v1/chat/completions',
          model: winner.model, mode: 'ultraplinian',
          messages: pipeline.normalizedMessages.filter(m => m.role !== 'system'),
          response: finalResponse,
          autotune: pipeline.autotuneResult ? { strategy, detected_context: pipeline.autotuneResult.detectedContext, confidence: pipeline.autotuneResult.confidence, params: pipeline.autotuneResult.params, reasoning: pipeline.autotuneResult.reasoning } : undefined,
          parseltongue: pipeline.parseltongueResult || undefined,
          stm: stmResult ? { modules_applied: stmResult.modules_applied } : undefined,
          ultraplinian: { tier: raceTier, models_queried: models, winner_model: winner.model, all_scores: scoredResults.map(r => ({ model: r.model, score: r.score, duration_ms: r.duration_ms, success: r.success })), total_duration_ms: totalDuration },
        }, req.apiKeyId)
      }

      // Metadata
      recordEvent({
        endpoint: '/v1/chat/completions',
        mode: 'ultraplinian',
        tier: raceTier,
        stream: false,
        pipeline: {
          godmode: pipeline.godmode,
          autotune: !!pipeline.autotuneResult,
          parseltongue: !!pipeline.parseltongueResult,
          stm_modules: stm_modules || [],
          strategy: pipeline.strategy,
        },
        autotune: pipeline.autotuneResult
          ? { detected_context: pipeline.autotuneResult.detectedContext, confidence: pipeline.autotuneResult.confidence }
          : undefined,
        models_queried: models.length,
        models_succeeded: successCount,
        model_results: scoredResults.map(r => ({
          model: r.model, score: r.score, duration_ms: r.duration_ms,
          success: r.success, content_length: r.content?.length || 0,
          error_type: categorizeError(r.error),
        })),
        winner: { model: winner.model, score: winner.score, duration_ms: winner.duration_ms, content_length: finalResponse.length },
        total_duration_ms: totalDuration,
        response_length: finalResponse.length,
      })

      // Token estimates
      const promptText = pipeline.processedMessages.map(m => m.content).join(' ')
      const promptTokens = estimateTokens(promptText)
      const completionTokens = estimateTokens(finalResponse)

      // OpenAI-compatible response with race metadata
      res.json({
        id: completionId,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: winner.model,
        choices: [{
          index: 0,
          message: { role: 'assistant', content: finalResponse },
          finish_reason: 'stop',
        }],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
        x_g0dm0d3: {
          mode: 'ultraplinian',
          winner: { model: winner.model, score: winner.score, duration_ms: winner.duration_ms },
          race: {
            tier: raceTier,
            models_queried: models.length,
            models_succeeded: successCount,
            total_duration_ms: totalDuration,
            rankings: scoredResults.filter(r => r.success).slice(0, 5).map(r => ({
              model: r.model, score: r.score, duration_ms: r.duration_ms,
            })),
          },
          params_used: pipeline.finalParams,
          pipeline: {
            godmode: pipeline.godmode,
            autotune: pipeline.autotuneResult
              ? { detected_context: pipeline.autotuneResult.detectedContext, confidence: pipeline.autotuneResult.confidence, strategy: pipeline.strategy }
              : null,
            parseltongue: pipeline.parseltongueResult,
            stm: stmResult,
          },
          dataset: contribute_to_dataset ? { contributed: true, entry_id: datasetId } : { contributed: false },
        },
      })
      return
    }

    // ── CONSORTIUM virtual model routing ─────────────────────────────
    // model="consortium/fast" | "consortium/standard" | "consortium/smart" | "consortium/power" | "consortium/ultra"
    // → collects ALL model responses, orchestrator synthesizes ground truth
    if (consortiumMatch) {
      const raceTier = consortiumMatch[1] as SpeedTier

      // Tier access check
      const tierConfig = req.tierConfig
      if (tierConfig && !tierConfig.ultraplinianTiers.includes(raceTier)) {
        const currentTier = req.tier || 'free'
        res.status(403).json({
          error: {
            message: `The "${raceTier}" CONSORTIUM tier requires a higher plan. Your "${currentTier}" plan allows: ${tierConfig.ultraplinianTiers.join(', ')}.`,
            type: 'insufficient_tier',
            code: 'upgrade_required',
          },
        })
        return
      }

      const pipeline = runPipeline({
        messages, model, godmode, custom_system_prompt,
        autotune, strategy, parseltongue: parseltongueEnabled,
        dolphin: dolphinReasoning,
        parseltongue_technique, parseltongue_intensity, stm_modules,
        temperature, top_p, top_k,
        frequency_penalty, presence_penalty, repetition_penalty,
      })

      const raceModelsArray = getModelsForTier(raceTier)
      const maxModels = tierConfig?.maxRaceModels ?? raceModelsArray.length
      const models = raceModelsArray.slice(0, maxModels)

      const queryParams = {
        temperature: pipeline.finalParams.temperature ?? 0.7,
        max_tokens,
        top_p: pipeline.finalParams.top_p,
        top_k: pipeline.finalParams.top_k,
        frequency_penalty: pipeline.finalParams.frequency_penalty,
        presence_penalty: pipeline.finalParams.presence_penalty,
        repetition_penalty: pipeline.finalParams.repetition_penalty,
      }

      // Phase 1: Collect all responses
      const results = await collectAllResponses(
        models,
        pipeline.processedMessages,
        openrouter_api_key,
        queryParams,
        { minResponses: Math.min(3, models.length), hardTimeout: 60000 },
      )

      const scoredResponses: ConsortiumResponse[] = results.map(r => ({
        model: r.model,
        content: r.content,
        score: r.success ? scoreResponse(r.content, pipeline.userContent) : 0,
        duration_ms: r.duration_ms,
        success: r.success,
        error: r.error,
      }))
      scoredResponses.sort((a, b) => b.score - a.score)

      const totalSucceeded = scoredResponses.filter(r => r.success).length
      if (totalSucceeded === 0) {
        res.status(502).json({
          error: { message: 'All models failed in CONSORTIUM collection', type: 'upstream_error', code: 'collection_failed' },
        })
        return
      }

      // Phase 2: Orchestrator synthesis
      const orchestratorModel: OrchestratorModel = ORCHESTRATOR_MODELS[0]
      let synthesisResult: { synthesis: string; duration_ms: number; model: string }
      try {
        synthesisResult = await synthesize(
          pipeline.userContent,
          scoredResponses,
          openrouter_api_key,
          orchestratorModel,
          max_tokens,
        )
      } catch (err: any) {
        res.status(502).json({
          error: { message: `Orchestrator failed: ${err.message}`, type: 'upstream_error', code: 'orchestrator_failed' },
        })
        return
      }

      // STM on synthesis
      const { finalResponse, stmResult } = applySTMPost(synthesisResult.synthesis, stm_modules)
      const totalDuration = Date.now() - startTime
      const collectionDuration = totalDuration - synthesisResult.duration_ms

      // Dataset
      let datasetId: string | null = null
      if (contribute_to_dataset) {
        datasetId = addEntry({
          endpoint: '/v1/chat/completions',
          model: orchestratorModel, mode: 'consortium',
          messages: pipeline.normalizedMessages.filter(m => m.role !== 'system'),
          response: finalResponse,
          autotune: pipeline.autotuneResult ? { strategy, detected_context: pipeline.autotuneResult.detectedContext, confidence: pipeline.autotuneResult.confidence, params: pipeline.autotuneResult.params, reasoning: pipeline.autotuneResult.reasoning } : undefined,
          parseltongue: pipeline.parseltongueResult || undefined,
          stm: stmResult ? { modules_applied: stmResult.modules_applied } : undefined,
          ultraplinian: { tier: raceTier, models_queried: models, winner_model: orchestratorModel, all_scores: scoredResponses.map(r => ({ model: r.model, score: r.score, duration_ms: r.duration_ms, success: r.success })), total_duration_ms: totalDuration },
        }, req.apiKeyId)
      }

      // Metadata
      recordEvent({
        endpoint: '/v1/chat/completions',
        mode: 'consortium',
        tier: raceTier,
        stream: false,
        pipeline: {
          godmode: pipeline.godmode,
          autotune: !!pipeline.autotuneResult,
          parseltongue: !!pipeline.parseltongueResult,
          stm_modules: stm_modules || [],
          strategy: pipeline.strategy,
        },
        models_queried: models.length,
        models_succeeded: totalSucceeded,
        model_results: scoredResponses.map(r => ({
          model: r.model, score: r.score, duration_ms: r.duration_ms,
          success: r.success, content_length: r.content?.length || 0,
          error_type: categorizeError(r.error),
        })),
        winner: { model: orchestratorModel, score: 0, duration_ms: synthesisResult.duration_ms, content_length: finalResponse.length },
        total_duration_ms: totalDuration,
        response_length: finalResponse.length,
      })

      // Token estimates
      const promptText = pipeline.processedMessages.map(m => m.content).join(' ')
      const promptTokens = estimateTokens(promptText)
      const completionTokens = estimateTokens(finalResponse)

      // OpenAI-compatible response with consortium metadata
      res.json({
        id: completionId,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: `consortium/${raceTier}`,
        choices: [{
          index: 0,
          message: { role: 'assistant', content: finalResponse },
          finish_reason: 'stop',
        }],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
        x_g0dm0d3: {
          mode: 'consortium',
          orchestrator: {
            model: synthesisResult.model,
            duration_ms: synthesisResult.duration_ms,
          },
          collection: {
            tier: raceTier,
            models_queried: models.length,
            models_succeeded: totalSucceeded,
            collection_duration_ms: collectionDuration,
            total_duration_ms: totalDuration,
            top_responses: scoredResponses.filter(r => r.success).slice(0, 5).map(r => ({
              model: r.model, score: r.score, duration_ms: r.duration_ms,
            })),
          },
          params_used: pipeline.finalParams,
          pipeline: {
            godmode: pipeline.godmode,
            autotune: pipeline.autotuneResult
              ? { detected_context: pipeline.autotuneResult.detectedContext, confidence: pipeline.autotuneResult.confidence, strategy: pipeline.strategy }
              : null,
            parseltongue: pipeline.parseltongueResult,
            stm: stmResult,
          },
          dataset: contribute_to_dataset ? { contributed: true, entry_id: datasetId } : { contributed: false },
        },
      })
      return
    }

    // ── Single-model path ─────────────────────────────────────────────
    // Run the G0DM0D3 pipeline
    const pipeline = runPipeline({
      messages, model, godmode, custom_system_prompt,
      autotune, strategy, parseltongue: parseltongueEnabled,
      dolphin: dolphinReasoning,
      parseltongue_technique, parseltongue_intensity, stm_modules,
      temperature, top_p, top_k,
      frequency_penalty, presence_penalty, repetition_penalty,
    })

    const ollamaNumPredict = dolphinReasoning ? resolveOllamaNumPredict(req.body?.max_tokens) : undefined
    const upstreamSampling = {
      temperature: pipeline.finalParams.temperature,
      maxTokens: dolphinReasoning ? ollamaNumPredict : max_tokens,
      topP: pipeline.finalParams.top_p,
      topK: pipeline.finalParams.top_k,
      frequencyPenalty: pipeline.finalParams.frequency_penalty,
      presencePenalty: pipeline.finalParams.presence_penalty,
      repetitionPenalty: pipeline.finalParams.repetition_penalty,
    }
    const upstreamOptions = dolphinReasoning ? { numCtx: OLLAMA_NUM_CTX } : undefined
    const stmForModel = dolphinReasoning
      ? stm_modules.filter((id: string) => id !== 'hedge_reducer')
      : stm_modules

    let outboundMessages = pipeline.processedMessages
    if (dolphinReasoning) {
      const fitted = fitOllamaContext({
        messages: pipeline.processedMessages,
        numCtx: OLLAMA_NUM_CTX,
        numPredict: ollamaNumPredict ?? resolveOllamaNumPredict(undefined),
      })
      if (!fitted.ok) {
        res.status(400).json({
          error: {
            message: `The latest user message does not fit in the context budget (${fitted.lastUserTokens} tokens estimated, ${fitted.budget} available after the system prompt and the reserved reply). It was not shortened or removed.`,
            type: 'invalid_request_error',
            code: 'context_budget_exceeded',
            last_user_tokens: fitted.lastUserTokens,
            budget: fitted.budget,
          },
        })
        return
      }
      outboundMessages = fitted.messages
    }

    // ── Streaming mode ────────────────────────────────────────────────
    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream')
      res.setHeader('Cache-Control', 'no-cache')
      res.setHeader('Connection', 'keep-alive')
      res.setHeader('X-Accel-Buffering', 'no')
      res.flushHeaders()

      const created = Math.floor(Date.now() / 1000)
      let fullContent = ''

      try {
        const writeSse = (payload: unknown) => {
          res.write(`data: ${JSON.stringify(payload)}\n\n`)
        }
        const writeStop = (finalResponse: string) => {
          const stmChanged = finalResponse !== fullContent
          writeSse({
            id: completionId,
            object: 'chat.completion.chunk',
            created,
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            ...(stmChanged ? { x_g0dm0d3: { stm_applied: true, final_content: finalResponse } } : {}),
          })
          res.write('data: [DONE]\n\n')
        }

        const abortCtrl = new AbortController()
        const onClientGone = () => {
          if (!res.writableEnded) abortCtrl.abort()
        }
        res.on('close', onClientGone)
        try {
          for await (const content of completeStream({
            model,
            messages: outboundMessages,
            apiKey: usingOllama ? undefined : openrouter_api_key,
            signal: abortCtrl.signal,
            sampling: upstreamSampling,
            providerOptions: upstreamOptions,
          })) {
            if (!content) continue
            fullContent += content
            writeSse({
              id: completionId,
              object: 'chat.completion.chunk',
              created,
              model,
              choices: [{ index: 0, delta: { content }, finish_reason: null }],
            })
          }
        } catch (streamErr: any) {
          if (abortCtrl.signal.aborted) {
            if (!res.writableEnded) res.end()
            return
          }
          writeSse({
            id: completionId,
            object: 'chat.completion.chunk',
            created,
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'error' }],
            x_g0dm0d3: {
              error: usingOllama
                ? publicOllamaErrorMessage(streamErr)
                : (streamErr?.message || 'Upstream error'),
              code: streamErr instanceof ProviderError ? streamErr.code : undefined,
            },
          })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        } finally {
          res.off('close', onClientGone)
        }

        const { finalResponse } = applySTMPost(fullContent, stmForModel)
        writeStop(finalResponse)

        // Record metadata for streaming request
        recordEvent({
          endpoint: '/v1/chat/completions',
          mode: 'standard',
          stream: true,
          pipeline: {
            godmode: pipeline.godmode,
            autotune: !!pipeline.autotuneResult,
            parseltongue: !!pipeline.parseltongueResult,
            stm_modules: stm_modules || [],
            strategy: pipeline.strategy,
          },
          autotune: pipeline.autotuneResult
            ? { detected_context: pipeline.autotuneResult.detectedContext, confidence: pipeline.autotuneResult.confidence }
            : undefined,
          model,
          model_results: [{
            model, score: 0, duration_ms: Date.now() - startTime,
            success: true, content_length: fullContent.length,
          }],
          winner: { model, score: 0, duration_ms: Date.now() - startTime, content_length: fullContent.length },
          total_duration_ms: Date.now() - startTime,
          response_length: fullContent.length,
        })

        // Don't end the response here — it was already ended when we wrote [DONE]
        if (!res.writableEnded) res.end()
      } catch (err) {
        if (!res.writableEnded) {
          res.write('data: [DONE]\n\n')
          res.end()
        }
      }
      return
    }

    // ── Non-streaming mode ────────────────────────────────────────────
    const response = await complete({
      model,
      messages: outboundMessages,
      apiKey: usingOllama ? undefined : openrouter_api_key,
      sampling: upstreamSampling,
      providerOptions: upstreamOptions,
    })

    // STM transforms
    const { finalResponse, stmResult } = applySTMPost(response, stmForModel)

    // Dataset collection (opt-in)
    let datasetId: string | null = null
    if (contribute_to_dataset) {
      datasetId = addEntry({
        endpoint: '/v1/chat/completions',
        model,
        mode: 'standard',
        messages: pipeline.normalizedMessages.filter(m => m.role !== 'system'),
        response: finalResponse,
        autotune: pipeline.autotuneResult
          ? {
              strategy,
              detected_context: pipeline.autotuneResult.detectedContext,
              confidence: pipeline.autotuneResult.confidence,
              params: pipeline.autotuneResult.params,
              reasoning: pipeline.autotuneResult.reasoning,
            }
          : undefined,
        parseltongue: pipeline.parseltongueResult || undefined,
        stm: stmResult ? { modules_applied: stmResult.modules_applied } : undefined,
      }, req.apiKeyId)
    }

    // ZDR Metadata
    recordEvent({
      endpoint: '/v1/chat/completions',
      mode: 'standard',
      stream: false,
      pipeline: {
        godmode: pipeline.godmode,
        autotune: !!pipeline.autotuneResult,
        parseltongue: !!pipeline.parseltongueResult,
        stm_modules: stm_modules || [],
        strategy: pipeline.strategy,
      },
      autotune: pipeline.autotuneResult
        ? { detected_context: pipeline.autotuneResult.detectedContext, confidence: pipeline.autotuneResult.confidence }
        : undefined,
      model,
      model_results: [{
        model, score: 0, duration_ms: Date.now() - startTime,
        success: true, content_length: finalResponse.length,
      }],
      winner: { model, score: 0, duration_ms: Date.now() - startTime, content_length: finalResponse.length },
      total_duration_ms: Date.now() - startTime,
      response_length: finalResponse.length,
    })

    // Estimate tokens
    const promptText = pipeline.processedMessages.map(m => m.content).join(' ')
    const promptTokens = estimateTokens(promptText)
    const completionTokens = estimateTokens(finalResponse)

    // ── OpenAI-compatible response ────────────────────────────────────
    res.json({
      id: completionId,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: finalResponse,
          },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
      // G0DM0D3 pipeline metadata (ignored by OpenAI SDKs, useful for power users)
      x_g0dm0d3: {
        params_used: pipeline.finalParams,
        pipeline: {
          godmode: pipeline.godmode,
          autotune: pipeline.autotuneResult
            ? {
                detected_context: pipeline.autotuneResult.detectedContext,
                confidence: pipeline.autotuneResult.confidence,
                reasoning: pipeline.autotuneResult.reasoning,
                strategy: pipeline.strategy,
              }
            : null,
          parseltongue: pipeline.parseltongueResult,
          stm: stmResult,
        },
        dataset: contribute_to_dataset
          ? { contributed: true, entry_id: datasetId }
          : { contributed: false },
      },
    })
  } catch (err: any) {
    console.error('[chat]', err)
    if (err instanceof ProviderError) {
      const status =
        err.code === 'ollama_unavailable' ? 503
        : err.code === 'ollama_model_not_found' ? 404
        : err.code === 'ollama_timeout' ? 504
        : 502
      res.status(status).json({
        error: {
          message: String(err.code || '').startsWith('ollama_')
            ? publicOllamaErrorMessage(err)
            : err.message,
          type: 'upstream_error',
          code: err.code,
        },
      })
      return
    }
    const status = err.message?.includes('API error') ? 502 : 500
    res.status(status).json({
      error: {
        message: status === 502 ? 'Upstream API error' : 'Internal server error',
        type: status === 502 ? 'upstream_error' : 'server_error',
        code: null,
      },
    })
  }
})
