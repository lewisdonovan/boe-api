import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpClient, type HttpOptions } from '../src/http.js';

export function fixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', name), 'utf8');
}

export interface Call {
  url: string;
  headers: Record<string, string>;
}

type Reply = { status?: number; body: string; headers?: Record<string, string> } | Error;

/** A fake fetch that serves canned replies by URL substring and records every call. */
export function fakeFetch(routes: Array<[string | RegExp, Reply | Reply[]]>) {
  const calls: Call[] = [];
  const counters = new Map<number, number>();
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const idx = routes.findIndex(([m]) => (typeof m === 'string' ? url.includes(m) : m.test(url)));
    if (idx < 0) throw new Error(`Unexpected request: ${url}`);
    const entry = routes[idx]![1];
    const n = counters.get(idx) ?? 0;
    counters.set(idx, n + 1);
    const reply = Array.isArray(entry) ? entry[Math.min(n, entry.length - 1)]! : entry;
    if (reply instanceof Error) throw reply;
    return new Response(reply.body, { status: reply.status ?? 200, headers: reply.headers });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

export function testHttp(routes: Parameters<typeof fakeFetch>[0], options: HttpOptions = {}) {
  const f = fakeFetch(routes);
  const http = new HttpClient({ fetch: f.fetch, minIntervalMs: 0, sleep: async () => {}, ...options });
  return { http, calls: f.calls };
}
