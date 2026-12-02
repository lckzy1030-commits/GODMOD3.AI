/**
 * Final sampling parameters sent upstream.
 *
 * Provenance comes from the request body, never from the values: a key the
 * caller sent is explicit and is passed through untouched; every other key
 * comes from AutoTune or a route default and may receive the GODMODE boost,
 * after which AutoTune's technical limits are applied again.
 */

import { enforceTechnicalLimits, type AutoTuneParams } from '../../src/lib/autotune'
import { applyGodmodeBoost } from './ultraplinian'

export type SamplingParams = Record<string, number | undefined>

export const SAMPLING_KEYS = [
  'temperature', 'top_p', 'top_k',
  'frequency_penalty', 'presence_penalty', 'repetition_penalty',
] as const

/** Keys of `body` that the caller actually sent (null and undefined do not count). */
export function explicitSamplingKeys(body: Record<string, unknown>): Set<string> {
  return new Set(SAMPLING_KEYS.filter(key => body[key] !== undefined && body[key] !== null))
}

export function finalizeSamplingParams(options: {
  params: SamplingParams
  explicit: Record<string, number | undefined>
  godmode: boolean
  technicalLimits?: Partial<AutoTuneParams>
}): SamplingParams {
  const { params, explicit, godmode, technicalLimits } = options
  const explicitKeys = explicitSamplingKeys(explicit)

  const result = godmode ? applyGodmodeBoost(params) : { ...params }
  for (const key of explicitKeys) result[key] = explicit[key]

  return enforceTechnicalLimits(result, technicalLimits, explicitKeys)
}
