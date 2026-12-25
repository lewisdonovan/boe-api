import { runCli } from './cli.js';

const code = await runCli(process.argv.slice(2), {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  env: process.env,
  startMcp: async (api) => {
    const { startMcpServer } = await import('./mcp.js');
    await startMcpServer(api);
  },
});
// Keep the process alive while the MCP server runs; otherwise exit with the code.
if (process.argv[2] !== 'mcp') process.exitCode = code;
else if (code !== 0) process.exitCode = code;
