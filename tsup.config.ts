import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const pkg = JSON.parse(readFileSync('./package.json', 'utf8')) as { version: string };

export default defineConfig([
  {
    entry: { index: 'src/index.ts', mcp: 'src/mcp.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    sourcemap: true,
    target: 'node20',
    define: { __PKG_VERSION__: JSON.stringify(pkg.version) },
  },
  {
    entry: { cli: 'src/cli-bin.ts', 'mcp-bin': 'src/mcp-bin.ts' },
    format: ['esm'],
    banner: { js: '#!/usr/bin/env node' },
    sourcemap: true,
    target: 'node20',
    define: { __PKG_VERSION__: JSON.stringify(pkg.version) },
  },
]);
