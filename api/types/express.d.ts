import type { Tier, TierConfig } from '../lib/tiers'

// Fields set by middleware/auth.ts (apiKeyAuth) and read by rate limiting,
// tier gates and the race/consortium routes.
declare global {
  namespace Express {
    interface Request {
      apiKeyId?: string
      tier?: Tier
      tierConfig?: TierConfig
    }
  }
}

export {}
