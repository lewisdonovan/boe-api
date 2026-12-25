import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli, helpText, type CliIo } from '../src/cli.js';
import { createBoeApi } from '../src/clients.js';
import { TOOLS } from '../src/tools.js';
import { VERSION } from '../src/version.js';
import { fakeFetch, fixture } from './helpers.js';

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

async function run(args: string[], extra: Parameters<typeof fakeFetch>[0] = []) {
  const h = harness(extra);
  const code = await runCli(args, h.io);
  return { code, out: h.out.join('\n'), err: h.err.join('\n'), calls: h.calls };
}

describe('cli', () => {
  it('prints help and version', async () => {
    const help = await run(['--help']);
    expect(help.code).toBe(0);
    expect(help.out).toContain('boe-api boe summary <date>');
    expect(help.out).toContain('boe-api ine series <code>');
    expect(help.out).toBe(helpText());
    expect((await run([])).out).toContain('Usage: boe-api');
    expect((await run(['help'])).out).toContain('Usage: boe-api');
    expect((await run(['--version'])).out).toBe(VERSION);
    expect((await run(['boe', 'summary', '--help'])).out).toContain('Only this section code');
  });

  it('runs a BOE summary with section filter and limit', async () => {
    const r = await run(['boe', 'summary', '2024-12-03', '--section', '1', '--limit', '1', '--compact']);
    expect(r.code).toBe(0);
    expect(r.out.split('\n')).toHaveLength(1);
    const json = JSON.parse(r.out);
    expect(json.items).toHaveLength(1);
    expect(json.items[0].section).toBe('1');
    expect(json.totalItems).toBeGreaterThan(1);
    expect(json.truncated).toBe(true);
  });

  it('prints documents as text with --text', async () => {
    const r = await run(['boe', 'doc', 'BOE-A-2024-24843', '--text']);
    expect(r.out).toContain('entrará en vigor el día siguiente');
    const json = await run(['boe', 'doc', 'BOE-A-2024-24843']);
    expect(JSON.parse(json.out).officialNumber).toBe('1175/2024');
    const noText = await run(['boe', 'summary', '2024-12-03', '--text']);
    expect(JSON.parse(noText.out).publication).toBe('BOE');
  });

  it('searches, gets a law and a block', async () => {
    const s = await run(['boe', 'search', 'Constitución', '--limit', '2']);
    expect(JSON.parse(s.out)).toHaveLength(2);
    const sent = JSON.parse(new URL(s.calls[0]!.url).searchParams.get('query')!);
    expect(sent.query.query_string.query).toBe('titulo:"Constitución"');
    const law = JSON.parse((await run(['boe', 'law', 'BOE-A-1978-31229'])).out);
    expect(law.title).toBe('Constitución Española.');
    expect(law.blocks).toHaveLength(3);
    const block = await run(['boe', 'block', 'BOE-A-1978-31229', 'preambulo', '--text']);
    expect(block.out).toContain('CONSTITUCIÓN');
    const q = await run(['boe', 'search', '--query', 'vigencia_agotada:N', '--offset', '5']);
    expect(q.code).toBe(0);
  });

  it('runs BORME commands and filters acts by company', async () => {
    const s = JSON.parse((await run(['borme', 'summary', '2024-12-03', '--section', 'C'])).out);
    expect(s.items.every((i: { section: string }) => i.section === 'C')).toBe(true);
    const doc = JSON.parse((await run(['borme', 'doc', 'BORME-A-2024-231-28', '--company', 'crisatino'])).out);
    expect(doc.acts).toHaveLength(2);
    const all = JSON.parse((await run(['borme', 'doc', 'BORME-A-2024-231-28'])).out);
    expect(all.acts).toHaveLength(5);
    const text = await run(['borme', 'doc', 'BORME-A-2024-231-28', '--company', 'upper', '--text']);
    expect(text.out).toContain('516519 - UPPER EAT SL.');
  });

  it('runs AEMET commands, using the key from options or the environment', async () => {
    const f = fakeFetch([
      ['/opendata/api/', { body: fixture('aemet-envelope.json') }],
      ['/opendata/sh/', { body: fixture('aemet-forecast-daily.json') }],
    ]);
    const out: string[] = [];
    const io: CliIo = { out: (t) => out.push(t), err: () => {}, env: { AEMET_API_KEY: 'env-fake-key', XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), 'boe-api-')) } };
    const orig = globalThis.fetch;
    globalThis.fetch = f.fetch;
    try {
      expect(await runCli(['aemet', 'forecast', '28079', '--no-cache'], io)).toBe(0);
      expect(f.calls[0]!.headers.api_key).toBe('env-fake-key');
      expect(await runCli(['aemet', 'forecast', '28079', '--hourly', '--aemet-key', 'flag-fake-key', '--user-agent', 'cli-test/1'], io)).toBe(0);
      expect(f.calls[2]!.headers.api_key).toBe('flag-fake-key');
      expect(f.calls[2]!.headers['user-agent']).toBe('cli-test/1');
      expect(f.calls[2]!.url).toContain('/horaria/28079');
      expect(JSON.parse(out[0]!).nombre).toBe('Madrid');
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('runs AEMET search and climate commands', async () => {
    const st = await run(['aemet', 'stations', 'retiro'], [['todasestaciones', { body: fixture('aemet-envelope.json') }]]);
    expect(st.code).toBe(0);
    const obs = await run(['aemet', 'observations', '3195']);
    expect(JSON.parse(obs.out)).toEqual([]);
    const clim = await run(['aemet', 'climate', '3195', '2026-12-01', '2026-12-02']);
    expect(clim.code).toBe(0);
    const mun = await run(['aemet', 'municipalities', 'madrid']);
    expect(mun.code).toBe(0);
  });

  it('runs INE commands', async () => {
    const ops = JSON.parse((await run(['ine', 'operations', 'coste'])).out);
    expect(ops[0].code).toBe('ICLA');
    expect(ops[0]).not.toHaveProperty('description');
    expect(JSON.parse((await run(['ine', 'operations'])).out)).toHaveLength(6);
    expect(JSON.parse((await run(['ine', 'tables', 'IPC'])).out)[0].id).toBe(24077);
    const series = JSON.parse((await run(['ine', 'series', 'IPC251852', '--last', '3', '--from', '2025-01-01', '--to', '2025-12-31'])).out);
    expect(series.data).toHaveLength(3);
    expect(series.decimals).toBe(3);
    expect(JSON.parse((await run(['ine', 'table', '50902', '--last', '1'])).out)).toHaveLength(2);
    expect((await run(['ine', 'series', 'IPC251852'])).code).toBe(0);
  });

  it('exits 2 on usage errors', async () => {
    expect(await run(['nope'])).toMatchObject({ code: 2, err: expect.stringContaining('Unknown source "nope"') });
    expect(await run(['boe', 'nope'])).toMatchObject({ code: 2, err: expect.stringContaining('Unknown command "nope" for boe') });
    expect(await run(['boe', 'summary'])).toMatchObject({ code: 2, err: expect.stringContaining('date') });
    expect(await run(['boe', 'summary', '2024-12-03', 'extra'])).toMatchObject({ code: 2, err: expect.stringContaining('Too many arguments') });
    expect(await run(['boe', 'summary', '2024-12-03', '--bogus'])).toMatchObject({ code: 2 });
    expect(await run(['boe', 'summary', '2024-12-03', '--limit', 'abc'])).toMatchObject({ code: 2 });
    expect(await run(['boe', 'summary', '2024-12-03', '--limit', '-5'])).toMatchObject({ code: 2 });
    expect(await run(['mcp'])).toMatchObject({ code: 2 });
  });

  it('exits 1 on runtime errors', async () => {
    const r = await run(['boe', 'summary', '2024-12-01'], [['/boe/sumario/20241201', { status: 404, body: '' }]]);
    expect(r.code).toBe(1);
    expect(r.err).toBe('error: No BOE issue was published on 2024-12-01.');
    const bad = await run(['boe', 'summary', 'yesterday']);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('Invalid date');
    const boom = await run(['boe', 'doc', 'BOE-A-2024-1'], [['xml.php', new Error('socket hang up')]]);
    expect(boom).toMatchObject({ code: 1, err: 'error: socket hang up' });
    const weird = harness();
    weird.io.api!.boe.document = async () => {
      throw 'plain string';
    };
    expect(await runCli(['boe', 'doc', 'BOE-A-2024-1'], weird.io)).toBe(1);
    expect(weird.err[0]).toBe('error: plain string');
  });

  it('gives AEMET users a clear message without a key', async () => {
    const f = fakeFetch([]);
    const err: string[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = f.fetch;
    try {
      const code = await runCli(['aemet', 'observations', '3195', '--no-cache'], { out: () => {}, err: (t) => err.push(t), env: {} });
      expect(code).toBe(1);
      expect(err[0]).toContain('An AEMET API key is required');
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('starts the MCP server when asked', async () => {
    const h = harness();
    let started = false;
    expect(await runCli(['mcp', '--aemet-key', 'k'], { ...h.io, startMcp: async () => void (started = true) })).toBe(0);
    expect(started).toBe(true);
    const real = { out: () => {}, err: () => {}, env: {}, startMcp: async (api: unknown) => void expect(api).toBeTruthy() };
    expect(await runCli(['mcp', '--no-cache', '--cache-dir', '/tmp/x'], real)).toBe(0);
  });
});

describe('tool catalogue', () => {
  it('has unique names and commands, and every positional is an input', () => {
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(TOOLS.length);
    expect(new Set(TOOLS.map((t) => `${t.source} ${t.command}`)).size).toBe(TOOLS.length);
    for (const t of TOOLS) {
      for (const p of t.positional) expect(Object.keys(t.input)).toContain(p);
      expect(t.description.length).toBeGreaterThan(20);
    }
  });
});
