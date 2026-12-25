import { z } from 'zod';
import type { BoeApi } from './clients.js';

export type Source = 'boe' | 'borme' | 'aemet' | 'ine';

export interface ToolDef {
  /** MCP tool name, e.g. `boe_summary`. */
  name: string;
  source: Source;
  /** CLI sub-command under the source, e.g. `summary` → `boe-api boe summary`. */
  command: string;
  description: string;
  input: z.ZodRawShape;
  /** Input names filled from positional CLI arguments, in order. */
  positional: string[];
  /** Input names that are boolean flags on the CLI. */
  booleans?: string[];
  run(api: BoeApi, args: Record<string, unknown>): Promise<unknown>;
  /** Plain-text rendering for `--text`, if the result has a natural one. */
  text?(result: unknown): string;
}

const date = z.string().describe('Date as YYYY-MM-DD');
const limit = (max: number, fallback: number) => z.coerce.number().int().min(1).max(max).default(fallback);

function defineTool<S extends z.ZodRawShape>(
  def: Omit<ToolDef, 'input' | 'run'> & {
    input: S;
    run(api: BoeApi, args: z.infer<z.ZodObject<S>>): Promise<unknown>;
  },
): ToolDef {
  return def as unknown as ToolDef;
}

interface SummaryLike {
  items: Array<{ section: string }>;
}

/** Limit and filter a daily summary so an agent does not receive thousands of items. */
function trimSummary<T extends SummaryLike>(summary: T, section?: string, max?: number): T & { totalItems: number; truncated: boolean } {
  const all = section ? summary.items.filter((i) => i.section.toLowerCase() === section.toLowerCase()) : summary.items;
  const items = max ? all.slice(0, max) : all;
  return { ...summary, items, totalItems: all.length, truncated: items.length < all.length };
}

const textOfDocument = (r: unknown) => (r as { text?: string }).text ?? '';

export const TOOLS: ToolDef[] = [
  defineTool({
    name: 'boe_summary',
    source: 'boe',
    command: 'summary',
    description:
      'List what the Spanish official gazette (BOE) published on a day: laws, decrees, appointments, announcements. Returns ids you can pass to boe_document. No issue on Sundays.',
    input: {
      date,
      section: z.string().optional().describe('Only this section code: 1, 2A, 2B, 3, 4 or 5'),
      limit: limit(1000, 100).describe('Maximum items to return'),
    },
    positional: ['date'],
    run: async (api, a) => trimSummary(await api.boe.summary(a.date), a.section, a.limit),
  }),
  defineTool({
    name: 'boe_document',
    source: 'boe',
    command: 'doc',
    description: 'Get one BOE disposition by id (e.g. BOE-A-2024-24843): metadata and full text.',
    input: { id: z.string().describe('BOE identifier, e.g. BOE-A-2024-24843') },
    positional: ['id'],
    run: (api, a) => api.boe.document(a.id),
    text: textOfDocument,
  }),
  defineTool({
    name: 'boe_legislation_search',
    source: 'boe',
    command: 'search',
    description:
      'Search consolidated Spanish legislation (laws and decrees as currently in force). Use `title` for a phrase in the title, or `query` for the official field syntax, e.g. vigencia_agotada:N AND rango:Ley.',
    input: {
      title: z.string().optional().describe('Phrase that must appear in the title'),
      query: z.string().optional().describe('Official search syntax (Lucene-like), combined with title using AND'),
      limit: limit(100, 20).describe('Maximum results'),
      offset: z.coerce.number().int().min(0).optional().describe('Skip this many results'),
    },
    positional: ['title'],
    run: (api, a) => api.boe.searchLegislation({ ...(a.title ? { title: a.title } : {}), ...(a.query ? { query: a.query } : {}), limit: a.limit, ...(a.offset ? { offset: a.offset } : {}) }),
  }),
  defineTool({
    name: 'boe_legislation_get',
    source: 'boe',
    command: 'law',
    description: 'Get metadata and the table of contents (block ids) of one consolidated norm, e.g. BOE-A-1978-31229 (Constitution).',
    input: { id: z.string().describe('BOE identifier of the norm') },
    positional: ['id'],
    run: async (api, a) => ({ ...(await api.boe.legislation(a.id)), blocks: await api.boe.legislationIndex(a.id) }),
  }),
  defineTool({
    name: 'boe_legislation_block',
    source: 'boe',
    command: 'block',
    description: 'Read one block (article, title, preamble) of a consolidated norm, with its version history. Block ids come from boe_legislation_get.',
    input: { id: z.string().describe('BOE identifier of the norm'), block: z.string().describe('Block id, e.g. a1 or preambulo') },
    positional: ['id', 'block'],
    run: (api, a) => api.boe.legislationBlock(a.id, a.block),
    text: (r) => {
      const versions = (r as { versions: Array<{ paragraphs: Array<{ text: string }> }> }).versions;
      return (versions[versions.length - 1]?.paragraphs ?? []).map((p) => p.text).join('\n\n');
    },
  }),
  defineTool({
    name: 'borme_summary',
    source: 'borme',
    command: 'summary',
    description:
      'List what the BORME (Spanish commercial registry gazette) published on a day: registrations by province (section A), other acts (B) and legal announcements (C). Weekdays only.',
    input: {
      date,
      section: z.string().optional().describe('Only this section: A, B or C'),
      limit: limit(1000, 100).describe('Maximum items to return'),
    },
    positional: ['date'],
    run: async (api, a) => trimSummary(await api.borme.summary(a.date), a.section, a.limit),
  }),
  defineTool({
    name: 'borme_document',
    source: 'borme',
    command: 'doc',
    description: 'Get one BORME document by id (e.g. BORME-A-2024-231-28): company acts such as appointments, capital changes and dissolutions.',
    input: { id: z.string().describe('BORME identifier, e.g. BORME-A-2024-231-28'), company: z.string().optional().describe('Only acts whose company name contains this text') },
    positional: ['id'],
    run: async (api, a) => {
      const doc = await api.borme.document(a.id);
      if (!a.company) return doc;
      const needle = a.company.toLowerCase();
      const acts = doc.acts.filter((act) => act.company.toLowerCase().includes(needle));
      return { ...doc, acts, text: acts.map((x) => `${x.number} - ${x.company}\n${x.text}`).join('\n\n') };
    },
    text: textOfDocument,
  }),
  defineTool({
    name: 'aemet_forecast',
    source: 'aemet',
    command: 'forecast',
    description: 'Weather forecast for a Spanish municipality from AEMET: 7 days, or 48 hours with hourly=true. Needs the 5-digit INE municipality code (use aemet_find_municipality).',
    input: {
      municipality: z.string().describe('5-digit INE code, e.g. 28079 for Madrid'),
      hourly: z.boolean().optional().describe('Hourly forecast instead of daily'),
    },
    positional: ['municipality'],
    booleans: ['hourly'],
    run: (api, a) => (a.hourly ? api.aemet.forecastHourly(a.municipality) : api.aemet.forecastDaily(a.municipality)),
  }),
  defineTool({
    name: 'aemet_observations',
    source: 'aemet',
    command: 'observations',
    description: 'Latest hourly observations (last 24 h) at an AEMET weather station: temperature, rain, wind, humidity, pressure.',
    input: { station: z.string().describe('Station indicativo (idema), e.g. 3195 for Madrid Retiro') },
    positional: ['station'],
    run: (api, a) => api.aemet.observations(a.station),
  }),
  defineTool({
    name: 'aemet_climate',
    source: 'aemet',
    command: 'climate',
    description: 'Daily climatological values (temperature, rain, wind) at a station between two dates. AEMET limits a request to about 6 months.',
    input: { station: z.string().describe('Station indicativo, e.g. 3195'), from: date, to: date },
    positional: ['station', 'from', 'to'],
    run: (api, a) => api.aemet.dailyClimate(a.station, a.from, a.to),
  }),
  defineTool({
    name: 'aemet_find_station',
    source: 'aemet',
    command: 'stations',
    description: 'Find AEMET weather stations by name or province (accents and case ignored). Returns the indicativo to use in other aemet tools.',
    input: { query: z.string().describe('Part of a station name or province, e.g. retiro or sevilla'), limit: limit(200, 25) },
    positional: ['query'],
    run: async (api, a) => (await api.aemet.searchStations(a.query)).slice(0, a.limit),
  }),
  defineTool({
    name: 'aemet_find_municipality',
    source: 'aemet',
    command: 'municipalities',
    description: 'Find a Spanish municipality by name (accents and case ignored) to get the code used by aemet_forecast.',
    input: { query: z.string().describe('Part of a municipality name, e.g. madrid'), limit: limit(200, 25) },
    positional: ['query'],
    run: async (api, a) =>
      (await api.aemet.searchMunicipalities(a.query)).slice(0, a.limit).map((m) => ({ ...m, code: m.id.replace(/^id/, '') })),
  }),
  defineTool({
    name: 'ine_search_operations',
    source: 'ine',
    command: 'operations',
    description: 'Find INE statistical operations (CPI/IPC, labour force/EPA, population, GDP...) by name or code. Without a query, lists all.',
    input: { query: z.string().optional().describe('Part of the name or code, e.g. precios or IPC') },
    positional: ['query'],
    run: async (api, a) =>
      (a.query ? await api.ine.searchOperations(a.query) : await api.ine.operations()).map(({ description: _d, ...rest }) => rest),
  }),
  defineTool({
    name: 'ine_tables',
    source: 'ine',
    command: 'tables',
    description: 'List the data tables of an INE operation. Pass the operation id or code (e.g. IPC).',
    input: { operation: z.string().describe('Operation id or code, e.g. 25 or IPC') },
    positional: ['operation'],
    run: (api, a) => api.ine.tables(a.operation),
  }),
  defineTool({
    name: 'ine_series',
    source: 'ine',
    command: 'series',
    description:
      'Get the data points of one INE time series by code (e.g. IPC251852 = CPI national general index). Use `last` for the latest N points or from/to for a range.',
    input: {
      code: z.string().describe('Series code, e.g. IPC251852'),
      last: z.coerce.number().int().min(1).optional().describe('Only the last N data points'),
      from: z.string().optional().describe('Start date YYYY-MM-DD'),
      to: z.string().optional().describe('End date YYYY-MM-DD'),
    },
    positional: ['code'],
    run: async (api, a) => {
      const opts = { ...(a.last ? { last: a.last } : {}), ...(a.from ? { from: a.from } : {}), ...(a.to ? { to: a.to } : {}) };
      const [info, series] = await Promise.all([api.ine.seriesInfo(a.code), api.ine.series(a.code, opts)]);
      return { ...series, name: series.name || info.name, decimals: info.decimals };
    },
  }),
  defineTool({
    name: 'ine_table_data',
    source: 'ine',
    command: 'table',
    description: 'Get the data of every series in an INE table (id from ine_tables). Use `last` to keep the answer small.',
    input: { table: z.string().describe('Table id, e.g. 50902'), last: z.coerce.number().int().min(1).optional().describe('Only the last N data points per series') },
    positional: ['table'],
    run: (api, a) => api.ine.table(a.table, a.last ? { last: a.last } : {}),
  }),
];

export function findTool(source: string, command: string): ToolDef | undefined {
  return TOOLS.find((t) => t.source === source && t.command === command);
}

/** Validate raw arguments (CLI strings or MCP JSON) against a tool's schema. */
export function parseToolArgs(tool: ToolDef, raw: Record<string, unknown>): Record<string, unknown> {
  return z.object(tool.input).parse(raw);
}
