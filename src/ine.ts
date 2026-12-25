import { toCompactDate, type DateInput } from './dates.js';
import { HttpError, NotFoundError, ParseError, ValidationError } from './errors.js';
import { HttpClient, type HttpOptions } from './http.js';

export const INE_BASE_URL = 'https://servicios.ine.es/wstempus/js/ES';

export interface IneOperation {
  id: number;
  /** IOE code, e.g. `30211`. */
  ioeCode?: string;
  /** Short code usable in URLs, e.g. `IPC`. */
  code?: string;
  name: string;
  description?: string;
  url?: string;
}

export interface IneTable {
  id: number;
  name: string;
  code?: string;
  periodicityId?: number;
  /** First period of the table, e.g. `1961`. */
  startYear?: string;
  lastModified?: string;
}

export interface IneSeriesInfo {
  id: number;
  /** Series code, e.g. `IPC251852`. */
  code: string;
  name: string;
  operationId?: number;
  decimals?: number;
  periodicityId?: number;
  unitId?: number;
  scaleId?: number;
}

export interface IneDataPoint {
  /** Reference date of the period (ISO, `YYYY-MM-DD`, Madrid calendar day). */
  date: string;
  year: number;
  /** INE period id inside the year (month 1-12 for monthly series, quarter for quarterly, ...). */
  periodId: number;
  /** `null` when the value is secret or not available. */
  value: number | null;
  secret: boolean;
}

export interface IneSeries {
  code: string;
  name: string;
  unitId?: number;
  scaleId?: number;
  data: IneDataPoint[];
}

export interface IneDataOptions {
  /** Only the last N data points. */
  last?: number;
  /** Only data between two days (inclusive). */
  from?: DateInput;
  to?: DateInput;
}

const CODE = /^[A-Za-z0-9_.-]{1,30}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined);
const nm = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const put = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });

/** Client for the INE (Instituto Nacional de Estadística) "Tempus" JSON API: operations, tables and time series. */
export class IneClient {
  readonly http: HttpClient;
  readonly baseUrl: string;

  constructor(options: HttpOptions & { baseUrl?: string; http?: HttpClient } = {}) {
    // INE data changes at most daily: cache for one hour by default.
    this.http = options.http ?? new HttpClient({ cacheTtlMs: 3_600_000, ...options });
    this.baseUrl = (options.baseUrl ?? INE_BASE_URL).replace(/\/+$/, '');
  }

  /** All statistical operations (IPC, EPA, ...). */
  async operations(): Promise<IneOperation[]> {
    const rows = await this.list('/OPERACIONES_DISPONIBLES');
    return rows.map((r) => ({
      id: nm(r.Id) ?? 0,
      name: str(r.Nombre) ?? '',
      ...put('ioeCode', str(r.Cod_IOE)),
      ...put('code', str(r.Codigo)),
      ...put('description', str(r.Descripcion)),
      ...put('url', str(r.Url)),
    }));
  }

  /** Find operations whose name or code contains `text` (accent- and case-insensitive). */
  async searchOperations(text: string): Promise<IneOperation[]> {
    const needle = fold(text);
    return (await this.operations()).filter((o) => fold(`${o.name} ${o.code ?? ''} ${o.ioeCode ?? ''}`).includes(needle));
  }

  /** Tables of an operation. Pass the operation id (`25`) or its code (`IPC`). */
  async tables(operation: string | number): Promise<IneTable[]> {
    const rows = await this.list(`/TABLAS_OPERACION/${code(operation, 'operation')}`);
    return rows.map((r) => ({
      id: nm(r.Id) ?? 0,
      name: str(r.Nombre) ?? '',
      ...put('code', str(r.Codigo)),
      ...put('periodicityId', nm(r.FK_Periodicidad)),
      ...put('startYear', str(r.Anyo_Periodo_ini)),
      ...put('lastModified', str(r.Ultima_Modificacion)),
    }));
  }

  /** One page of the series of an operation (INE pages 500 at a time). */
  async operationSeries(operation: string | number, page = 1): Promise<IneSeriesInfo[]> {
    const rows = await this.list(`/SERIES_OPERACION/${code(operation, 'operation')}?page=${Math.max(1, Math.floor(page))}`);
    return rows.map(toSeriesInfo);
  }

  /** Metadata of one series, e.g. `IPC251852` (CPI, national, general index). */
  async seriesInfo(seriesCode: string): Promise<IneSeriesInfo> {
    const url = `${this.baseUrl}/SERIE/${code(seriesCode, 'series')}`;
    const json = await this.fetch(url, `INE has no series ${seriesCode}.`);
    if (!isObj(json)) throw new ParseError(`Unexpected INE payload (${url})`);
    return toSeriesInfo(json);
  }

  /** Data points of one series. By default INE returns the whole history: pass `last` or a date range for less. */
  async series(seriesCode: string, options: IneDataOptions = {}): Promise<IneSeries> {
    const clean = code(seriesCode, 'series');
    const url = `${this.baseUrl}/DATOS_SERIE/${clean}${query(options)}`;
    const json = await this.fetch(url, `INE has no series ${seriesCode}.`);
    if (!isObj(json)) throw new ParseError(`Unexpected INE payload (${url})`);
    return toSeries(json);
  }

  /** Data of every series of a table. Pass `last` to keep the answer small. */
  async table(tableId: string | number, options: IneDataOptions = {}): Promise<IneSeries[]> {
    const url = `${this.baseUrl}/DATOS_TABLA/${code(tableId, 'table')}${query(options)}`;
    const json = await this.fetch(url, `INE has no table ${tableId}.`);
    if (!Array.isArray(json)) throw new ParseError(`Unexpected INE payload (${url})`);
    return json.filter(isObj).map(toSeries);
  }

  private async list(path: string): Promise<Obj[]> {
    const url = `${this.baseUrl}${path}`;
    const json = await this.fetch(url, `INE has nothing at ${path}.`);
    if (!Array.isArray(json)) throw new ParseError(`Unexpected INE payload (${url})`);
    return json.filter(isObj);
  }

  /** INE answers an unknown code with an HTML HTTP 500 page: report that as "not found". */
  private async fetch(url: string, notFound: string): Promise<unknown> {
    try {
      return await this.http.getJson(url, { notFound });
    } catch (error) {
      if (error instanceof HttpError && error.status === 500 && /<html/i.test(error.body)) {
        throw new NotFoundError(`${notFound} (INE answered with an error page; check the code.)`, url);
      }
      throw error;
    }
  }
}

function code(value: string | number, what: string): string {
  const clean = String(value).trim();
  if (!CODE.test(clean)) throw new ValidationError(`Invalid ${what} "${value}".`);
  return clean;
}

function query(options: IneDataOptions): string {
  const params = new URLSearchParams();
  if (options.last !== undefined) {
    if (!Number.isInteger(options.last) || options.last < 1) throw new ValidationError('`last` must be a positive integer.');
    params.set('nult', String(options.last));
  }
  if (options.from || options.to) {
    const from = options.from ? toCompactDate(options.from) : '';
    const to = options.to ? toCompactDate(options.to) : '';
    params.set('date', `${from}:${to}`);
  }
  const text = params.toString().replace('%3A', ':');
  return text ? `?${text}` : '';
}

function toSeriesInfo(r: Obj): IneSeriesInfo {
  return {
    id: nm(r.Id) ?? 0,
    code: str(r.COD) ?? '',
    name: str(r.Nombre) ?? '',
    ...put('operationId', nm(r.FK_Operacion)),
    ...put('decimals', nm(r.Decimales)),
    ...put('periodicityId', nm(r.FK_Periodicidad)),
    ...put('unitId', nm(r.FK_Unidad)),
    ...put('scaleId', nm(r.FK_Escala)),
  };
}

function toSeries(r: Obj): IneSeries {
  const data = Array.isArray(r.Data) ? r.Data.filter(isObj) : [];
  return {
    code: str(r.COD) ?? '',
    name: str(r.Nombre) ?? '',
    ...put('unitId', nm(r.FK_Unidad)),
    ...put('scaleId', nm(r.FK_Escala)),
    data: data.map((d) => ({
      date: madridDay(nm(d.Fecha) ?? 0),
      year: nm(d.Anyo) ?? 0,
      periodId: nm(d.FK_Periodo) ?? 0,
      value: typeof d.Valor === 'number' ? d.Valor : null,
      secret: d.Secreto === true,
    })),
  };
}

const madridFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' });

/** INE timestamps are midnight in Madrid expressed as epoch ms; read them back as a Madrid calendar day. */
function madridDay(epochMs: number): string {
  return madridFormat.format(new Date(epochMs));
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
