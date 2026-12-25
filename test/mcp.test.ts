import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { createMcpServer, formatResult } from '../src/mcp.js';
import { TOOLS } from '../src/tools.js';
import { harness } from './helpers.js';

async function connect(options?: Parameters<typeof createMcpServer>[1]) {
  const h = harness();
  const server = createMcpServer(h.api, options);
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, h };
}

const textOf = (r: unknown) => ((r as { content: Array<{ text: string }> }).content[0] as { text: string }).text;

describe('MCP server', () => {
  it('lists every tool with read-only annotations and typed schemas', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort());
    const summary = tools.find((t) => t.name === 'boe_summary')!;
    expect(summary.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
    expect(summary.inputSchema.required).toEqual(['date']);
    expect(summary.description).toContain('BOE');
  });

  it('calls a tool and returns JSON text', async () => {
    const { client, h } = await connect();
    const r = await client.callTool({ name: 'boe_summary', arguments: { date: '2024-12-03', section: '1', limit: 2 } });
    expect(r.isError).toBeFalsy();
    const json = JSON.parse(textOf(r));
    expect(json.items).toHaveLength(2);
    expect(json.publication).toBe('BOE');
    expect(h.calls[0]!.headers['user-agent']).toMatch(/^boe-api\//);
  });

  it('drops duplicated paragraphs from documents', async () => {
    const { client } = await connect();
    const r = await client.callTool({ name: 'boe_document', arguments: { id: 'BOE-A-2024-24843' } });
    const json = JSON.parse(textOf(r));
    expect(json.text).toContain('entrará en vigor');
    expect(json).not.toHaveProperty('paragraphs');
  });

  it('returns tool errors as isError results, not protocol errors', async () => {
    const { client } = await connect();
    const known = await client.callTool({ name: 'boe_summary', arguments: { date: 'yesterday' } });
    expect(known.isError).toBe(true);
    expect(textOf(known)).toContain('Invalid date');
    const missing = await client.callTool({ name: 'boe_document', arguments: { id: 'BOE-A-2024-24843' } }); // ok
    expect(missing.isError).toBeFalsy();
  });

  it('wraps unexpected errors', async () => {
    const { client, h } = await connect();
    h.api.boe.summary = async () => {
      throw new TypeError('kaput');
    };
    const r = await client.callTool({ name: 'boe_summary', arguments: { date: '2024-12-03' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe('Unexpected error: kaput');
    h.api.boe.summary = async () => {
      throw 'str';
    };
    expect(textOf(await client.callTool({ name: 'boe_summary', arguments: { date: '2024-12-03' } }))).toBe('Unexpected error: str');
  });

  it('rejects invalid arguments at the protocol layer', async () => {
    const { client } = await connect();
    const r = await client.callTool({ name: 'boe_summary', arguments: { limit: 5 } }).catch((e) => e);
    expect(r.isError === true || r instanceof Error).toBe(true);
  });

  it('truncates very long answers with a notice', async () => {
    const { client } = await connect({ maxChars: 200 });
    const text = textOf(await client.callTool({ name: 'boe_summary', arguments: { date: '2024-12-03' } }));
    expect(text).toContain('[truncated:');
    expect(text.length).toBeLessThan(500);
  });
});

describe('formatResult', () => {
  it('leaves short and array results alone', () => {
    expect(formatResult([1, 2], 100)).toBe('[\n 1,\n 2\n]');
    expect(formatResult({ a: 1, paragraphs: [] }, 100)).toContain('paragraphs');
    expect(formatResult(null, 100)).toBe('null');
  });
});
