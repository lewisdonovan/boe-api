import { MemoryCache, type CacheStore } from './cache.js';
import { HttpError, NotFoundError, ParseError } from './errors.js';
import { VERSION } from './version.js';

export const DEFAULT_USER_AGENT = `boe-api/${VERSION} (+https://github.com/lewisdonovan/boe-api)`;

/** Options shared by every client. All of them are optional. */
export interface HttpOptions {
  /** Custom fetch implementation (tests, proxies). Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Sent as `User-Agent`. Defaults to `boe-api/<version> (+repo URL)`. */
  userAgent?: string;
  /** Cache store, or `false` to disable caching. Defaults to an in-memory cache. */
  cache?: CacheStore | false;
  /** How long a successful response stays cached. Default 5 minutes. */
  cacheTtlMs?: number;
  /** Minimum gap between two requests to the same client. Default 250 ms. */
  minIntervalMs?: number;
  /** Retries on HTTP 429, 5xx and network errors. Default 2. */
  retries?: number;
  /** Per-request timeout. Default 30 seconds. */
  timeoutMs?: number;
  /** Test hook: replaces the sleep used for rate limiting and back-off. */
  sleep?: (ms: number) => Promise<void>;
  /** Test hook: replaces `Date.now`. */
  now?: () => number;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  /** Override the cache TTL for this request. `0` bypasses the cache. */
  cacheTtlMs?: number;
  /** Message for the `NotFoundError` thrown on HTTP 404. */
  notFound?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Polite HTTP client: caching, rate limiting, retries with back-off, a clear User-Agent. */
export class HttpClient {
  readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cache: CacheStore | undefined;
  private readonly cacheTtlMs: number;
  private readonly minIntervalMs: number;
  private readonly retries: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();
  private lastStart = Number.NEGATIVE_INFINITY;

  constructor(options: HttpOptions = {}) {
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.cache = options.cache === false ? undefined : (options.cache ?? new MemoryCache());
    this.cacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
    this.minIntervalMs = options.minIntervalMs ?? 250;
    this.retries = options.retries ?? 2;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
  }

  /** GET a URL and return the body text. Cached when a cache is configured. */
  async getText(url: string, options: RequestOptions = {}): Promise<string> {
    const ttl = options.cacheTtlMs ?? this.cacheTtlMs;
    const headers: Record<string, string> = { 'user-agent': this.userAgent, ...lowerKeys(options.headers) };
    const cacheKey = `${url}\n${headers.accept ?? ''}`;
    if (this.cache && ttl > 0) {
      const hit = await this.cache.get(cacheKey);
      if (hit !== undefined) return hit;
    }
    const body = await this.withRateLimit(() => this.fetchWithRetry(url, headers, options.notFound));
    if (this.cache && ttl > 0) await this.cache.set(cacheKey, body, ttl);
    return body;
  }

  /** GET a URL and parse the body as JSON. */
  async getJson<T = unknown>(url: string, options: RequestOptions = {}): Promise<T> {
    const text = await this.getText(url, {
      ...options,
      headers: { accept: 'application/json', ...options.headers },
    });
    try {
      return JSON.parse(text) as T;
    } catch (cause) {
      throw new ParseError(`Invalid JSON from ${url}`, { cause });
    }
  }

  /** Memoise an async computation in the cache store. Used for multi-step APIs (e.g. AEMET). */
  async remember(key: string, ttlMs: number, produce: () => Promise<string>): Promise<string> {
    const ttl = ttlMs;
    if (this.cache && ttl > 0) {
      const hit = await this.cache.get(key);
      if (hit !== undefined) return hit;
    }
    const value = await produce();
    if (this.cache && ttl > 0) await this.cache.set(key, value, ttl);
    return value;
  }

  /** The configured default cache TTL, for callers that build their own cache keys. */
  get defaultCacheTtlMs(): number {
    return this.cacheTtlMs;
  }

  private withRateLimit<T>(task: () => Promise<T>): Promise<T> {
    const run = async () => {
      const wait = this.lastStart + this.minIntervalMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastStart = this.now();
      return task();
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async fetchWithRetry(
    url: string,
    headers: Record<string, string>,
    notFound?: string,
  ): Promise<string> {
    let attempt = 0;
    for (;;) {
      let failure: unknown;
      let retryable = true;
      let retryAfterMs: number | undefined;
      try {
        const res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(this.timeoutMs) });
        const body = await decodeBody(res);
        if (res.ok) return body;
        if (res.status === 404) throw new NotFoundError(notFound ?? `Not found: ${url}`, url);
        failure = new HttpError(res.status, url, body.slice(0, 500));
        retryable = res.status === 429 || res.status >= 500;
        retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
      } catch (error) {
        if (error instanceof NotFoundError) throw error;
        failure = error; // network error or timeout: worth retrying
      }
      if (!retryable || attempt >= this.retries) throw failure;
      attempt += 1;
      await this.sleep(retryAfterMs ?? 500 * 2 ** (attempt - 1));
    }
  }
}

function lowerKeys(headers: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(seconds * 1000, 30_000);
  return undefined;
}

/** Decode the body using the charset of the response (AEMET answers in ISO-8859-15), UTF-8 by default. */
async function decodeBody(res: Response): Promise<string> {
  const charset = /charset=([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1]?.toLowerCase();
  if (!charset || charset === 'utf-8' || charset === 'utf8') return res.text();
  const bytes = await res.arrayBuffer();
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}
