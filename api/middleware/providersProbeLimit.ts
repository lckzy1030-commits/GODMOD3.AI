/**
 * Rate limit for GET /v1/providers only.
 * Separate buckets from the global chat/completions limiter so opening
 * Settings does not consume the free-tier lifetime quota.
 */

import type { Request, Response, NextFunction } from 'express'

const WINDOW_MS = 60 * 1000
const PER_MINUTE = 30

const buckets = new Map<string, number[]>()

const cleanup = setInterval(() => {
  const now = Date.now()
  for (const [key, stamps] of buckets) {
    const kept = stamps.filter(t => now - t < WINDOW_MS)
    if (kept.length === 0) buckets.delete(key)
    else buckets.set(key, kept)
  }
}, 10 * 60 * 1000)
if (typeof cleanup.unref === 'function') cleanup.unref()

export function providersProbeLimit(req: Request, res: Response, next: NextFunction): void {
  const keyId = req.apiKeyId || 'unknown'
  const now = Date.now()
  const stamps = (buckets.get(keyId) || []).filter(t => now - t < WINDOW_MS)
  if (stamps.length >= PER_MINUTE) {
    const retryAfter = Math.ceil((stamps[0] + WINDOW_MS - now) / 1000)
    res.status(429).json({
      error: 'Too many provider status checks',
      limit: PER_MINUTE,
      window: '1 minute',
      retry_after_seconds: retryAfter,
    })
    return
  }
  stamps.push(now)
  buckets.set(keyId, stamps)
  res.setHeader('X-RateLimit-Limit-Providers-Minute', PER_MINUTE)
  res.setHeader('X-RateLimit-Remaining-Providers-Minute', PER_MINUTE - stamps.length)
  next()
}
