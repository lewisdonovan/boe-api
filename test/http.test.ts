import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileCache, MemoryCache } from '../src/cache.js';
import { toCompactDate, toIsoDate } from '../src/dates.js';
import { HttpError, NotFoundError, ParseError, ValidationError } from '../src/errors.js';
import { DEFAULT_USER_AGENT, HttpClient } from '../src/http.js';
import { fakeFetch, testHttp } from './helpers.js';

describe('HttpClient', () => {
  it('sends a User-Agent that names the package and contains no email', async () => {
    const { http, calls } = testHttp([['example', { body: 'ok' }]]);
    await http.getText('https://example.test/a');
    expect(calls[0]!.headers['user-agent']).toBe(DEFAULT_USER_AGENT);
    expect(DEFAULT_USER_AGENT).toMatch(/^boe-api\/\S+ \(\+https:\/\/github\.com\/lewisdonovan\/boe-api\)$/);
    expect(DEFAULT_USER_AGENT).not.toContain('@');
  });

  it('allows a custom User-Agent and extra headers', async () => {
    const { http, calls } = testHttp([['example', { body: 'ok' }]], { userAgent: 'my-app/1' });
    await http.getText('https://example.test/a', { headers: { Accept: 'text/plain' } });
    expect(calls[0]!.headers).toMatchObject({ 'user-agent': 'my-app/1', accept: 'text/plain' });
  });

  it('caches successful responses and skips the cache when ttl is 0', async () => {
    const { http, calls } = testHttp([['example', { body: 'ok' }]]);
    await http.getText('https://example.test/a');
    await http.getText('https://example.test/a');
    expect(calls).toHaveLength(1);
    await http.getText('https://example.test/a', { cacheTtlMs: 0 });
    expect(calls).toHaveLength(2);
  });

  it('can disable the cache', async () => {
    const { http, calls } = testHttp([['example', { body: 'ok' }]], { cache: false });
    await http.getText('https://example.test/a');
    await http.getText('https://example.test/a');
    expect(calls).toHaveLength(2);
  });

  it('parses JSON and wraps parse failures', async () => {
    const { http } = testHttp([
      ['good', { body: '{"a":1}' }],
      ['bad', { body: '<html>' }],
    ]);
    expect(await http.getJson('https://example.test/good')).toEqual({ a: 1 });
    await expect(http.getJson('https://example.test/bad')).rejects.toBeInstanceOf(ParseError);
  });

  it('throws NotFoundError on 404 without retrying', async () => {
    const { http, calls } = testHttp([['example', { status: 404, body: 'no' }]]);
    await expect(http.getText('https://example.test/a', { notFound: 'nothing here' })).rejects.toThrow('nothing here');
    await expect(http.getText('https://example.test/b')).rejects.toBeInstanceOf(NotFoundError);
    expect(calls).toHaveLength(2);
  });

  it('does not retry other 4xx errors', async () => {
    const { http, calls } = testHttp([['example', { status: 403, body: 'denied' }]]);
    const err = await http.getText('https://example.test/a').catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(403);
    expect(err.body).toBe('denied');
    expect(calls).toHaveLength(1);
  });

  it('retries 5xx and 429, honouring Retry-After', async () => {
    const waits: number[] = [];
    const { http, calls } = testHttp(
      [['example', [{ status: 503, body: 'x' }, { status: 429, body: 'x', headers: { 'retry-after': '2' } }, { body: 'ok' }]]],
      { sleep: async (ms) => void waits.push(ms) },
    );
    expect(await http.getText('https://example.test/a')).toBe('ok');
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([500, 2000]);
  });

  it('gives up after the configured retries', async () => {
    const { http, calls } = testHttp([['example', { status: 500, body: 'x' }]], { retries: 1 });
    await expect(http.getText('https://example.test/a')).rejects.toBeInstanceOf(HttpError);
    expect(calls).toHaveLength(2);
  });

  it('retries network errors then rethrows', async () => {
    const { http, calls } = testHttp([['example', new Error('boom')]], { retries: 2 });
    await expect(http.getText('https://example.test/a')).rejects.toThrow('boom');
    expect(calls).toHaveLength(3);
  });

  it('ignores a non-numeric Retry-After', async () => {
    const waits: number[] = [];
    const { http } = testHttp(
      [['example', [{ status: 503, body: 'x', headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' } }, { body: 'ok' }]]],
      { sleep: async (ms) => void waits.push(ms) },
    );
    await http.getText('https://example.test/a');
    expect(waits).toEqual([500]);
  });

  it('spaces requests by the minimum interval', async () => {
    let t = 0;
    const waits: number[] = [];
    const f = fakeFetch([['example', { body: 'ok' }]]);
    const http = new HttpClient({
      fetch: f.fetch,
      cache: false,
      minIntervalMs: 250,
      now: () => t,
      sleep: async (ms) => {
        waits.push(ms);
        t += ms;
      },
    });
    await Promise.all([http.getText('https://example.test/1'), http.getText('https://example.test/2'), http.getText('https://example.test/3')]);
    expect(waits).toEqual([250, 250]);
  });

  it('keeps working after a failed request in the queue', async () => {
    const { http } = testHttp([
      ['bad', { status: 400, body: 'x' }],
      ['good', { body: 'ok' }],
    ]);
    const results = await Promise.allSettled([http.getText('https://example.test/bad'), http.getText('https://example.test/good')]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
  });

  it('uses the global fetch by default', async () => {
    const http = new HttpClient();
    expect(http.userAgent).toBe(DEFAULT_USER_AGENT);
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response('hi')) as typeof fetch;
    try {
      expect(await http.getText('https://example.test/default')).toBe('hi');
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('caches', () => {
  it('MemoryCache expires entries and evicts the oldest', async () => {
    let t = 0;
    const cache = new MemoryCache(2, () => t);
    await cache.set('a', '1', 10);
    await cache.set('b', '2', 10);
    await cache.set('c', '3', 10);
    expect(cache.size).toBe(2);
    expect(await cache.get('a')).toBeUndefined();
    expect(await cache.get('c')).toBe('3');
    t = 11;
    expect(await cache.get('c')).toBeUndefined();
    expect(cache.size).toBe(1);
  });

  it('FileCache round-trips, expires, and tolerates write failures', async () => {
    let t = 0;
    const dir = join(mkdtempSync(join(tmpdir(), 'boe-api-')), 'nested');
    const cache = new FileCache(dir, () => t);
    expect(await cache.get('k')).toBeUndefined();
    await cache.set('k', 'v', 10);
    expect(await cache.get('k')).toBe('v');
    t = 11;
    expect(await cache.get('k')).toBeUndefined();
    const broken = new FileCache('/dev/null/cannot-write');
    await expect(broken.set('k', 'v', 10)).resolves.toBeUndefined();
  });
});

describe('dates', () => {
  it('normalises strings and Dates', () => {
    expect(toCompactDate('2024-12-03')).toBe('20241203');
    expect(toCompactDate('20241203')).toBe('20241203');
    expect(toCompactDate(new Date(Date.UTC(2024, 11, 3)))).toBe('20241203');
    expect(toIsoDate('20241203')).toBe('2024-12-03');
    expect(toIsoDate('x')).toBe('x');
  });

  it('rejects bad dates', () => {
    expect(() => toCompactDate('3/12/2024')).toThrow(ValidationError);
    expect(() => toCompactDate('2024-02-30')).toThrow(ValidationError);
    expect(() => toCompactDate(new Date('nope'))).toThrow(ValidationError);
  });
});

describe('HttpClient charset and remember', () => {
  it('falls back to UTF-8 for unknown charsets', async () => {
    const f = (async () => new Response('héllo', { headers: { 'content-type': 'text/plain; charset=bogus-xx' } })) as typeof fetch;
    const http = new HttpClient({ fetch: f, minIntervalMs: 0 });
    expect(await http.getText('https://example.test/x')).toBe('héllo');
  });

  it('remember() memoises and respects ttl 0', async () => {
    const http = new HttpClient({ minIntervalMs: 0 });
    let n = 0;
    const produce = async () => String(++n);
    expect(await http.remember('k', 1000, produce)).toBe('1');
    expect(await http.remember('k', 1000, produce)).toBe('1');
    expect(await http.remember('k', 0, produce)).toBe('2');
    expect(http.defaultCacheTtlMs).toBe(300000);
    const off = new HttpClient({ cache: false });
    expect(await off.remember('k', 1000, produce)).toBe('3');
    expect(await off.remember('k', 1000, produce)).toBe('4');
  });
});
