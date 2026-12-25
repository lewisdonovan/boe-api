import { toCompactDate, toIsoDate, type DateInput } from './dates.js';
import { BoeApiError, HttpError, NotFoundError, ParseError, ValidationError } from './errors.js';
import { HttpClient, type HttpOptions } from './http.js';

export const AEMET_BASE_URL = 'https://opendata.aemet.es/opendata/api';

/** Envelope AEMET returns first: a status and a temporary URL where the real data lives. */
interface AemetEnvelope {
  descripcion?: string;
  estado?: number;
  datos?: string;
  metadatos?: string;
}

export interface AemetOptions extends HttpOptions {
  /** Your free AEMET OpenData API key (https://opendata.aemet.es/centrodedescargas/altaUsuario). */
  apiKey?: string;
  baseUrl?: string;
  http?: HttpClient;
  /** How long AEMET answers stay cached. Default 10 minutes. Forecasts change a few times a day. */
  cacheTtlMs?: number;
}

/** One value inside a forecast period. Spanish field names are kept as AEMET publishes them. */
export interface AemetPeriodValue<T = number | string> {
  value: T;
  periodo?: string;
  descripcion?: string;
  direccion?: string;
  velocidad?: number;
}

export interface AemetForecastDay {
  /** ISO timestamp of the forecast day, e.g. `2024-12-03T00:00:00`. */
  fecha: string;
  probPrecipitacion?: AemetPeriodValue<number>[];
  estadoCielo?: AemetPeriodValue<string>[];
  viento?: AemetPeriodValue[];
  temperatura?: { maxima?: number; minima?: number; dato?: Array<{ value: number; hora: number }> };
  sensTermica?: { maxima?: number; minima?: number };
  humedadRelativa?: { maxima?: number; minima?: number };
  uvMax?: number;
  [key: string]: unknown;
}

export interface AemetMunicipalityForecast {
  /** When AEMET produced the forecast (ISO). */
  elaborado: string;
  /** Municipality name. */
  nombre: string;
  provincia: string;
  origen?: { productor?: string; web?: string; copyright?: string; notaLegal?: string };
  prediccion: { dia: AemetForecastDay[] };
  [key: string]: unknown;
}

export interface AemetObservation {
  /** Station identifier (indicativo), e.g. `3195` for Madrid-Retiro. */
  idema: string;
  /** Station name. */
  ubi?: string;
  /** Observation time (ISO, UTC). */
  fint: string;
  /** Temperature, °C. */
  ta?: number;
  /** Precipitation, mm. */
  prec?: number;
  /** Relative humidity, %. */
  hr?: number;
  /** Mean wind speed, m/s. */
  vv?: number;
  /** Pressure, hPa. */
  pres?: number;
  [key: string]: unknown;
}

export interface AemetDailyClimate {
  fecha: string;
  indicativo: string;
  nombre: string;
  provincia?: string;
  /** Mean temperature, °C. AEMET sends decimals as strings with a comma. */
  tmed?: string;
  tmin?: string;
  tmax?: string;
  prec?: string;
  [key: string]: unknown;
}

export interface AemetStation {
  indicativo: string;
  nombre: string;
  provincia: string;
  latitud?: string;
  longitud?: string;
  altitud?: string;
  [key: string]: unknown;
}

export interface AemetMunicipality {
  /** Municipality id as used by the forecast endpoints, e.g. `id28079`. */
  id: string;
  nombre: string;
  latitud_dec?: string;
  longitud_dec?: string;
  [key: string]: unknown;
}

/** Convert AEMET's decimal strings (`"12,3"`) to numbers. Returns `undefined` for empty or non-numeric values. */
export function aemetNumber(value: string | number | undefined): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

/** Client for AEMET OpenData (Spain's meteorological agency). Needs a free, user-supplied API key. */
export class AemetClient {
  readonly http: HttpClient;
  readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly ttl: number;

  constructor(options: AemetOptions = {}) {
    this.http = options.http ?? new HttpClient(options);
    this.baseUrl = (options.baseUrl ?? AEMET_BASE_URL).replace(/\/+$/, '');
    this.apiKey = options.apiKey?.trim() || undefined;
    this.ttl = options.cacheTtlMs ?? 10 * 60_000;
  }

  /** Daily forecast (7 days) for a municipality. Pass the 5-digit INE code, with or without the `id` prefix. */
  async forecastDaily(municipality: string): Promise<AemetMunicipalityForecast> {
    const data = await this.call<AemetMunicipalityForecast[]>(`/prediccion/especifica/municipio/diaria/${municipalityCode(municipality)}`);
    return first(data, `forecast for municipality ${municipality}`);
  }

  /** Hourly forecast (48 hours) for a municipality. */
  async forecastHourly(municipality: string): Promise<AemetMunicipalityForecast> {
    const data = await this.call<AemetMunicipalityForecast[]>(`/prediccion/especifica/municipio/horaria/${municipalityCode(municipality)}`);
    return first(data, `hourly forecast for municipality ${municipality}`);
  }

  /** Observations of the last 24 hours at a station (`idema`, e.g. `3195`). */
  async observations(station: string): Promise<AemetObservation[]> {
    return this.call<AemetObservation[]>(`/observacion/convencional/datos/estacion/${stationCode(station)}`);
  }

  /** Daily climatological values at a station for a date range (max. 6 months per AEMET). */
  async dailyClimate(station: string, from: DateInput, to: DateInput): Promise<AemetDailyClimate[]> {
    const a = toIsoDate(toCompactDate(from));
    const b = toIsoDate(toCompactDate(to));
    return this.call<AemetDailyClimate[]>(
      `/valores/climatologicos/diarios/datos/fechaini/${a}T00:00:00UTC/fechafin/${b}T23:59:59UTC/estacion/${stationCode(station)}`,
    );
  }

  /** Every climatological station. A large list that rarely changes: cached for 24 hours. */
  async stations(): Promise<AemetStation[]> {
    return this.call<AemetStation[]>('/valores/climatologicos/inventarioestaciones/todasestaciones', 24 * 3_600_000);
  }

  /** Every municipality with its forecast id. A large list that rarely changes: cached for 24 hours. */
  async municipalities(): Promise<AemetMunicipality[]> {
    return this.call<AemetMunicipality[]>('/maestro/municipios', 24 * 3_600_000);
  }

  /** Find stations whose name or province contains `text` (accent- and case-insensitive). */
  async searchStations(text: string): Promise<AemetStation[]> {
    const needle = fold(text);
    return (await this.stations()).filter((s) => fold(`${s.nombre} ${s.provincia}`).includes(needle));
  }

  /** Find municipalities whose name contains `text` (accent- and case-insensitive). */
  async searchMunicipalities(text: string): Promise<AemetMunicipality[]> {
    const needle = fold(text);
    return (await this.municipalities()).filter((m) => fold(m.nombre).includes(needle));
  }

  /** Two-step AEMET call: ask for a temporary URL, then download the data from it. */
  private async call<T>(path: string, ttlMs = this.ttl): Promise<T> {
    if (!this.apiKey) {
      throw new ValidationError('An AEMET API key is required. Get a free one at https://opendata.aemet.es/centrodedescargas/altaUsuario.');
    }
    const apiKey = this.apiKey;
    const url = `${this.baseUrl}${path}`;
    const body = await this.http.remember(`aemet:${url}`, ttlMs, async () => {
      let envelope: AemetEnvelope;
      try {
        envelope = await this.http.getJson<AemetEnvelope>(url, { headers: { api_key: apiKey }, cacheTtlMs: 0 });
      } catch (error) {
        throw translate(error, url);
      }
      if (envelope.estado !== undefined && envelope.estado !== 200) throw fromEnvelope(envelope, url);
      if (!envelope.datos) throw new ParseError(`AEMET answered without a data URL (${url})`);
      try {
        return await this.http.getText(envelope.datos, { headers: { accept: 'application/json' }, cacheTtlMs: 0 });
      } catch (error) {
        throw translate(error, envelope.datos);
      }
    });
    try {
      return JSON.parse(body) as T;
    } catch (cause) {
      throw new ParseError(`AEMET returned invalid JSON for ${url}`, { cause });
    }
  }
}

function municipalityCode(input: string): string {
  const code = input.trim().replace(/^id/i, '');
  if (!/^\d{5}$/.test(code)) throw new ValidationError(`Invalid municipality code "${input}". Use the 5-digit INE code, e.g. 28079 for Madrid.`);
  return code;
}

function stationCode(input: string): string {
  const code = input.trim();
  if (!/^[A-Za-z0-9]{3,8}$/.test(code)) throw new ValidationError(`Invalid station code "${input}". Use the AEMET indicativo, e.g. 3195.`);
  return code;
}

function first<T>(list: T[] | undefined, what: string): T {
  const item = Array.isArray(list) ? list[0] : undefined;
  if (!item) throw new NotFoundError(`AEMET has no ${what}.`);
  return item;
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function fromEnvelope(envelope: AemetEnvelope, url: string): BoeApiError {
  const message = envelope.descripcion ?? 'unknown error';
  if (envelope.estado === 404) return new NotFoundError(`AEMET: ${message}`, url);
  if (envelope.estado === 401) return new ValidationError(`AEMET rejected the API key: ${message}`);
  return new HttpError(envelope.estado ?? 0, url, message);
}

/** AEMET also answers errors with HTTP statuses and a JSON body; keep its message. */
function translate(error: unknown, url: string): unknown {
  if (error instanceof HttpError) {
    try {
      const envelope = JSON.parse(error.body) as AemetEnvelope;
      if (typeof envelope.estado === 'number') return fromEnvelope(envelope, url);
    } catch {
      // not JSON: keep the HttpError
    }
    if (error.status === 401 || error.status === 403) return new ValidationError('AEMET rejected the API key.');
  }
  return error;
}
