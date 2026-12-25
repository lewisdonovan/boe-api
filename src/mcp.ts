import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { BoeApi } from './clients.js';
import { BoeApiError } from './errors.js';
import { TOOLS, type ToolDef } from './tools.js';
import { VERSION } from './version.js';

export interface McpOptions {
  /** Longest tool answer in characters; longer answers are cut with a notice. Default 50000. */
  maxChars?: number;
}

/** Documents carry their text twice (paragraphs and joined text). Agents only need one copy. */
function forAgents(result: unknown): unknown {
  if (result && typeof result === 'object' && !Array.isArray(result) && 'paragraphs' in result && 'text' in result) {
    const { paragraphs: _paragraphs, ...rest } = result as Record<string, unknown>;
    return rest;
  }
  return result;
}

export function formatResult(result: unknown, maxChars: number): string {
  const json = JSON.stringify(forAgents(result), null, 1);
  if (json.length <= maxChars) return json;
  return `${json.slice(0, maxChars)}\n…[truncated: ${json.length - maxChars} more characters. Narrow the request with limit, section, last or from/to.]`;
}

async function callTool(tool: ToolDef, api: BoeApi, args: Record<string, unknown>, maxChars: number) {
  try {
    const result = await tool.run(api, args);
    return { content: [{ type: 'text' as const, text: formatResult(result, maxChars) }] };
  } catch (error) {
    const known = error instanceof BoeApiError;
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: 'text' as const, text: known ? message : `Unexpected error: ${message}` }] };
  }
}

/** Build an MCP server exposing every tool. Transport-agnostic, so it can be tested in memory. */
export function createMcpServer(api: BoeApi, options: McpOptions = {}): McpServer {
  const maxChars = options.maxChars ?? 50_000;
  const server = new McpServer({ name: 'boe-api', version: VERSION });
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: `${tool.source.toUpperCase()}: ${tool.command}`,
        description: tool.description,
        inputSchema: tool.input as z.ZodRawShape,
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      },
      async (args: Record<string, unknown>) => callTool(tool, api, args, maxChars),
    );
  }
  return server;
}

/** Serve over stdio until the client disconnects. Never write to stdout yourself: it carries the protocol. */
export async function startMcpServer(api: BoeApi, options: McpOptions = {}): Promise<void> {
  const server = createMcpServer(api, options);
  await server.connect(new StdioServerTransport());
}
