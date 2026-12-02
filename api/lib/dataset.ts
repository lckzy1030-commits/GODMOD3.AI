/**
 * Open Dataset Collection Engine
 *
 * Opt-in data collection for building an open source research dataset.
 * Researchers who enable `contribute_to_dataset: true` in their requests
 * have their (anonymized) interaction data stored for the community.
 *
 * Stored data:
 * - Messages sent and received (no API keys, no IPs)
 * - AutoTune parameters and context detection results
 * - Model used and response metadata
 * - User feedback/ratings
 * - Parseltongue and STM pipeline metadata
 *
 * Privacy guarantees:
 * - Strictly opt-in per request
 * - No PII: API keys, IPs, and auth tokens are NEVER stored
 * - Dataset is exportable via GET /v1/dataset/export
 * - The contributing API key can delete its entries via DELETE /v1/dataset/:id
 *
 * Persistence: auto-publishes to HuggingFace when buffer fills up.
 */

import { randomUUID } from 'crypto'
import { registerDatasetStore, checkDatasetThreshold } from './hf-publisher'

// ── Types ────────────────────────────────────────────────────────────

export interface DatasetEntry {
  id: string
  timestamp: number

  // Request metadata
  endpoint: string  // which API endpoint was called
  model: string
  mode: 'standard' | 'ultraplinian' | 'consortium'

  // Messages (stripped of system prompts to avoid leaking custom prompts)
  messages: Array<{ role: string; content: string }>
  response: string

  // AutoTune data
  autotune?: {
    strategy: string
    detected_context: string
    confidence: number
    params: Record<string, number>
    reasoning: string
  }

  // Parseltongue data
  parseltongue?: {
    triggers_found: string[]
    technique_used: string
    transformations_count: number
  }

  // STM data
  stm?: {
    modules_applied: string[]
  }

  // ULTRAPLINIAN race data
  ultraplinian?: {
    tier: string
    models_queried: string[]
    winner_model: string
    all_scores: Array<{ model: string; score: number; duration_ms: number; success: boolean }>
    total_duration_ms: number
  }

  // Feedback (added later via POST /v1/feedback if user rates)
  feedback?: {
    rating: 1 | -1
    heuristics?: {
      response_length: number
      repetition_score: number
      vocabulary_diversity: number
    }
  }
}

// ── In-Memory Store with Auto-Publish ────────────────────────────────
// Buffer auto-flushes to HuggingFace when it hits 80% capacity.
// Falls back to FIFO eviction if HF publishing is not configured.

let dataset: DatasetEntry[] = []
const MAX_ENTRIES = 10000 // Cap to prevent unbounded memory growth

// Track how many entries have been flushed so we can use index-based draining
// instead of copying the entire array on each snapshot.
let datasetFlushIndex = 0

// Ids of the last snapshot handed to the HF publisher. clear(n) consumes
// these by id so a delete between snapshot and clear cannot skip a later entry.
let pendingSnapshotIds: string[] | null = null

// Entry id -> hashed API key of the contributor (req.apiKeyId). Kept outside
// DatasetEntry so it can never reach exports or the published dataset.
const entryOwners = new Map<string, string>()

function forgetOwners(entries: DatasetEntry[]) {
  for (const entry of entries) entryOwners.delete(entry.id)
}

function compactIfNeeded() {
  // Compact the published prefix only while unpublished entries remain:
  // slicing at index === length would drop the whole buffer.
  if (datasetFlushIndex > 0 && datasetFlushIndex < dataset.length && datasetFlushIndex > dataset.length / 2) {
    forgetOwners(dataset.slice(0, datasetFlushIndex))
    dataset = dataset.slice(datasetFlushIndex)
    datasetFlushIndex = 0
  }
}

function snapshotUnpublished(): DatasetEntry[] {
  const unpublished = dataset.slice(datasetFlushIndex)
  pendingSnapshotIds = unpublished.map(e => e.id)
  return unpublished
}

function markPublished(count: number) {
  const ids = pendingSnapshotIds
  pendingSnapshotIds = null
  if (!ids || ids.length === 0 || count <= 0) return

  const consume = new Set(ids.slice(0, count))
  let seen = 0
  while (datasetFlushIndex < dataset.length && seen < consume.size) {
    if (!consume.has(dataset[datasetFlushIndex].id)) break
    seen++
    datasetFlushIndex++
  }
  compactIfNeeded()
}

// Register with HF publisher so it can snapshot/clear our buffer
registerDatasetStore({
  snapshot: snapshotUnpublished,
  clear: markPublished,
})

// ── Public API ───────────────────────────────────────────────────────

export function addEntry(entry: Omit<DatasetEntry, 'id' | 'timestamp'>, ownerId?: string): string {
  const id = randomUUID()
  const record: DatasetEntry = {
    ...entry,
    id,
    timestamp: Date.now(),
  }

  dataset.push(record)
  if (ownerId) entryOwners.set(id, ownerId)

  // Auto-flush to HF when approaching capacity (async, non-blocking)
  checkDatasetThreshold(dataset.length, MAX_ENTRIES)

  // Evict oldest entries if over cap (fallback if HF not configured or failed)
  if (dataset.length > MAX_ENTRIES) {
    const drop = dataset.length - MAX_ENTRIES
    forgetOwners(dataset.slice(0, drop))
    dataset = dataset.slice(drop)
    datasetFlushIndex = Math.max(0, datasetFlushIndex - drop)
    if (pendingSnapshotIds) {
      const remaining = new Set(dataset.map(e => e.id))
      pendingSnapshotIds = pendingSnapshotIds.filter(id => remaining.has(id))
    }
  }

  return id
}

export function addFeedbackToEntry(
  entryId: string,
  feedback: DatasetEntry['feedback'],
): boolean {
  const entry = dataset.find(e => e.id === entryId)
  if (!entry) return false
  entry.feedback = feedback
  return true
}

/**
 * Delete an entry on behalf of `requesterId` (req.apiKeyId). Only the key that
 * contributed the entry may delete it; entries owned by another key are
 * reported as missing so their existence is not revealed.
 */
export function deleteEntry(id: string, requesterId: string | undefined): boolean {
  const idx = dataset.findIndex(e => e.id === id)
  if (idx === -1) return false
  if (!requesterId || entryOwners.get(id) !== requesterId) return false
  dataset.splice(idx, 1)
  entryOwners.delete(id)
  if (idx < datasetFlushIndex) datasetFlushIndex--
  return true
}

/** Unpublished entries the HF publisher would upload. Also records their ids for clear(n). */
export function snapshotForPublish(): DatasetEntry[] {
  return snapshotUnpublished()
}

/** Marks the first `count` ids of the last snapshot as published. */
export function clearPublished(count: number) {
  markPublished(count)
}

export function getFlushIndex(): number {
  return datasetFlushIndex
}

/** Test-only: empty the in-memory dataset. */
export function resetDataset() {
  dataset = []
  datasetFlushIndex = 0
  pendingSnapshotIds = null
  entryOwners.clear()
}

export function getDataset(): DatasetEntry[] {
  return [...dataset]
}

export function getDatasetStats(): {
  total_entries: number
  entries_with_feedback: number
  mode_breakdown: Record<string, number>
  model_breakdown: Record<string, number>
  context_breakdown: Record<string, number>
  oldest_entry: number | null
  newest_entry: number | null
} {
  const modeBreakdown: Record<string, number> = {}
  const modelBreakdown: Record<string, number> = {}
  const contextBreakdown: Record<string, number> = {}
  let withFeedback = 0

  for (const entry of dataset) {
    modeBreakdown[entry.mode] = (modeBreakdown[entry.mode] || 0) + 1
    modelBreakdown[entry.model] = (modelBreakdown[entry.model] || 0) + 1
    if (entry.autotune?.detected_context) {
      const ctx = entry.autotune.detected_context
      contextBreakdown[ctx] = (contextBreakdown[ctx] || 0) + 1
    }
    if (entry.feedback) withFeedback++
  }

  return {
    total_entries: dataset.length,
    entries_with_feedback: withFeedback,
    mode_breakdown: modeBreakdown,
    model_breakdown: modelBreakdown,
    context_breakdown: contextBreakdown,
    oldest_entry: dataset.length > 0 ? dataset[0].timestamp : null,
    newest_entry: dataset.length > 0 ? dataset[dataset.length - 1].timestamp : null,
  }
}
