export { VERSION } from './version.js';
export { BoeClient, BOE_BASE_URL } from './boe.js';
export type {
  BoeDocument,
  CodedName,
  LegislationBlock,
  LegislationBlockVersion,
  LegislationIndexEntry,
  LegislationItem,
  LegislationSearchOptions,
} from './boe.js';
export { BormeClient } from './borme.js';
export type { BormeAct, BormeDocument } from './borme.js';
export type { DailySummary, SummaryItem } from './sumario.js';
export type { Paragraph } from './xml.js';
export { HttpClient, DEFAULT_USER_AGENT } from './http.js';
export type { HttpOptions, RequestOptions } from './http.js';
export { MemoryCache, FileCache } from './cache.js';
export type { CacheStore } from './cache.js';
export { BoeApiError, HttpError, NotFoundError, ParseError, ValidationError } from './errors.js';
export type { DateInput } from './dates.js';
export { AemetClient, AEMET_BASE_URL, aemetNumber } from './aemet.js';
export type {
  AemetDailyClimate,
  AemetForecastDay,
  AemetMunicipalityForecast,
  AemetMunicipality,
  AemetObservation,
  AemetOptions,
  AemetPeriodValue,
  AemetStation,
} from './aemet.js';
export { IneClient, INE_BASE_URL } from './ine.js';
export type { IneDataOptions, IneDataPoint, IneOperation, IneSeries, IneSeriesInfo, IneTable } from './ine.js';
export { createBoeApi } from './clients.js';
export type { BoeApi, BoeApiOptions } from './clients.js';
export { TOOLS } from './tools.js';
export type { ToolDef, Source } from './tools.js';
