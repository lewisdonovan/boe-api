import { describe, expect, it } from 'vitest';
import { AemetClient, aemetNumber } from '../src/aemet.js';
import { HttpError, NotFoundError, ParseError, ValidationError } from '../src/errors.js';
import { fixture, testHttp } from './helpers.js';

const KEY = 'fake-test-key';
const API = 'https://opendata.aemet.es/opendata/api';
const DATA = 'https://opendata.aemet.es/opendata/sh/0123456789abcdef';

function client(dataFixture: string, extra: Parameters<typeof testHttp>[0] = []) {
  const { http, calls } = testHttp([
    ...extra,
    [API, { body: fixture('aemet-envelope.json') }],
    [DATA, { body: fixture(dataFixture) }],
  ]);
  return { aemet: new AemetClient({ http, apiKey: KEY }), calls };
}

describe('AemetClient', () => {
  it('requires an API key', async () => {
    const aemet = new AemetClient({ http: testHttp([]).http });
    await expect(aemet.forecastDaily('28079')).rejects.toBeInstanceOf(ValidationError);
    expect(new AemetClient({ apiKey: '  ' })).toBeTruthy();
  });

  it('follows the two-step protocol and sends the key as a header only', async () => {
    const { aemet, calls } = client('aemet-forecast-daily.json');
    const f = await aemet.forecastDaily('id28079');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`${API}/prediccion/especifica/municipio/diaria/28079`);
    expect(calls[0]!.headers.api_key).toBe(KEY);
    expect(calls[0]!.url).not.toContain(KEY);
    expect(calls[1]!.url).toBe(DATA);
    expect(calls[1]!.headers.api_key).toBeUndefined();
    expect(calls[0]!.headers['user-agent']).toMatch(/^boe-api\//);
    expect(f.nombre).toBe('Madrid');
    expect(f.prediccion.dia).toHaveLength(2);
    expect(f.prediccion.dia[0]!.temperatura).toMatchObject({ maxima: 11, minima: 1 });
  });

  it('caches the final data, not the temporary URL', async () => {
    const { aemet, calls } = client('aemet-forecast-daily.json');
    await aemet.forecastDaily('28079');
    await aemet.forecastDaily('28079');
    expect(calls).toHaveLength(2);
  });

  it('reads hourly forecasts and observations', async () => {
    const hourly = client('aemet-forecast-daily.json');
    await hourly.aemet.forecastHourly('28079');
    expect(hourly.calls[0]!.url).toContain('/municipio/horaria/28079');
    const obs = client('aemet-observations.json');
    const rows = await obs.aemet.observations('3195');
    expect(obs.calls[0]!.url).toBe(`${API}/observacion/convencional/datos/estacion/3195`);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ idema: '3195', ta: 1.9, hr: 88 });
  });

  it('reads daily climate for a date range', async () => {
    const { aemet, calls } = client('aemet-climate-daily.json');
    const rows = await aemet.dailyClimate('3195', '2026-12-01', new Date(Date.UTC(2026, 11, 2)));
    expect(calls[0]!.url).toBe(
      `${API}/valores/climatologicos/diarios/datos/fechaini/2026-12-01T00:00:00UTC/fechafin/2026-12-02T23:59:59UTC/estacion/3195`,
    );
    expect(aemetNumber(rows[0]!.tmed)).toBe(7.5);
    expect(aemetNumber(rows[1]!.prec)).toBeUndefined();
  });

  it('lists and searches stations and municipalities, ignoring accents and case', async () => {
    const st = client('aemet-stations.json');
    expect(await st.aemet.stations()).toHaveLength(3);
    expect((await st.aemet.searchStations('aeropuerto')).map((s) => s.indicativo)).toEqual(['0076', '5783']);
    expect(st.calls).toHaveLength(2);
    const mu = client('aemet-municipalities.json');
    expect((await mu.aemet.searchMunicipalities('VALENCIA')).map((m) => m.id)).toEqual(['id46250']);
    expect(await mu.aemet.municipalities()).toHaveLength(4);
  });

  it('validates codes before calling', async () => {
    const { aemet, calls } = client('aemet-forecast-daily.json');
    await expect(aemet.forecastDaily('Madrid')).rejects.toBeInstanceOf(ValidationError);
    await expect(aemet.observations('../x')).rejects.toBeInstanceOf(ValidationError);
    expect(calls).toHaveLength(0);
  });

  it('raises NotFoundError for an empty forecast list', async () => {
    const { http } = testHttp([
      [API, { body: fixture('aemet-envelope.json') }],
      [DATA, { body: '[]' }],
    ]);
    await expect(new AemetClient({ http, apiKey: KEY }).forecastDaily('28079')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('maps AEMET error envelopes', async () => {
    const run = async (status: number, body: object) => {
      const { http } = testHttp([[API, { status, body: JSON.stringify(body) }]]);
      return new AemetClient({ http, apiKey: KEY, baseUrl: API }).observations('3195').catch((e) => e);
    };
    expect(await run(401, { descripcion: 'API key invalido', estado: 401 })).toBeInstanceOf(ValidationError);
    expect(await run(200, { descripcion: 'API key invalido', estado: 401 })).toBeInstanceOf(ValidationError);
    expect(await run(200, { descripcion: 'No hay datos', estado: 404 })).toBeInstanceOf(NotFoundError);
    expect(await run(200, { descripcion: 'Too many requests', estado: 429 })).toBeInstanceOf(HttpError);
    expect(await run(403, { descripcion: 'Forbidden', estado: 403 })).toBeInstanceOf(HttpError);
    expect(await run(403, { descripcion: 'x' })).toBeInstanceOf(ValidationError);
    expect(await run(400, {})).toBeInstanceOf(HttpError);
    expect(await run(200, { descripcion: 'exito', estado: 200 })).toBeInstanceOf(ParseError);
  });

  it('keeps non-JSON HTTP errors and wraps bad data JSON', async () => {
    const { http } = testHttp([[API, { status: 400, body: '<html>' }]]);
    expect(await new AemetClient({ http, apiKey: KEY }).observations('3195').catch((e) => e)).toBeInstanceOf(HttpError);
    const bad = testHttp([
      [API, { body: fixture('aemet-envelope.json') }],
      [DATA, { body: 'not json' }],
    ]);
    expect(await new AemetClient({ http: bad.http, apiKey: KEY }).observations('3195').catch((e) => e)).toBeInstanceOf(ParseError);
    const dataDown = testHttp([
      [API, { body: fixture('aemet-envelope.json') }],
      [DATA, { status: 410, body: JSON.stringify({ descripcion: 'gone', estado: 404 }) }],
    ]);
    expect(await new AemetClient({ http: dataDown.http, apiKey: KEY }).observations('3195').catch((e) => e)).toBeInstanceOf(NotFoundError);
  });

  it('decodes ISO-8859-15 data URLs', async () => {
    const latin1 = new Uint8Array([0x5b, 0x7b, 0x22, 0x6e, 0x6f, 0x6d, 0x62, 0x72, 0x65, 0x22, 0x3a, 0x22, 0x4c, 0x65, 0xf3, 0x6e, 0x22, 0x7d, 0x5d]);
    const f = (async (input: string | URL | Request) =>
      String(input).includes('/sh/')
        ? new Response(latin1, { headers: { 'content-type': 'application/json;charset=ISO-8859-15' } })
        : new Response(fixture('aemet-envelope.json'))) as typeof fetch;
    const { HttpClient } = await import('../src/http.js');
    const aemet = new AemetClient({ http: new HttpClient({ fetch: f, minIntervalMs: 0, sleep: async () => {} }), apiKey: KEY });
    expect(await aemet.observations('3195')).toEqual([{ nombre: 'León' }]);
  });
});

describe('aemetNumber', () => {
  it('parses comma decimals', () => {
    expect(aemetNumber('12,5')).toBe(12.5);
    expect(aemetNumber(3)).toBe(3);
    expect(aemetNumber('')).toBeUndefined();
    expect(aemetNumber(undefined)).toBeUndefined();
    expect(aemetNumber('Ip')).toBeUndefined();
  });
});
