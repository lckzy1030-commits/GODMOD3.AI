/**
 * G0DM0D3 API server entry point (npm run api, Dockerfile CMD).
 *
 * Environment:
 *   PORT                  default 7860 (Hugging Face Spaces convention)
 *   HOST                  default 0.0.0.0
 *   CORS_ORIGIN           '*' or comma-separated origins
 *   GODMODE_API_KEY(S)    bearer keys; auth is open when unset
 *   OPENROUTER_API_KEY    optional server-side key
 *   HF_TOKEN, HF_DATASET_REPO  optional dataset/metadata publishing
 */

import { createApp, API_VERSION } from './app'
import { startPeriodicFlush, shutdownFlush } from './lib/hf-publisher'

const PORT = parseInt(process.env.PORT || '7860', 10)
const HOST = process.env.HOST || '0.0.0.0'

const server = createApp().listen(PORT, HOST, () => {
  console.log(`[godmode] API v${API_VERSION} listening on http://${HOST}:${PORT} (see GET /v1/info)`)
})

startPeriodicFlush()

let shuttingDown = false
async function shutdown(signal: string) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[godmode] ${signal} received, shutting down`)
  server.close()
  try {
    await shutdownFlush()
  } finally {
    process.exit(0)
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
