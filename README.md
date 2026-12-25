# boe-api

**Typed TypeScript clients, a CLI and an MCP server for Spanish open data: BOE, BORME, AEMET and INE.**

[![npm version](https://img.shields.io/npm/v/boe-api.svg)](https://www.npmjs.com/package/boe-api)
[![CI](https://github.com/lewisdonovan/boe-api/actions/workflows/ci.yml/badge.svg)](https://github.com/lewisdonovan/boe-api/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)
[![types: included](https://img.shields.io/badge/types-included-blue.svg)](#api-reference)
[![sponsor](https://img.shields.io/badge/sponsor-lewisdonovan-ea4aaa.svg)](https://github.com/sponsors/lewisdonovan)

One package for four Spanish public data sources. It is polite by default (cache, rate limit, retries, a clear User-Agent), fully typed, and tested without touching the network.

| Source | What you get | Key needed |
| --- | --- | --- |
| **BOE** (Boletín Oficial del Estado) | Daily summary, any disposition by id, search of consolidated legislation (laws as currently in force, article by article) | No |
| **BORME** (Registro Mercantil gazette) | Daily summary, company acts (appointments, capital, dissolutions) split per company | No |
| **AEMET** OpenData | Municipality forecasts, station observations, daily climate, station and municipality lookup | Free key from AEMET |
| **INE** (Instituto Nacional de Estadística) | Operations, tables and time series (CPI, employment, population...) | No |

## Quick start (30 seconds)

```sh
npm install boe-api
```

```ts
import { BoeClient, IneClient } from 'boe-api';

const boe = new BoeClient();
const today = await boe.summary('2024-12-03');
console.log(today.items[0].title); // "Instrumento de ratificación del Acuerdo de asociación estratégica..."

const law = await boe.document('BOE-A-2024-24843');
console.log(law.title, law.text.length);

const ine = new IneClient();
const cpi = await ine.series('IPC251852', { last: 3 }); // CPI, national, general index
console.log(cpi.data.map((p) => `${p.date}: ${p.value}`));
```

No install needed for the command line:

```sh
npx boe-api boe summary 2024-12-03 --section 1 --limit 5
npx boe-api boe search "protección de datos" --limit 3
npx boe-api ine series IPC251852 --last 12
```

## Use it from an AI assistant (MCP)

The package ships a Model Context Protocol server over stdio with 16 read-only tools.

```sh
# Claude Code
claude mcp add spain-open-data -- npx -y boe-api mcp
```

```json
{
  "mcpServers": {
    "spain-open-data": {
      "command": "npx",
      "args": ["-y", "boe-api", "mcp"],
      "env": { "AEMET_API_KEY": "your-free-aemet-key" }
    }
  }
}
```

`AEMET_API_KEY` is optional. Without it, the `aemet_*` tools return a clear "key required" error and everything else works.

| Tool | What it does |
| --- | --- |
| `boe_summary` | What the BOE published on a day (filter by section, limit) |
| `boe_document` | One disposition by id: metadata and full text |
| `boe_legislation_search` | Search consolidated legislation by title or official query syntax |
| `boe_legislation_get` | Metadata and table of contents of one norm |
| `boe_legislation_block` | One article, title or preamble with its version history |
| `borme_summary` | What the BORME published on a day |
| `borme_document` | Company acts of a BORME document (filter by company) |
| `aemet_forecast` | 7-day or hourly forecast for a municipality |
| `aemet_observations` | Last 24 hours at a station |
| `aemet_climate` | Daily climate values for a date range |
| `aemet_find_station` | Find a station by name or province |
| `aemet_find_municipality` | Find a municipality code by name |
| `ine_search_operations` | Find INE operations (IPC, EPA, ...) |
| `ine_tables` | Tables of an operation |
| `ine_series` | Data points of a series |
| `ine_table_data` | Data of every series in a table |

Long answers are cut at 50,000 characters with a notice that tells the model how to narrow the request.

## CLI

```
boe-api <source> <command> [arguments] [options]
boe-api mcp                       Start the MCP server on stdio
```

```sh
boe-api boe summary 2024-12-03 --section 1       # what the BOE published
boe-api boe doc BOE-A-2024-24843 --text          # a disposition as plain text
boe-api boe law BOE-A-1978-31229                 # Constitution: metadata and table of contents
boe-api boe block BOE-A-1978-31229 a14 --text    # Article 14
boe-api borme summary 2024-12-03 --section A
boe-api borme doc BORME-A-2024-231-28 --company "CRISATINO"
boe-api aemet municipalities madrid
boe-api aemet forecast 28079 --aemet-key $AEMET_API_KEY
boe-api ine operations precios
boe-api ine series IPC251852 --from 2024-01-01 --to 2024-12-31
```

Output is JSON (pretty by default, `--compact` for one line). Use `--text` for documents. Exit codes: 0 success, 1 request or data error, 2 usage error. Responses are cached on disk in `~/.cache/boe-api` (`--cache-dir` to move it, `--no-cache` to turn it off).

## API reference

All clients share the same options and return plain, typed objects with ISO dates (`YYYY-MM-DD`). Run `npm run build` and read `dist/index.d.ts`, or use your editor's autocomplete, for every field.

### Shared options

```ts
interface HttpOptions {
  userAgent?: string;      // default: "boe-api/<version> (+https://github.com/lewisdonovan/boe-api)"
  cache?: CacheStore | false; // default: in-memory. FileCache(dir) persists between runs.
  cacheTtlMs?: number;     // default: 5 min (AEMET 10 min, INE 1 h)
  minIntervalMs?: number;  // minimum gap between requests of one client. Default 250 ms.
  retries?: number;        // on 429, 5xx and network errors. Default 2, with back-off and Retry-After.
  timeoutMs?: number;      // default 30 s
  fetch?: typeof fetch;    // bring your own fetch (proxy, tests)
}
```

Dates accept `'2024-12-03'`, `'20241203'` or a `Date`.

### `createBoeApi(options)`

Builds all four clients with one shared cache and User-Agent: `const { boe, borme, aemet, ine } = createBoeApi({ aemetApiKey, ...options })`.

### `BoeClient`

| Method | Returns |
| --- | --- |
| `summary(date)` | `DailySummary`: issue number, PDF URL and `items[]` (id, title, section, department, heading, pdf/html/xml URLs, pages) |
| `document(id)` | `BoeDocument`: title, department, rank, official number, dates, ELI URL, `paragraphs[]` and joined `text` |
| `searchLegislation({ title, query, from, to, limit, offset, sort })` | `LegislationItem[]` of consolidated norms |
| `legislation(id)` | `LegislationItem` (metadata of one norm) |
| `legislationIndex(id)` | `LegislationIndexEntry[]` (block ids and titles) |
| `legislationBlock(id, blockId)` | `LegislationBlock` with every version of an article |
| `legislationText(id)` | `LegislationBlock[]` for the whole norm (can be several MB) |

`query` uses the BOE search syntax, for example `rango:Ley AND vigencia_agotada:N`. There is no BOE issue on Sundays: `summary` throws `NotFoundError`.

### `BormeClient`

| Method | Returns |
| --- | --- |
| `summary(date)` | `DailySummary` for sections A (registrations by province), B (other acts) and C (announcements) |
| `document(id)` | `BormeDocument` with `acts[]` (number, company, text) and joined `text` |

### `AemetClient`

```ts
const aemet = new AemetClient({ apiKey: process.env.AEMET_API_KEY });
const madrid = await aemet.forecastDaily('28079');
```

| Method | Returns |
| --- | --- |
| `forecastDaily(municipality)`, `forecastHourly(municipality)` | `AemetMunicipalityForecast` |
| `observations(station)` | `AemetObservation[]` (last 24 h) |
| `dailyClimate(station, from, to)` | `AemetDailyClimate[]` |
| `stations()`, `searchStations(text)` | `AemetStation[]` |
| `municipalities()`, `searchMunicipalities(text)` | `AemetMunicipality[]` |

AEMET answers in two steps (a temporary URL, then the data). The client does both and caches the final data. The key is sent in a header and is never put in a URL or a cache key. `aemetNumber("12,5")` converts AEMET's comma decimals.

### `IneClient`

| Method | Returns |
| --- | --- |
| `operations()`, `searchOperations(text)` | `IneOperation[]` |
| `tables(operation)` | `IneTable[]` (operation id or code such as `IPC`) |
| `operationSeries(operation, page?)` | `IneSeriesInfo[]` (500 per page) |
| `seriesInfo(code)` | `IneSeriesInfo` |
| `series(code, { last, from, to })` | `IneSeries` with `data[]` (`date`, `year`, `periodId`, `value`, `secret`) |
| `table(id, { last })` | `IneSeries[]` |

### Errors

Every error extends `BoeApiError`: `HttpError` (status and body), `NotFoundError`, `ParseError`, `ValidationError` (bad input, caught before any request).

### Caching

```ts
import { BoeClient, FileCache } from 'boe-api';
const boe = new BoeClient({ cache: new FileCache('.cache/boe'), cacheTtlMs: 24 * 3600_000 });
```

Implement `CacheStore` (`get`/`set`) to plug in Redis or anything else.

### MCP in your own server

```ts
import { createBoeApi } from 'boe-api';
import { createMcpServer } from 'boe-api/mcp';

const server = createMcpServer(createBoeApi({ aemetApiKey: '...' })); // connect any transport
```

## How it compares

As of 2026-12-25, these were the closest npm packages (weekly downloads from the npm registry):

| Package | Covers | Notes |
| --- | --- | --- |
| `boe-mcp` (~96/wk) | BOE | MCP server only, one source |
| `@nubiia/mcp-borme` (~82/wk) | BORME | MCP server only, one source |
| `aemet-mcp` (~97/wk) | AEMET | MCP server only, one source |
| `@statsmcp/ine-es` (~238/wk) | INE | MCP server only, one source |
| **`boe-api`** | BOE, BORME, AEMET, INE | Typed library, CLI and MCP server in one package, shared cache and rate limits, fixtures-based tests |

If you only need one source and an MCP server, those packages may be enough. Pick `boe-api` when you want a typed library you can import in code, or one MCP server for all four sources.

## FAQ

**Do I need API keys?** Only for AEMET. [Request a free key](https://opendata.aemet.es/centrodedescargas/altaUsuario) and pass it as `apiKey`, `--aemet-key` or `AEMET_API_KEY`. BOE, BORME and INE need none.

**Will this hammer the government servers?** No. Each client spaces requests by 250 ms, retries politely, honours `Retry-After`, caches answers and identifies itself as `boe-api/<version>`. There is no email address in the User-Agent. Use `userAgent` to add your own contact if you run a service.

**Why does `boe.summary()` throw `NotFoundError`?** There is no BOE issue on Sundays, and no BORME issue on weekends and some holidays. Catch the error or try the previous day.

**How do I find the id of a law?** Use `searchLegislation({ title: 'protección de datos' })` or `boe-api boe search "..."`. The `id` field (`BOE-A-...`) works in `document()`, `legislation()` and `legislationBlock()`.

**How do I read one article of a law?** `legislationIndex(id)` lists block ids (`a1`, `a14`, ...). `legislationBlock(id, 'a14')` returns every version of that article. The last version is the current text.

**Is the data free to reuse?** The sources publish it as open data, with conditions: cite the source (BOE, AEMET, INE) and read their legal notices. AEMET asks for attribution as the author of its data. This package does not change those terms. Consolidated legislation is informative: only the gazette editions of the BOE are official.

**Does it work in the browser?** The code uses `fetch`, so it runs where `fetch` runs, but these servers do not send CORS headers. Call them from a server or the CLI.

**Does `npm test` call the real services?** No. Tests use recorded fixtures (see `test/fixtures/README.md`). Run `npm run smoke` by hand to check the live services. AEMET fixtures are hand-written from the documented shapes, so run the smoke test with your key if you depend on exact AEMET fields.

**ESM or CommonJS?** Both. `import { BoeClient } from 'boe-api'` and `const { BoeClient } = require('boe-api')` work. Node 20 or newer.

## Development

```sh
npm ci
npm run check   # lint, type check, tests with coverage thresholds, build
npm run smoke   # live network, manual
```

Unit tests cover all four clients, the HTTP layer, the CLI and the MCP server (in memory) with about 98% line coverage. Commit titles follow [Conventional Commits](https://www.conventionalcommits.org); releases are automatic (see [RELEASING.md](RELEASING.md)).

## Support the project

If this saves you time, please consider [sponsoring on GitHub](https://github.com/sponsors/lewisdonovan). Bug reports and pull requests are welcome.

## Licence

[MIT](LICENSE). Not affiliated with the BOE, AEMET or INE.

<!-- keywords: BOE API, Boletín Oficial del Estado, BORME API, Registro Mercantil, AEMET OpenData client, INE API, Spain open data, Spanish legislation API, MCP server Spain, TypeScript -->
