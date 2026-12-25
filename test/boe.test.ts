import { describe, expect, it } from 'vitest';
import { BoeClient } from '../src/boe.js';
import { NotFoundError, ParseError, ValidationError } from '../src/errors.js';
import { fixture, testHttp } from './helpers.js';

function client(routes: Parameters<typeof testHttp>[0]) {
  const { http, calls } = testHttp(routes);
  return { boe: new BoeClient({ http }), calls };
}

describe('BoeClient.summary', () => {
  it('parses the daily summary', async () => {
    const { boe, calls } = client([['/boe/sumario/20241203', { body: fixture('boe-sumario-20241203.json') }]]);
    const s = await boe.summary('2024-12-03');
    expect(calls[0]!.headers.accept).toBe('application/json');
    expect(s).toMatchObject({ publication: 'BOE', date: '2024-12-03', number: '291', id: 'BOE-S-2024-291' });
    expect(s.pdfUrl).toContain('BOE-S-2024-291.pdf');
    expect(s.items.length).toBeGreaterThan(3);
    expect(s.items[0]).toMatchObject({
      id: 'BOE-A-2024-25134',
      section: '1',
      sectionName: 'I. Disposiciones generales',
      department: 'JEFATURA DEL ESTADO',
      heading: 'Tratados internacionales',
      xmlUrl: 'https://www.boe.es/diario_boe/xml.php?id=BOE-A-2024-25134',
      pageStart: 164355,
    });
    expect(new Set(s.items.map((i) => i.section)).size).toBeGreaterThan(1);
  });

  it('accepts a Date and compact strings', async () => {
    const { boe, calls } = client([['/boe/sumario/', { body: fixture('boe-sumario-20241203.json') }]]);
    await boe.summary(new Date(Date.UTC(2024, 11, 3)));
    await boe.summary('20241203');
    expect(calls[0]!.url).toMatch(/20241203$/);
  });

  it('turns a 404 into a friendly NotFoundError', async () => {
    const { boe } = client([['/boe/sumario/', { status: 404, body: '<response/>' }]]);
    await expect(boe.summary('2024-12-01')).rejects.toThrow('No BOE issue was published on 2024-12-01.');
  });

  it('rejects bad dates before any request', async () => {
    const { boe, calls } = client([]);
    await expect(boe.summary('yesterday')).rejects.toBeInstanceOf(ValidationError);
    expect(calls).toHaveLength(0);
  });

  it('reports API errors in the envelope and unexpected payloads', async () => {
    const err = (code: string) => JSON.stringify({ status: { code, text: 'nope' }, data: '' });
    expect(await client([['/sumario/', { body: err('404') }]]).boe.summary('2024-12-03').catch((e) => e)).toBeInstanceOf(NotFoundError);
    expect(await client([['/sumario/', { body: err('500') }]]).boe.summary('2024-12-03').catch((e) => e)).toBeInstanceOf(ParseError);
    expect(await client([['/sumario/', { body: '{"hello":1}' }]]).boe.summary('2024-12-03').catch((e) => e)).toBeInstanceOf(ParseError);
    const noSumario = JSON.stringify({ status: { code: '200' }, data: {} });
    expect(await client([['/sumario/', { body: noSumario }]]).boe.summary('2024-12-03').catch((e) => e)).toBeInstanceOf(ParseError);
  });
});

describe('BoeClient.document', () => {
  it('parses metadata and text', async () => {
    const { boe, calls } = client([['xml.php?id=BOE-A-2024-24843', { body: fixture('boe-doc.xml') }]]);
    const doc = await boe.document('BOE-A-2024-24843');
    expect(calls[0]!.url).toBe('https://www.boe.es/diario_boe/xml.php?id=BOE-A-2024-24843');
    expect(doc).toMatchObject({
      id: 'BOE-A-2024-24843',
      officialNumber: '1175/2024',
      dispositionDate: '2024-11-28',
      publicationDate: '2024-11-29',
      journalNumber: '288',
      section: '1',
      rank: { code: '1340', name: 'Real Decreto' },
      department: { code: '9586', name: 'Ministerio de Transportes y Movilidad Sostenible' },
      pageStart: 160523,
      repealed: false,
      inForceFrom: '2024-11-30',
      eliUrl: 'https://www.boe.es/eli/es/rd/2024/11/28/1175',
    });
    expect(doc.title).toMatch(/^Real Decreto 1175\/2024/);
    expect(doc.paragraphs.length).toBeGreaterThan(10);
    expect(doc.paragraphs.some((p) => p.style === 'articulo')).toBe(true);
    expect(doc.text).toContain('entrará en vigor el día siguiente');
  });

  it('flattens inline tags and tables', async () => {
    const xml = `<documento><metadatos><identificador>BOE-A-2024-1</identificador><titulo>T</titulo></metadatos>
      <texto><p class="parrafo">Hola <i>mundo</i> &amp; amigos</p><table><tr><td><p>A</p></td><td>B</td></tr></table><p class="x"> </p></texto></documento>`;
    const { boe } = client([['xml.php', { body: xml }]]);
    const doc = await boe.document(' BOE-A-2024-1 ');
    expect(doc.paragraphs).toEqual([
      { style: 'parrafo', text: 'Hola mundo & amigos' },
      { style: 'tabla', text: 'A | B' },
    ]);
  });

  it('validates ids and detects missing documents', async () => {
    const { boe } = client([['xml.php', { body: '<documento/>' }]]);
    await expect(boe.document('../etc/passwd')).rejects.toBeInstanceOf(ValidationError);
    await expect(boe.document('BORME-A-2024-1')).rejects.toBeInstanceOf(ValidationError);
    await expect(boe.document('BOE-A-2024-1')).rejects.toBeInstanceOf(NotFoundError);
    const missing = client([['xml.php', { status: 404, body: '' }]]).boe;
    await expect(missing.document('BOE-A-2024-1')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('wraps malformed XML', async () => {
    const xml = '<documento><metadatos><titulo>T</titulo></metadatos></documento>';
    const { boe } = client([['xml.php', { body: xml }]]);
    await expect(boe.document('BOE-A-2024-1')).rejects.toBeInstanceOf(ParseError);
  });
});

describe('BoeClient legislation', () => {
  it('searches with a structured query and paging', async () => {
    const { boe, calls } = client([['legislacion-consolidada?', { body: fixture('legislacion-search.json') }]]);
    const items = await boe.searchLegislation({
      query: 'vigencia_agotada:N',
      title: 'Constitución "Española"',
      from: '2024-01-01',
      to: new Date(Date.UTC(2026, 11, 31)),
      limit: 2,
      offset: 4,
      sort: { field: 'fecha_publicacion' },
    });
    const url = new URL(calls[0]!.url);
    expect(JSON.parse(url.searchParams.get('query')!)).toEqual({
      query: { query_string: { query: '(vigencia_agotada:N) AND titulo:"Constitución \\"Española\\""' } },
      sort: [{ fecha_publicacion: 'desc' }],
    });
    expect(Object.fromEntries([...url.searchParams].filter(([k]) => k !== 'query'))).toEqual({
      from: '20240101',
      to: '20261231',
      limit: '2',
      offset: '4',
    });
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({
      id: 'BOE-A-1978-31229',
      title: 'Constitución Española.',
      scope: 'Estatal',
      rank: { code: '1070', name: 'Constitución' },
      department: { code: '1220', name: 'Cortes Generales' },
      dispositionDate: '1978-12-27',
      publicationDate: '1978-12-29',
      repealed: false,
      consolidationStatus: 'Finalizado',
      updatedAt: '2026-11-04T09:17:15Z',
    });
  });

  it('searches without filters and treats an empty answer as no results', async () => {
    const empty = JSON.stringify({ status: { code: '200', text: 'ok' }, data: '' });
    const { boe, calls } = client([['legislacion-consolidada?', { body: empty }]]);
    expect(await boe.searchLegislation()).toEqual([]);
    expect(calls[0]!.url).toBe('https://www.boe.es/datosabiertos/api/legislacion-consolidada?limit=20');
    await boe.searchLegislation({ sort: { field: 'titulo', order: 'asc' }, query: ' ' });
    expect(decodeURIComponent(calls[1]!.url)).toContain('"sort":[{"titulo":"asc"}]');
  });

  it('gets metadata for one norm', async () => {
    const { boe } = client([['/metadatos', { body: fixture('legislacion-metadatos.json') }]]);
    const item = await boe.legislation('BOE-A-1978-31229');
    expect(item.title).toBe('Constitución Española.');
    expect(item.url).toBe('https://www.boe.es/buscar/act.php?id=BOE-A-1978-31229');
    const none = client([['/metadatos', { body: JSON.stringify({ status: { code: '200' }, data: [] }) }]]).boe;
    await expect(none.legislation('BOE-A-1978-1')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('lists the index of a norm', async () => {
    const { boe } = client([['/texto/indice', { body: fixture('legislacion-indice.json') }]]);
    const index = await boe.legislationIndex('BOE-A-1978-31229');
    expect(index.map((b) => b.id)).toEqual(['preambulo', 'tpreliminar', 'a1']);
    expect(index[2]).toMatchObject({ title: 'Artículo 1', updatedAt: '1978-12-29' });
    const weird = client([['/texto/indice', { body: JSON.stringify({ status: { code: '200' }, data: [{}] }) }]]).boe;
    expect(await weird.legislationIndex('BOE-A-1978-31229')).toEqual([]);
  });

  it('reads a block with versions', async () => {
    const { boe, calls } = client([['/texto/bloque/preambulo', { body: fixture('legislacion-bloque.xml') }]]);
    const block = await boe.legislationBlock('BOE-A-1978-31229', 'preambulo');
    expect(calls[0]!.headers.accept).toBe('application/xml');
    expect(block).toMatchObject({ id: 'preambulo', type: 'preambulo' });
    expect(block.versions).toHaveLength(1);
    expect(block.versions[0]).toMatchObject({ inForceFrom: '1978-12-29', publishedOn: '1978-12-29', sourceId: 'BOE-A-1978-31229' });
    expect(block.versions[0]!.paragraphs[2]).toEqual({ style: 'centro_redonda', text: 'PREÁMBULO' });
    await expect(boe.legislationBlock('BOE-A-1978-31229', '../x')).rejects.toBeInstanceOf(ValidationError);
  });

  it('reads the full text and handles XML error envelopes', async () => {
    const { boe } = client([['/texto', { body: fixture('legislacion-bloque.xml') }]]);
    expect(await boe.legislationText('BOE-A-1978-31229')).toHaveLength(1);
    const env = (code: string) => `<response><status><code>${code}</code><text>x</text></status><data/></response>`;
    await expect(client([['/texto', { body: env('404') }]]).boe.legislationText('BOE-A-1978-1')).rejects.toBeInstanceOf(NotFoundError);
    await expect(client([['/texto', { body: env('400') }]]).boe.legislationText('BOE-A-1978-1')).rejects.toBeInstanceOf(ParseError);
    await expect(client([['/texto', { body: env('200') }]]).boe.legislationBlock('BOE-A-1978-1', 'a1')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('uses a custom base URL', async () => {
    const { http, calls } = testHttp([['sumario', { body: fixture('boe-sumario-20241203.json') }]]);
    await new BoeClient({ http, baseUrl: 'https://mirror.test/' }).summary('2024-12-03');
    expect(calls[0]!.url.startsWith('https://mirror.test/datosabiertos')).toBe(true);
  });

  it('builds its own HttpClient from options', () => {
    expect(new BoeClient({ userAgent: 'x/1' }).http.userAgent).toBe('x/1');
  });
});
