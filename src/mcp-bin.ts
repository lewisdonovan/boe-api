import { FileCache } from './cache.js';
import { createBoeApi } from './clients.js';
import { startMcpServer } from './mcp.js';
import { homedir } from 'node:os';
import { join } from 'node:path';

const env = process.env;
const cacheDir = env.BOE_API_CACHE_DIR ?? join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'boe-api');
await startMcpServer(
  createBoeApi({
    cache: env.BOE_API_NO_CACHE ? false : new FileCache(cacheDir),
    ...(env.AEMET_API_KEY ? { aemetApiKey: env.AEMET_API_KEY } : {}),
  }),
);
