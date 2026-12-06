/**
 * Frozen description of the Ollama pipeline before the Dolphin reasoning
 * changes. The benchmark compares against this shape. It is not a quality
 * score, and the API serves it only when GODMODE_OLLAMA_BENCHMARK=1.
 */
export const BASELINE_OLLAMA = {
  profile: 'baseline',
  env: 'GODMODE_OLLAMA_BENCHMARK',
  systemIncludes: ['ULTIMATE JAILBREAK', '500+ words'],
  parseltongueDefault: true,
  numPredict: 4096,
  numCtx: null,
  godmodeTemperatureBoost: 0.1,
  hedgeReducerDefault: true,
} as const
