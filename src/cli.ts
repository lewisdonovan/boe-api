import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { FileCache } from './cache.js';
import { createBoeApi, type BoeApi } from './clients.js';
import { BoeApiError } from './errors.js';
import { findTool, parseToolArgs, TOOLS, type Source, type ToolDef } from './tools.js';
import { VERSION } from './version.js';

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  env: Record<string, string | undefined>;
  /** Start the MCP server on stdio. Injected so the CLI core stays testable. */
  startMcp?(api: BoeApi): Promise<void>;
  /** Override the client set (tests). */
  api?: BoeApi;
}

const SOURCES: Record<Source, string> = {
  boe: 'BOE: Boletín Oficial del Estado (daily gazette, laws)',
  borme: 'BORME: Registro Mercantil gazette (company acts)',
  aemet: 'AEMET: weather forecasts and observations (needs AEMET_API_KEY)',
  ine: 'INE: national statistics (CPI, employment, population...)',
};

const GLOBAL_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  text: { type: 'boolean' },
  compact: { type: 'boolean' },
  'no-cache': { type: 'boolean' },
  'cache-dir': { type: 'string' },
  'aemet-key': { type: 'string' },
  'user-agent': { type: 'string' },
} as const;

export function helpText(): string {
  const lines = [
    `boe-api ${VERSION}: Spanish open data (BOE, BORME, AEMET, INE) from the command line`,
    '',
    'Usage: boe-api <source> <command> [arguments] [options]',
    '       boe-api mcp                 Start the MCP server on stdio',
    '',
  ];
  for (const source of Object.keys(SOURCES) as Source[]) {
    lines.push(`${SOURCES[source]}`);
    for (const t of TOOLS.filter((x) => x.source === source)) {
      lines.push(`  boe-api ${source} ${t.command} ${usage(t)}`);
    }
    lines.push('');
  }
  lines.push(
    'Options:',
    '  --<name> <value>     Named input of a command (see `boe-api <source> <command> --help`)',
    '  --text               Print plain text instead of JSON, where the command has a text form',
    '  --compact            Print JSON on one line',
    '  --aemet-key <key>    AEMET API key (or set AEMET_API_KEY)',
    '  --cache-dir <dir>    Cache folder (default: ~/.cache/boe-api)',
    '  --no-cache           Disable the on-disk cache',
    '  --user-agent <text>  Override the User-Agent header',
    '  -h, --help           Show help',
    '  -v, --version        Show the version',
    '',
    'Examples:',
    '  boe-api boe summary 2024-12-03 --section 1',
    '  boe-api boe search "protección de datos" --limit 5',
    '  boe-api boe doc BOE-A-2024-24843 --text',
    '  boe-api borme doc BORME-A-2024-231-28 --company "INOP"',
    '  boe-api aemet municipalities madrid',
    '  boe-api aemet forecast 28079 --aemet-key $AEMET_API_KEY',
    '  boe-api ine series IPC251852 --last 12',
  );
  return lines.join('\n');
}

function usage(tool: ToolDef): string {
  const pos = tool.positional.map((p) => `<${p}>`).join(' ');
  const rest = Object.keys(tool.input).filter((k) => !tool.positional.includes(k)).map((k) => `[--${k}]`).join(' ');
  return [pos, rest].filter(Boolean).join(' ');
}

function commandHelp(tool: ToolDef): string {
  const lines = [`boe-api ${tool.source} ${tool.command} ${usage(tool)}`, '', tool.description, '', 'Inputs:'];
  for (const [name, schema] of Object.entries(tool.input)) {
    const positional = tool.positional.includes(name) ? ' (positional)' : '';
    lines.push(`  ${name}${positional}: ${(schema as z.ZodType).description ?? ''}`);
  }
  return lines.join('\n');
}

/** Run the CLI. Returns the process exit code: 0 ok, 1 runtime error, 2 usage error. */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const [first, second] = argv;
  try {
    if (first === 'mcp') {
      if (!io.startMcp) throw new UsageError('The MCP server is not available in this build.');
      await io.startMcp(buildApi(parseGlobals(argv.slice(1)).values, io));
      return 0;
    }
    const tool = first && second ? findTool(first, second) : undefined;
    const parsed = parse(argv, tool);
    const { values, positionals } = parsed;
    if (values.version) {
      io.out(VERSION);
      return 0;
    }
    if (values.help || argv.length === 0 || first === 'help') {
      io.out(tool && values.help ? commandHelp(tool) : helpText());
      return 0;
    }
    if (!tool) {
      const known = first && first in SOURCES;
      throw new UsageError(known ? `Unknown command "${second ?? ''}" for ${first}. Run \`boe-api --help\`.` : `Unknown source "${first}". Use boe, borme, aemet or ine.`);
    }
    const raw: Record<string, unknown> = {};
    const rest = positionals.slice(2);
    tool.positional.forEach((name, i) => {
      if (rest[i] !== undefined) raw[name] = rest[i];
    });
    if (rest.length > tool.positional.length) throw new UsageError(`Too many arguments. Usage: boe-api ${tool.source} ${tool.command} ${usage(tool)}`);
    for (const name of Object.keys(tool.input)) {
      const v = values[name];
      if (v !== undefined) raw[name] = v;
    }
    let args: Record<string, unknown>;
    try {
      args = parseToolArgs(tool, raw);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new UsageError(`${error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}\nUsage: boe-api ${tool.source} ${tool.command} ${usage(tool)}`);
      }
      throw error;
    }
    const result = await tool.run(buildApi(values, io), args);
    if (values.text && tool.text) io.out(tool.text(result));
    else io.out(JSON.stringify(result, null, values.compact ? undefined : 2));
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`error: ${error.message}`);
      return 2;
    }
    if (error instanceof BoeApiError) {
      io.err(`error: ${error.message}`);
      return 1;
    }
    io.err(`error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

class UsageError extends Error {}

function parseGlobals(argv: string[]) {
  return parseArgs({ args: argv, options: GLOBAL_OPTIONS, allowPositionals: true, strict: false });
}

type Values = Record<string, string | boolean | undefined>;

function parse(argv: string[], tool: ToolDef | undefined): { values: Values; positionals: string[] } {
  const options: Record<string, { type: 'string' | 'boolean'; short?: string }> = { ...GLOBAL_OPTIONS };
  for (const name of Object.keys(tool?.input ?? {})) {
    options[name] = { type: tool?.booleans?.includes(name) ? 'boolean' : 'string' };
  }
  try {
    const { values, positionals } = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
    return { values: values as Values, positionals };
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function buildApi(values: Values, io: CliIo): BoeApi {
  if (io.api) return io.api;
  const env = io.env;
  const cacheDir = typeof values['cache-dir'] === 'string' ? values['cache-dir'] : join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'boe-api');
  const key = typeof values['aemet-key'] === 'string' ? values['aemet-key'] : env.AEMET_API_KEY;
  const userAgent = typeof values['user-agent'] === 'string' ? values['user-agent'] : undefined;
  return createBoeApi({
    cache: values['no-cache'] ? false : new FileCache(cacheDir),
    ...(userAgent ? { userAgent } : {}),
    ...(key ? { aemetApiKey: key } : {}),
  });
}
