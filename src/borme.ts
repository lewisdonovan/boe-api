import { toCompactDate, toIsoDate, type DateInput } from './dates.js';
import { BOE_BASE_URL, unwrap } from './boe.js';
import { NotFoundError, ValidationError } from './errors.js';
import { HttpClient, type HttpOptions } from './http.js';
import { parseSumario, type DailySummary } from './sumario.js';
import { orderedChildren, paragraphsOf, parseXml, str } from './xml.js';

/** One registry act (inscription) published in BORME section A. */
export interface BormeAct {
  /** Act number as printed in the gazette. */
  number: string;
  /** Company name. */
  company: string;
  /** Full text of the act: what was registered (appointments, capital, ...) and registry data. */
  text: string;
}

/** A BORME announcement or province section with its acts. */
export interface BormeDocument {
  id: string;
  /** Province name for section A and B documents, or the announcer for section C. */
  title: string;
  section?: string;
  sectionName?: string;
  publicationDate?: string;
  journalNumber?: string;
  pageStart?: number;
  pageEnd?: number;
  pdfUrl?: string;
  /** Parsed acts (section A). Empty for announcements, which only have `text`. */
  acts: BormeAct[];
  /** Whole body as plain text, paragraphs separated by blank lines. */
  text: string;
}

const BORME_ID = /^BORME-[A-C]-\d{4}-\d{1,6}(-\d{1,3})?$/;

/** Client for the BORME (Boletín Oficial del Registro Mercantil), served by the BOE open-data API. */
export class BormeClient {
  readonly http: HttpClient;
  readonly baseUrl: string;

  constructor(options: HttpOptions & { baseUrl?: string; http?: HttpClient } = {}) {
    this.http = options.http ?? new HttpClient(options);
    this.baseUrl = (options.baseUrl ?? BOE_BASE_URL).replace(/\/+$/, '');
  }

  /** The daily summary of a BORME issue. Throws `NotFoundError` on days without an issue (weekends, holidays). */
  async summary(date: DateInput): Promise<DailySummary> {
    const day = toCompactDate(date);
    const url = `${this.baseUrl}/datosabiertos/api/borme/sumario/${day}`;
    const json = await this.http.getJson(url, { notFound: `No BORME issue was published on ${toIsoDate(day)}.` });
    unwrap(json, url);
    return parseSumario(json, 'BORME');
  }

  /** Fetch one BORME document (`BORME-A-2024-231-28`) and split its acts. */
  async document(id: string): Promise<BormeDocument> {
    const clean = id.trim();
    if (!BORME_ID.test(clean)) {
      throw new ValidationError(`Invalid BORME identifier "${id}". Expected something like BORME-A-2024-231-28.`);
    }
    const url = `${this.baseUrl}/diario_borme/xml.php?id=${clean}`;
    const xml = await this.http.getText(url, { notFound: `BORME document ${clean} was not found.` });
    const doc = parseXml(xml, url);
    const meta = (doc.documento as Record<string, unknown> | undefined)?.metadatos;
    const title = str(meta, 'titulo');
    if (!title) throw new NotFoundError(`BORME document ${clean} was not found.`, url);
    const paragraphs = paragraphsOf(orderedChildren(xml, ['documento', 'texto'], url));
    const acts: BormeAct[] = [];
    for (const p of paragraphs) {
      const header = /^(\d+)\s+-\s+(.*)$/.exec(p.text);
      if (p.style === 'articulo' && header) {
        acts.push({ number: header[1] as string, company: header[2] as string, text: '' });
      } else if (acts.length) {
        const last = acts[acts.length - 1] as BormeAct;
        last.text = last.text ? `${last.text}\n${p.text}` : p.text;
      }
    }
    const pageStart = Number(str(meta, 'pagina_inicial'));
    const pageEnd = Number(str(meta, 'pagina_final'));
    const date = str(meta, 'fecha_publicacion');
    const sectionCode = str(meta, 'seccion', '@_codigo');
    const sectionName = str(meta, 'seccion', '#text');
    const number = str(meta, 'diario_numero');
    const pdf = str(meta, 'url_pdf');
    return {
      id: str(meta, 'identificador') ?? clean,
      title,
      ...(sectionCode ? { section: sectionCode } : {}),
      ...(sectionName ? { sectionName } : {}),
      ...(date ? { publicationDate: toIsoDate(date) } : {}),
      ...(number ? { journalNumber: number } : {}),
      ...(pageStart ? { pageStart } : {}),
      ...(pageEnd ? { pageEnd } : {}),
      ...(pdf ? { pdfUrl: pdf } : {}),
      acts,
      text: paragraphs.map((p) => p.text).join('\n\n'),
    };
  }
}
