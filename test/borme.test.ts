import { describe, expect, it } from 'vitest';
import { BormeClient } from '../src/borme.js';
import { NotFoundError, ValidationError } from '../src/errors.js';
import { fixture, testHttp } from './helpers.js';

function client(routes: Parameters<typeof testHttp>[0]) {
  const { http, calls } = testHttp(routes);
  return { borme: new BormeClient({ http }), calls };
}

describe('BormeClient.summary', () => {
  it('parses sections A, B and C', async () => {
    const { borme, calls } = client([['/borme/sumario/20241203', { body: fixture('borme-sumario-20241203.json') }]]);
    const s = await borme.summary('2024-12-03');
    expect(calls).toHaveLength(1);
    expect(s).toMatchObject({ publication: 'BORME', date: '2024-12-03', number: '233', id: 'BORME-S-2024-233' });
    expect([...new Set(s.items.map((i) => i.section))]).toEqual(['A', 'B', 'C']);
    expect(s.items[0]).toMatchObject({ id: 'BORME-A-2024-233-01', title: 'ARABA/ÁLAVA', sectionName: 'SECCIÓN PRIMERA. Empresarios. Actos inscritos' });
    const c = s.items.find((i) => i.section === 'C')!;
    expect(c.heading).toBe('CONVOCATORIAS DE JUNTAS');
    expect(c.id).toBe('BORME-C-2024-6573');
  });

  it('explains days without an issue', async () => {
    const { borme } = client([['/sumario/', { status: 404, body: '' }]]);
    await expect(borme.summary('2024-12-01')).rejects.toThrow('No BORME issue was published on 2024-12-01.');
  });
});

describe('BormeClient.document', () => {
  it('splits acts by company', async () => {
    const { borme, calls } = client([['xml.php?id=BORME-A-2024-231-28', { body: fixture('borme-doc.xml') }]]);
    const doc = await borme.document('BORME-A-2024-231-28');
    expect(calls[0]!.url).toBe('https://www.boe.es/diario_borme/xml.php?id=BORME-A-2024-231-28');
    expect(doc).toMatchObject({
      id: 'BORME-A-2024-231-28',
      title: 'MADRID',
      section: 'A',
      publicationDate: '2024-11-29',
      journalNumber: '231',
      pageStart: 54456,
      pageEnd: 54518,
    });
    expect(doc.pdfUrl).toContain('BORME-A-2024-231-28.pdf');
    expect(doc.acts).toHaveLength(5);
    expect(doc.acts[0]).toMatchObject({ number: '516515', company: 'INOP VISION SLP.' });
    expect(doc.acts[0]!.text).toContain('Fe de erratas');
    expect(doc.acts[4]!.company).toBe('UPPER EAT SL.');
    expect(doc.text).toContain('516519 - UPPER EAT SL.');
  });

  it('keeps announcements as plain text', async () => {
    const xml = `<documento><metadatos><identificador>BORME-C-2024-6573</identificador><titulo>AMPER</titulo></metadatos><texto><p class="parrafo">Se convoca junta.</p></texto></documento>`;
    const { borme } = client([['xml.php', { body: xml }]]);
    const doc = await borme.document('BORME-C-2024-6573');
    expect(doc.acts).toEqual([]);
    expect(doc.text).toBe('Se convoca junta.');
  });

  it('validates ids and missing documents', async () => {
    const { borme } = client([['xml.php', { body: '<documento/>' }]]);
    await expect(borme.document('BOE-A-2024-1')).rejects.toBeInstanceOf(ValidationError);
    await expect(borme.document('BORME-A-2024-231-28')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('builds its own HttpClient and honours baseUrl', async () => {
    const { http, calls } = testHttp([['sumario', { body: fixture('borme-sumario-20241203.json') }]]);
    await new BormeClient({ http, baseUrl: 'https://mirror.test' }).summary('2024-12-03');
    expect(calls[0]!.url.startsWith('https://mirror.test/')).toBe(true);
    expect(new BormeClient({ userAgent: 'y/2' }).http.userAgent).toBe('y/2');
  });
});
