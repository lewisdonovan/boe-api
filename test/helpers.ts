import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBoeApi } from '../src/clients.js';
import type { CliIo } from '../src/cli.js';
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

/** Routes covering every source, for CLI and MCP tests. */
const routes: Parameters<typeof fakeFetch>[0] = [
  ['/boe/sumario/20241203', { body: fixture('boe-sumario-20241203.json') }],
  ['/borme/sumario/20241203', { body: fixture('borme-sumario-20241203.json') }],
  ['xml.php?id=BOE-A-2024-24843', { body: fixture('boe-doc.xml') }],
  ['xml.php?id=BORME-A-2024-231-28', { body: fixture('borme-doc.xml') }],
  ['legislacion-consolidada?', { body: fixture('legislacion-search.json') }],
  ['/metadatos', { body: fixture('legislacion-metadatos.json') }],
  ['/texto/indice', { body: fixture('legislacion-indice.json') }],
  ['/texto/bloque/', { body: fixture('legislacion-bloque.xml') }],
  ['/opendata/api/', { body: fixture('aemet-envelope.json') }],
  ['/opendata/sh/', { body: '[]' }],
  ['/OPERACIONES_DISPONIBLES', { body: fixture('ine-operaciones.json') }],
  ['/TABLAS_OPERACION/', { body: fixture('ine-tablas-operacion.json') }],
  ['/SERIE/', { body: fixture('ine-serie.json') }],
  ['/DATOS_SERIE/', { body: fixture('ine-datos-serie.json') }],
  ['/DATOS_TABLA/', { body: fixture('ine-datos-tabla.json') }],
];

export function harness(extraRoutes: Parameters<typeof fakeFetch>[0] = [], env: Record<string, string> = {}) {
  const f = fakeFetch([...extraRoutes, ...routes]);
  const api = createBoeApi({ fetch: f.fetch, minIntervalMs: 0, sleep: async () => {}, aemetApiKey: 'fake-test-key' });
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (t) => out.push(t), err: (t) => err.push(t), env, api };
  return { io, out, err, calls: f.calls, api };
}

