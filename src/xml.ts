import { XMLParser } from 'fast-xml-parser';
import { ParseError } from './errors.js';

const plain = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false, trimValues: true });
const ordered = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  preserveOrder: true,
  parseTagValue: false,
  trimValues: false,
});

export type Json = Record<string, unknown>;

/** Parse XML into a plain object tree. */
export function parseXml(xml: string, what: string): Json {
  try {
    const out = plain.parse(xml) as Json;
    return out;
  } catch (cause) {
    throw new ParseError(`Invalid XML in ${what}`, { cause });
  }
}

type OrderedNode = Record<string, unknown> & { ':@'?: Record<string, string> };

/** Concatenate all text below a node (inline tags are flattened). */
function textOf(nodes: OrderedNode[]): string {
  let out = '';
  for (const node of nodes) {
    for (const [key, value] of Object.entries(node)) {
      if (key === ':@') continue;
      if (key === '#text') out += String(value);
      else if (Array.isArray(value)) out += textOf(value as OrderedNode[]);
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

export interface Paragraph {
  /** BOE style class, e.g. `articulo`, `parrafo`, `centro_negrita`. */
  style: string;
  text: string;
}

/** Flatten block elements (paragraphs and table rows) below `parent` into paragraphs, in order. */
export function paragraphsOf(parent: OrderedNode[]): Paragraph[] {
  const out: Paragraph[] = [];
  const walk = (nodes: OrderedNode[]) => {
    for (const node of nodes) {
      const attrs = node[':@'] ?? {};
      for (const [key, value] of Object.entries(node)) {
        if (key === ':@' || key === '#text' || !Array.isArray(value)) continue;
        const children = value as OrderedNode[];
        if (key === 'p' || key === 'blockquote') {
          const text = textOf(children);
          if (text) out.push({ style: attrs['@_class'] ?? 'parrafo', text });
        } else if (key === 'tr') {
          const cells = children.map((cell) => textOf(Object.values(cell).find(Array.isArray) as OrderedNode[] ?? [])).filter(Boolean);
          if (cells.length) out.push({ style: 'tabla', text: cells.join(' | ') });
        } else {
          walk(children);
        }
      }
    }
  };
  walk(parent);
  return out;
}

/** Parse XML preserving order and return the children of the element at `path` (starting at the root element). */
export function orderedChildren(xml: string, path: string[], what: string): OrderedNode[] {
  let nodes: OrderedNode[];
  try {
    nodes = ordered.parse(xml) as OrderedNode[];
  } catch (cause) {
    throw new ParseError(`Invalid XML in ${what}`, { cause });
  }
  for (const name of path) {
    const next = nodes.find((n) => Array.isArray(n[name]));
    if (!next) throw new ParseError(`Missing <${name}> in ${what}`);
    nodes = next[name] as OrderedNode[];
  }
  return nodes;
}

/** Every `<name>` element below the root, with attributes and ordered children. */
export function orderedElements(xml: string, name: string, what: string): Array<{ attrs: Record<string, string>; children: OrderedNode[] }> {
  let tree: OrderedNode[];
  try {
    tree = ordered.parse(xml) as OrderedNode[];
  } catch (cause) {
    throw new ParseError(`Invalid XML in ${what}`, { cause });
  }
  const out: Array<{ attrs: Record<string, string>; children: OrderedNode[] }> = [];
  const walk = (nodes: OrderedNode[]) => {
    for (const node of nodes) {
      for (const [key, value] of Object.entries(node)) {
        if (key === ':@' || !Array.isArray(value)) continue;
        if (key === name) out.push({ attrs: node[':@'] ?? {}, children: value as OrderedNode[] });
        else walk(value as OrderedNode[]);
      }
    }
  };
  walk(tree);
  return out;
}

/** Read a string at a path, tolerating missing nodes and `{ '#text', '@_attr' }` shapes. */
export function str(node: unknown, ...path: string[]): string | undefined {
  let cur: unknown = node;
  for (const key of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Json)[key];
  }
  if (cur === null || cur === undefined || cur === '') return undefined;
  if (typeof cur === 'object') {
    const t = (cur as Json)['#text'];
    return t === undefined ? undefined : String(t);
  }
  return String(cur);
}

export function attr(node: unknown, ...path: string[]): string | undefined {
  return str(node, ...path);
}
