import { toCompactDate, toIsoDate, type DateInput } from './dates.js';
import { NotFoundError, ParseError, ValidationError } from './errors.js';
import { HttpClient, type HttpOptions } from './http.js';
import { parseSumario, type DailySummary } from './sumario.js';
import { orderedChildren, orderedElements, paragraphsOf, parseXml, str, type Paragraph } from './xml.js';

export const BOE_BASE_URL = 'https://www.boe.es';

export interface CodedName {
  code: string;
  name: string;
}

/** Metadata of a BOE disposition. Dates are ISO (`YYYY-MM-DD`). */
export interface BoeDocument {
  id: string;
  title: string;
  department?: CodedName;
  rank?: CodedName;
  officialNumber?: string;
  dispositionDate?: string;
  publicationDate?: string;
  journalNumber?: string;
  section?: string;
  pageStart?: number;
  pageEnd?: number;
  pdfUrl?: string;
  eliUrl?: string;
  /** `N` in force, `S` repealed (BOE status flag). */
  repealed?: boolean;
  inForceFrom?: string;
  /** Body of the disposition, one entry per paragraph. */
  paragraphs: Paragraph[];
  /** The body as plain text, paragraphs separated by blank lines. */
  text: string;
}

export interface LegislationItem {
  id: string;
  title: string;
  /** Scope: `Estatal` (national) or a region. */
  scope?: string;
  department?: CodedName;
  rank?: CodedName;
  officialNumber?: string;
  dispositionDate?: string;
  publicationDate?: string;
  inForceFrom?: string;
  /** True when the norm has been fully repealed or its validity has expired. */
  repealed: boolean;
  consolidationStatus?: string;
  eliUrl?: string;
  url?: string;
  updatedAt?: string;
}

export interface LegislationSearchOptions {
  /** Free text in the official search syntax, e.g. `titulo:"protección de datos" AND vigencia_agotada:N`. */
  query?: string;
  /** Shortcut: restrict to titles containing this phrase. Combined with `query` using AND. */
  title?: string;
  /** Only norms updated on or after this day. */
  from?: DateInput;
  /** Only norms updated on or before this day. */
  to?: DateInput;
  /** Page size. Default 20. Use `-1` for all results. */
  limit?: number;
  offset?: number;
  /** Sort field and direction. Default: API order. */
  sort?: { field: string; order?: 'asc' | 'desc' };
}

export interface LegislationBlockVersion {
  /** Date the version came into force (ISO). */
  inForceFrom?: string;
  /** Date of the BOE issue that published this version (ISO). */
  publishedOn?: string;
  /** Identifier of the norm that introduced the version. */
  sourceId?: string;
  paragraphs: Paragraph[];
}

export interface LegislationBlock {
  id: string;
  type?: string;
  /** Every version of the block, oldest first. The last one is the current text. */
  versions: LegislationBlockVersion[];
}

export interface LegislationIndexEntry {
  id: string;
  title: string;
  updatedAt?: string;
  url?: string;
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,60}$/;

function checkId(id: string, prefix: string): string {
  const trimmed = id.trim();
  if (!ID_PATTERN.test(trimmed) || !trimmed.startsWith(prefix)) {
    throw new ValidationError(`Invalid identifier "${id}". Expected something like ${prefix}A-2024-24843.`);
  }
  return trimmed;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const s = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const coded = (v: unknown): CodedName | undefined =>
  isObj(v) && s(v.texto) ? { code: s(v.codigo) ?? '', name: s(v.texto) as string } : undefined;
const iso = (v: unknown): string | undefined => {
  const d = s(v);
  return d ? toIsoDate(d.slice(0, 8)) : undefined;
};
const put = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });

/** Check the `{ status: { code } }` envelope the BOE open-data API wraps around every answer. */
export function unwrap(json: unknown, url: string): unknown {
  if (!isObj(json) || !isObj(json.status)) throw new ParseError(`Unexpected payload from ${url}`);
  const code = String(json.status.code);
  if (code === '404') throw new NotFoundError(s(json.status.text) ?? 'Not found', url);
  if (code !== '200') throw new ParseError(`BOE API error ${code}: ${s(json.status.text) ?? 'unknown'} (${url})`);
  return json.data;
}

/** Client for the BOE open-data API: daily summaries, dispositions and consolidated legislation. */
export class BoeClient {
  readonly http: HttpClient;
  readonly baseUrl: string;

  constructor(options: HttpOptions & { baseUrl?: string; http?: HttpClient } = {}) {
    this.http = options.http ?? new HttpClient(options);
    this.baseUrl = (options.baseUrl ?? BOE_BASE_URL).replace(/\/+$/, '');
  }

  /** The daily summary (sumario) of a BOE issue. Throws `NotFoundError` on days without an issue (Sundays). */
  async summary(date: DateInput): Promise<DailySummary> {
    const day = toCompactDate(date);
    const url = `${this.baseUrl}/datosabiertos/api/boe/sumario/${day}`;
    const json = await this.http.getJson(url, { notFound: `No BOE issue was published on ${toIsoDate(day)}.` });
    unwrap(json, url);
    return parseSumario(json, 'BOE');
  }

  /** Fetch one disposition (`BOE-A-YYYY-NNNN`) with its metadata and text. */
  async document(id: string): Promise<BoeDocument> {
    const clean = checkId(id, 'BOE-');
    const url = `${this.baseUrl}/diario_boe/xml.php?id=${encodeURIComponent(clean)}`;
    const xml = await this.http.getText(url, { notFound: `BOE document ${clean} was not found.` });
    const doc = parseXml(xml, url);
    const meta = (doc.documento as Obj | undefined)?.metadatos;
    const title = str(meta, 'titulo');
    if (!isObj(meta) || !title) throw new NotFoundError(`BOE document ${clean} was not found.`, url);
    const paragraphs = paragraphsOf(orderedChildren(xml, ['documento', 'texto'], url));
    const pageStart = Number(str(meta, 'pagina_inicial'));
    const pageEnd = Number(str(meta, 'pagina_final'));
    const dept = str(meta, 'departamento', '#text');
    const rank = str(meta, 'rango', '#text');
    return {
      id: str(meta, 'identificador') ?? clean,
      title,
      ...put('department', dept ? { code: str(meta, 'departamento', '@_codigo') ?? '', name: dept } : undefined),
      ...put('rank', rank ? { code: str(meta, 'rango', '@_codigo') ?? '', name: rank } : undefined),
      ...put('officialNumber', str(meta, 'numero_oficial')),
      ...put('dispositionDate', iso(str(meta, 'fecha_disposicion'))),
      ...put('publicationDate', iso(str(meta, 'fecha_publicacion'))),
      ...put('journalNumber', str(meta, 'diario_numero')),
      ...put('section', str(meta, 'seccion')),
      ...put('pageStart', pageStart || undefined),
      ...put('pageEnd', pageEnd || undefined),
      ...put('pdfUrl', str(meta, 'url_pdf')),
      ...put('eliUrl', str(meta, 'url_eli')),
      ...put('repealed', str(meta, 'estatus_derogacion') === undefined ? undefined : str(meta, 'estatus_derogacion') === 'S'),
      ...put('inForceFrom', iso(str(meta, 'fecha_vigencia'))),
      paragraphs,
      text: paragraphs.map((p) => p.text).join('\n\n'),
    };
  }

  /** Search the consolidated legislation database. */
  async searchLegislation(options: LegislationSearchOptions = {}): Promise<LegislationItem[]> {
    const params = new URLSearchParams();
    const parts: string[] = [];
    if (options.query?.trim()) parts.push(`(${options.query.trim()})`);
    if (options.title?.trim()) parts.push(`titulo:"${options.title.trim().replace(/"/g, '\\"')}"`);
    if (parts.length || options.sort) {
      const body: Obj = {};
      if (parts.length) body.query = { query_string: { query: parts.join(' AND ') } };
      if (options.sort) body.sort = [{ [options.sort.field]: options.sort.order ?? 'desc' }];
      params.set('query', JSON.stringify(body));
    }
    if (options.from) params.set('from', toCompactDate(options.from));
    if (options.to) params.set('to', toCompactDate(options.to));
    params.set('limit', String(options.limit ?? 20));
    if (options.offset) params.set('offset', String(options.offset));
    const url = `${this.baseUrl}/datosabiertos/api/legislacion-consolidada?${params}`;
    const json = await this.http.getJson(url);
    return asList(unwrap(json, url)).map(toLegislationItem);
  }

  /** Metadata of one consolidated norm. */
  async legislation(id: string): Promise<LegislationItem> {
    const clean = checkId(id, 'BOE-');
    const url = `${this.baseUrl}/datosabiertos/api/legislacion-consolidada/id/${clean}/metadatos`;
    const json = await this.http.getJson(url, { notFound: `No consolidated legislation with id ${clean}.` });
    const first = asList(unwrap(json, url))[0];
    if (!first) throw new NotFoundError(`No consolidated legislation with id ${clean}.`, url);
    return toLegislationItem(first);
  }

  /** Table of contents (list of blocks) of a consolidated norm. */
  async legislationIndex(id: string): Promise<LegislationIndexEntry[]> {
    const clean = checkId(id, 'BOE-');
    const url = `${this.baseUrl}/datosabiertos/api/legislacion-consolidada/id/${clean}/texto/indice`;
    const json = await this.http.getJson(url, { notFound: `No consolidated legislation with id ${clean}.` });
    const first = asList(unwrap(json, url))[0];
    const blocks = isObj(first) && Array.isArray(first.bloque) ? first.bloque : [];
    return blocks.filter(isObj).map((b) => ({
      id: s(b.id) ?? '',
      title: s(b.titulo) ?? '',
      ...put('updatedAt', iso(b.fecha_actualizacion)),
      ...put('url', s(b.url)),
    }));
  }

  /** Text of one block (an article, a title, the preamble...) of a consolidated norm, with all its versions. */
  async legislationBlock(id: string, blockId: string): Promise<LegislationBlock> {
    const clean = checkId(id, 'BOE-');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(blockId)) throw new ValidationError(`Invalid block id "${blockId}".`);
    const url = `${this.baseUrl}/datosabiertos/api/legislacion-consolidada/id/${clean}/texto/bloque/${blockId}`;
    const blocks = await this.fetchBlocks(url, `Block ${blockId} of ${clean} was not found.`);
    const block = blocks[0];
    if (!block) throw new NotFoundError(`Block ${blockId} of ${clean} was not found.`, url);
    return block;
  }

  /** Full text of a consolidated norm, as a list of blocks. Large norms can be several MB. */
  async legislationText(id: string): Promise<LegislationBlock[]> {
    const clean = checkId(id, 'BOE-');
    const url = `${this.baseUrl}/datosabiertos/api/legislacion-consolidada/id/${clean}/texto`;
    return this.fetchBlocks(url, `No consolidated legislation with id ${clean}.`);
  }

  private async fetchBlocks(url: string, notFound: string): Promise<LegislationBlock[]> {
    const xml = await this.http.getText(url, { headers: { accept: 'application/xml' }, notFound });
    const status = str(parseXml(xml, url), 'response', 'status', 'code');
    if (status === '404') throw new NotFoundError(notFound, url);
    if (status !== '200') throw new ParseError(`BOE API error ${status ?? 'unknown'} (${url})`);
    return orderedElements(xml, 'bloque', url).map(({ attrs, children }) => ({
      id: attrs['@_id'] ?? '',
      ...put('type', attrs['@_tipo']),
      versions: children
        .map((child) => (Array.isArray(child.version) ? child : undefined))
        .filter((child): child is NonNullable<typeof child> => child !== undefined)
        .map((child) => {
          const a = (child[':@'] ?? {}) as Record<string, string>;
          return {
            ...put('inForceFrom', iso(a['@_fecha_vigencia'])),
            ...put('publishedOn', iso(a['@_fecha_publicacion'])),
            ...put('sourceId', a['@_id_norma']),
            paragraphs: paragraphsOf(child.version as never),
          };
        }),
    }));
  }
}

/** `20261214T095526Z` → `2026-12-14T09:55:26Z`. */
function timestamp(v: unknown): string | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s(v) ?? '');
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : s(v);
}

function asList(data: unknown): Obj[] {
  if (Array.isArray(data)) return data.filter(isObj);
  return [];
}

function toLegislationItem(r: Obj): LegislationItem {
  const status = isObj(r.estado_consolidacion) ? s(r.estado_consolidacion.texto) : undefined;
  return {
    id: s(r.identificador) ?? '',
    title: s(r.titulo) ?? '',
    ...put('scope', isObj(r.ambito) ? s(r.ambito.texto) : undefined),
    ...put('department', coded(r.departamento)),
    ...put('rank', coded(r.rango)),
    ...put('officialNumber', s(r.numero_oficial)),
    ...put('dispositionDate', iso(r.fecha_disposicion)),
    ...put('publicationDate', iso(r.fecha_publicacion)),
    ...put('inForceFrom', iso(r.fecha_vigencia)),
    repealed: r.estatus_derogacion === 'S' || r.vigencia_agotada === 'S',
    ...put('consolidationStatus', status),
    ...put('eliUrl', s(r.url_eli)),
    ...put('url', s(r.url_html_consolidada)),
    ...put('updatedAt', timestamp(r.fecha_actualizacion)),
  };
}
