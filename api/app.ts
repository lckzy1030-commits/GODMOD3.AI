/**
 * G0DM0D3 API application.
 *
 * Composes the routes that exist in this repository's api/ directory.
 * The Hugging Face Space variant (HF/api/server.ts) additionally serves
 * /v1/models, /v1/transform, a raw /v1/ultraplinian route and a static UI;
 * those routes do not exist here and are not mounted.
 */

import express, { type NextFunction, type Request, type Response } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import { apiKeyAuth } from './middleware/auth'
import { rateLimit } from './middleware/rateLimit'
import { providersProbeLimit } from './middleware/providersProbeLimit'
import { tierGate } from './middleware/tierGate'
import { getPublisherStatus } from './lib/hf-publisher'
import { chatRoutes } from './routes/chat'
import { consortiumRoutes } from './routes/consortium'
import { autotuneRoutes } from './routes/autotune'
import { parseltongueRoutes } from './routes/parseltongue'
import { feedbackRoutes } from './routes/feedback'
import { datasetRoutes } from './routes/dataset'
import { metadataRoutes } from './routes/metadata'
import { ollamaStatus } from './lib/providers/ollama'

export const API_VERSION = '0.4.0'

const DEFAULT_CORS_ORIGINS = ['https://godmod3.ai', 'http://localhost:3000', 'http://127.0.0.1:3000']

/** CORS_ORIGIN: '*' for any origin, or a comma-separated allow-list. */
export function resolveCorsOrigin(value = process.env.CORS_ORIGIN): true | string[] {
  if (value?.trim() === '*') return true
  const origins = (value || '').split(',').map(o => o.trim()).filter(Boolean)
  return origins.length > 0 ? origins : DEFAULT_CORS_ORIGINS
}

function datasetExportGate(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== 'GET' || req.path !== '/export') return next()
  const gate = req.query.format === 'jsonl' ? 'dataset:jsonl' : 'dataset:export'
  tierGate(gate)(req, res, next)
}

export function createApp() {
  const app = express()

  app.disable('x-powered-by')
  app.use(helmet())
  app.use(cors({ origin: resolveCorsOrigin(), credentials: false }))
  app.use(express.json({ limit: '1mb' }))

  // ── Public ────────────────────────────────────────────────────────────
  app.get('/v1/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: Date.now() })
  })

  app.get('/v1/info', (_req, res) => {
    res.json({
      name: 'G0DM0D3 API',
      version: API_VERSION,
      endpoints: {
        'GET  /v1/health': 'Liveness check (no auth)',
        'GET  /v1/providers': 'OpenRouter / Ollama availability (auth). Ollama localhost is the Node host, not the browser.',
        'GET  /v1/tier': 'Current tier, limits and feature access',
        'POST /v1/chat/completions': 'OpenAI-compatible chat; model "ultraplinian[-tier]" races models, "consortium[-tier]" synthesizes',
        'POST /v1/consortium/completions': 'CONSORTIUM synthesis with SSE phases',
        'POST /v1/autotune/analyze': 'Context analysis and parameter tuning',
        'POST /v1/parseltongue/encode': 'Obfuscate trigger words',
        'POST /v1/parseltongue/detect': 'Detect trigger words',
        'GET  /v1/parseltongue/techniques': 'List obfuscation techniques',
        'POST /v1/feedback': 'Submit feedback for the EMA learning loop',
        'GET  /v1/feedback/stats': 'Feedback loop statistics',
        'GET  /v1/dataset/stats': 'Dataset statistics',
        'GET  /v1/dataset/export': 'Dataset export (tier-gated)',
        'DELETE /v1/dataset/:id': 'Delete a dataset entry',
        'GET  /v1/metadata/stats': 'Content-free usage analytics',
        'GET  /v1/metadata/events': 'Raw metadata events (tier-gated)',
      },
      not_available: {
        'POST /v1/ultraplinian/completions': 'Raw ULTRAPLINIAN SSE route is only in HF/api; use /v1/chat/completions with model "ultraplinian"',
      },
      authentication: {
        api_key: process.env.GODMODE_API_KEYS || process.env.GODMODE_API_KEY
          ? 'Required: Authorization: Bearer <key>'
          : 'Disabled (no GODMODE_API_KEY(S) set)',
        openrouter_key: process.env.OPENROUTER_API_KEY
          ? 'Server-provided'
          : 'Caller must send openrouter_api_key in the request body for OpenRouter models',
        ollama: 'No API key. OLLAMA_HOST (default http://127.0.0.1:11434) is the Node process host, not the user PC if the API is remote. Models use the ollama: prefix.',
      },
      publisher: getPublisherStatus(),
    })
  })

  // ── Authenticated ─────────────────────────────────────────────────────
  app.get('/v1/providers', apiKeyAuth, providersProbeLimit, async (_req, res) => {
    const ollama = await ollamaStatus()
    res.json({
      providers: [
        {
          id: 'openrouter',
          available: !!(process.env.OPENROUTER_API_KEY),
          reason: process.env.OPENROUTER_API_KEY
            ? undefined
            : 'Pass openrouter_api_key on each request, or set OPENROUTER_API_KEY on the server.',
        },
        {
          id: 'ollama',
          available: ollama.available,
          host_configured: true,
          models: ollama.models,
          error: ollama.error,
        },
      ],
    })
  })

  app.get('/v1/tier', apiKeyAuth, (req, res) => {
    const config = req.tierConfig!
    res.json({
      tier: config.name,
      label: config.label,
      limits: config.rateLimit,
      features: {
        ultraplinian_tiers: config.ultraplinianTiers,
        max_race_models: config.maxRaceModels,
        research_access: config.researchAccess,
        dataset_export_formats: config.datasetExportFormats,
        can_flush: config.canFlush,
        can_access_metadata_events: config.canAccessMetadataEvents,
        can_download_corpus: config.canDownloadCorpus,
      },
    })
  })

  app.use('/v1/chat', apiKeyAuth, rateLimit, chatRoutes)
  app.use('/v1/consortium', apiKeyAuth, rateLimit, consortiumRoutes)
  app.use('/v1/autotune', apiKeyAuth, rateLimit, autotuneRoutes)
  app.use('/v1/parseltongue', apiKeyAuth, rateLimit, parseltongueRoutes)
  app.use('/v1/feedback', apiKeyAuth, rateLimit, feedbackRoutes)
  app.use('/v1/dataset', apiKeyAuth, rateLimit, datasetExportGate, datasetRoutes)
  app.use('/v1/metadata', apiKeyAuth, metadataRoutes)

  // The web client calls this route when ULTRAPLINIAN mode is enabled with an
  // API URL configured; answer with an actionable error instead of a bare 404.
  app.post('/v1/ultraplinian/completions', apiKeyAuth, (_req, res) => {
    res.status(501).json({
      error: 'ULTRAPLINIAN raw SSE endpoint is not available on this server. Use POST /v1/chat/completions with model "ultraplinian", or deploy HF/api.',
    })
  })

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found. See GET /v1/info for available endpoints.' })
  })

  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON body' })
      return
    }
    if (err.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body too large (max 1mb)' })
      return
    }
    console.error('[API Error]', err.message)
    res.status(500).json({ error: 'Internal server error' })
  })

  return app
}
