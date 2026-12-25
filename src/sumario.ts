import { toIsoDate } from './dates.js';
import { ParseError } from './errors.js';

/** One entry (disposition, announcement, registry section...) listed in a daily summary. */
export interface SummaryItem {
  id: string;
  title: string;
  /** Section code, e.g. `1` for BOE "I. Disposiciones generales" or `A` for BORME acts. */
  section: string;
  sectionName: string;
  /** Issuing department, when the summary groups items by department. */
  department?: string;
  /** Topic heading (epígrafe) or announcement group (apartado). */
  heading?: string;
  pdfUrl?: string;
  htmlUrl?: string;
  xmlUrl?: string;
  pageStart?: number;
  pageEnd?: number;
  pdfBytes?: number;
}

/** A daily summary (sumario) of the BOE or BORME. */
export interface DailySummary {
  publication: 'BOE' | 'BORME';
  /** ISO date, `YYYY-MM-DD`. */
  date: string;
  /** Issue number of the year. */
  number?: string;
  /** Summary identifier, e.g. `BOE-S-2024-291`. */
  id?: string;
  pdfUrl?: string;
  items: SummaryItem[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The BOE JSON encodes "one" as an object and "many" as an array. */
const many = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : isObj(v) ? [v] : []);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined);
const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return v === undefined || v === '' || Number.isNaN(n) ? undefined : n;
};

interface Context {
  section: string;
  sectionName: string;
  department?: string;
  heading?: string;
}

function readItem(item: Obj, ctx: Context): SummaryItem | undefined {
  const id = text(item.identificador);
  const title = text(item.titulo);
  if (!id || title === undefined) return undefined;
  const pdf = isObj(item.url_pdf) ? item.url_pdf : {};
  return {
    id,
    title,
    section: ctx.section,
    sectionName: ctx.sectionName,
    ...(ctx.department ? { department: ctx.department } : {}),
    ...(ctx.heading ? { heading: ctx.heading } : {}),
    ...opt('pdfUrl', text(pdf.texto)),
    ...opt('htmlUrl', text(item.url_html)),
    ...opt('xmlUrl', text(item.url_xml)),
    ...opt('pageStart', num(pdf.pagina_inicial)),
    ...opt('pageEnd', num(pdf.pagina_final)),
    ...opt('pdfBytes', num(pdf.szBytes)),
  };
}

function opt<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });
}

/** Walk any nesting of departamento / epigrafe / apartado / item and collect the items. */
function collect(node: Obj, ctx: Context, out: SummaryItem[]): void {
  for (const item of many(node.item)) {
    const read = readItem(item, ctx);
    if (read) out.push(read);
  }
  for (const dep of many(node.departamento)) {
    collect(dep, { ...ctx, department: text(dep.nombre) ?? ctx.department }, out);
  }
  for (const group of [...many(node.epigrafe), ...many(node.apartado)]) {
    collect(group, { ...ctx, heading: text(group.nombre) ?? ctx.heading }, out);
  }
}

/** Convert the JSON of `/boe/sumario/{date}` or `/borme/sumario/{date}`. */
export function parseSumario(json: unknown, publication: 'BOE' | 'BORME'): DailySummary {
  const root = isObj(json) && isObj(json.data) && isObj(json.data.sumario) ? json.data.sumario : undefined;
  if (!root) throw new ParseError(`Unexpected ${publication} summary payload`);
  const meta = isObj(root.metadatos) ? root.metadatos : {};
  const date = text(meta.fecha_publicacion);
  if (!date) throw new ParseError(`${publication} summary has no publication date`);
  const daily = many(root.diario)[0] ?? {};
  const header = isObj(daily.sumario_diario) ? daily.sumario_diario : {};
  const headerPdf = isObj(header.url_pdf) ? header.url_pdf : {};
  const items: SummaryItem[] = [];
  for (const section of many(daily.seccion)) {
    collect(section, { section: text(section.codigo) ?? '', sectionName: text(section.nombre) ?? '' }, items);
  }
  return {
    publication,
    date: toIsoDate(date),
    ...opt('number', text(daily.numero)),
    ...opt('id', text(header.identificador)),
    ...opt('pdfUrl', text(headerPdf.texto)),
    items,
  };
}
