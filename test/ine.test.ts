import { describe, expect, it } from 'vitest';
import { IneClient } from '../src/ine.js';
import { HttpError, NotFoundError, ParseError, ValidationError } from '../src/errors.js';
import { fixture, testHttp } from './helpers.js';

const BASE = 'https://servicios.ine.es/wstempus/js/ES';

function client(routes: Parameters<typeof testHttp>[0]) {
  const { http, calls } = testHttp(routes);
  return { ine: new IneClient({ http }), calls };
}

describe('IneClient', () => {
  it('lists and searches operations', async () => {
    const { ine, calls } = client([['/OPERACIONES_DISPONIBLES', { body: fixture('ine-operaciones.json') }]]);
    const ops = await ine.operations();
    expect(ops).toHaveLength(6);
    expect(ops[0]).toMatchObject({ id: 6, ioeCode: '30211', code: 'ICLA', name: 'Índice de Coste Laboral Armonizado' });
    expect(ops[0]!.description).toMatch(/Laspeyres/);
    expect((await ine.searchOperations('indice de coste')).map((o) => o.code)).toContain('ICLA');
    expect(await ine.searchOperations('zzzz-nothing')).toEqual([]);
    expect(calls[0]!.url).toBe(`${BASE}/OPERACIONES_DISPONIBLES`);
    expect(calls[0]!.headers.accept).toBe('application/json');
  });

  it('lists tables and series of an operation', async () => {
    const { ine, calls } = client([
      ['/TABLAS_OPERACION/IPC', { body: fixture('ine-tablas-operacion.json') }],
      ['/SERIES_OPERACION/25', { body: fixture('ine-series-operacion.json') }],
    ]);
    const tables = await ine.tables('IPC');
    expect(tables[0]).toMatchObject({ id: 24077, code: 'NAC', startYear: '1961', periodicityId: 1 });
    const series = await ine.operationSeries(25, 2.9);
    expect(calls[1]!.url).toBe(`${BASE}/SERIES_OPERACION/25?page=2`);
    expect(series[0]).toMatchObject({ id: 53262, code: 'IPC53262', operationId: 25, decimals: 1 });
    await ine.operationSeries(25, -4);
    expect(calls[2]!.url).toContain('page=1');
  });

  it('reads series metadata', async () => {
    const { ine } = client([['/SERIE/IPC251852', { body: fixture('ine-serie.json') }]]);
    expect(await ine.seriesInfo('IPC251852')).toMatchObject({
      id: 251852,
      code: 'IPC251852',
      name: 'Nacional. Índice general. Índice. ',
      operationId: 25,
      decimals: 3,
      unitId: 133,
    });
  });

  it('reads series data with madrid calendar days', async () => {
    const { ine, calls } = client([['/DATOS_SERIE/IPC251852', { body: fixture('ine-datos-serie.json') }]]);
    const s = await ine.series('IPC251852', { last: 3 });
    expect(calls[0]!.url).toBe(`${BASE}/DATOS_SERIE/IPC251852?nult=3`);
    expect(s.code).toBe('IPC251852');
    expect(s.data).toHaveLength(3);
    expect(s.data.map((d) => d.date)).toEqual(['2025-10-01', '2025-11-01', '2025-12-01']);
    expect(s.data[0]).toEqual({ date: '2025-10-01', year: 2025, periodId: 10, value: 119.301, secret: false });
  });

  it('builds date range and combined queries', async () => {
    const { ine, calls } = client([['/DATOS_SERIE/', { body: fixture('ine-datos-serie.json') }]]);
    await ine.series('IPC251852', { from: '2025-01-01', to: new Date(Date.UTC(2025, 11, 31)) });
    await ine.series('IPC251852', { from: '2025-01-01' });
    await ine.series('IPC251852', { to: '2025-12-31' });
    await ine.series('IPC251852');
    expect(calls.map((c) => c.url.split('?')[1])).toEqual(['date=20250101:20251231', 'date=20250101:', 'date=:20251231', undefined]);
    await expect(ine.series('IPC251852', { last: 0 })).rejects.toBeInstanceOf(ValidationError);
  });

  it('reads the data of a table', async () => {
    const { ine, calls } = client([['/DATOS_TABLA/50902', { body: fixture('ine-datos-tabla.json') }]]);
    const rows = await ine.table(50902, { last: 1 });
    expect(calls[0]!.url).toBe(`${BASE}/DATOS_TABLA/50902?nult=1`);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.code).toBe('IPC251852');
  });

  it('handles secret and missing values', async () => {
    const body = JSON.stringify({ COD: 'X1', Nombre: 'n', Data: [{ Fecha: 1759269600000, FK_Periodo: 1, Anyo: 2025, Valor: null, Secreto: true }] });
    const { ine } = client([['/DATOS_SERIE/', { body }]]);
    expect((await ine.series('X1')).data[0]).toMatchObject({ value: null, secret: true });
    const empty = client([['/DATOS_SERIE/', { body: '{}' }]]);
    expect(await empty.ine.series('X1')).toEqual({ code: '', name: '', data: [] });
  });

  it('validates input', async () => {
    const { ine, calls } = client([]);
    await expect(ine.series('a/b')).rejects.toBeInstanceOf(ValidationError);
    await expect(ine.tables('')).rejects.toBeInstanceOf(ValidationError);
    expect(calls).toHaveLength(0);
  });

  it('maps INE error pages to NotFoundError and keeps other errors', async () => {
    const page = { status: 500, body: '<!DOCTYPE html><html><title>500</title></html>' };
    const { http } = testHttp([['/SERIE/', page]], { retries: 0 });
    const ine = new IneClient({ http });
    const err = await ine.seriesInfo('NOPE').catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.message).toContain('INE has no series NOPE.');
    const plain = testHttp([['/SERIE/', { status: 500, body: 'oops' }]], { retries: 0 });
    expect(await new IneClient({ http: plain.http }).seriesInfo('NOPE').catch((e) => e)).toBeInstanceOf(HttpError);
    const missing = client([['/DATOS_TABLA/', { status: 404, body: '' }]]);
    await expect(missing.ine.table(1)).rejects.toThrow('INE has no table 1.');
  });

  it('rejects unexpected payload shapes', async () => {
    const { ine } = client([
      ['/OPERACIONES', { body: '{}' }],
      ['/SERIE/', { body: '[]' }],
      ['/DATOS_SERIE/', { body: '[]' }],
      ['/DATOS_TABLA/', { body: '{}' }],
    ]);
    await expect(ine.operations()).rejects.toBeInstanceOf(ParseError);
    await expect(ine.seriesInfo('A1')).rejects.toBeInstanceOf(ParseError);
    await expect(ine.series('A1')).rejects.toBeInstanceOf(ParseError);
    await expect(ine.table(1)).rejects.toBeInstanceOf(ParseError);
  });

  it('builds its own HttpClient and honours baseUrl', async () => {
    expect(new IneClient({ userAgent: 'z/3' }).http.userAgent).toBe('z/3');
    expect(new IneClient({ baseUrl: 'https://m.test/x/' }).baseUrl).toBe('https://m.test/x');
  });
});
