import { AemetClient } from './aemet.js';
import { BoeClient } from './boe.js';
import { BormeClient } from './borme.js';
import { MemoryCache } from './cache.js';
import { type HttpOptions } from './http.js';
import { IneClient } from './ine.js';

export interface BoeApiOptions extends HttpOptions {
  /** Your AEMET OpenData key. Falls back to nothing: AEMET calls throw without it. */
  aemetApiKey?: string;
}

/** Every client, sharing one cache and one User-Agent. */
export interface BoeApi {
  boe: BoeClient;
  borme: BormeClient;
  aemet: AemetClient;
  ine: IneClient;
}

/** Create all four clients with shared options. Each source still gets its own rate limiter. */
export function createBoeApi(options: BoeApiOptions = {}): BoeApi {
  const { aemetApiKey, ...http } = options;
  const shared: HttpOptions = { ...http, cache: http.cache ?? new MemoryCache() };
  return {
    boe: new BoeClient(shared),
    borme: new BormeClient(shared),
    aemet: new AemetClient({ ...shared, ...(aemetApiKey ? { apiKey: aemetApiKey } : {}) }),
    ine: new IneClient({ cacheTtlMs: 3_600_000, ...shared }),
  };
}
