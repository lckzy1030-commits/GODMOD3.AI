/** Shared GET /v1/providers client cache so Settings and the model list do not refetch on every mount. */

export const PROVIDER_CATALOG_TTL_MS = 30_000

type Catalog = { providers: any[] }

let cache: { key: string; at: number; body: Catalog } | null = null
let inflight: { key: string; promise: Promise<Catalog | null> } | null = null

export function resetProviderCatalogCache() {
  cache = null
  inflight = null
}

export async function fetchProviderCatalog(
  apiBaseUrl: string,
  godmodeApiKey: string,
): Promise<Catalog | null> {
  const base = apiBaseUrl.replace(/\/$/, '')
  const key = `${base}\0${godmodeApiKey}`
  const now = Date.now()
  if (cache && cache.key === key && now - cache.at < PROVIDER_CATALOG_TTL_MS) {
    return cache.body
  }
  if (inflight && inflight.key === key) return inflight.promise

  const promise = (async () => {
    const res = await fetch(`${base}/v1/providers`, {
      headers: { Authorization: `Bearer ${godmodeApiKey}` },
    })
    if (!res.ok) throw new Error(res.status === 401 ? 'GODMOD3 API key rejected' : `HTTP ${res.status}`)
    const body = await res.json() as Catalog
    cache = { key, at: Date.now(), body }
    return body
  })()

  inflight = { key, promise }
  try {
    return await promise
  } finally {
    if (inflight?.promise === promise) inflight = null
  }
}
