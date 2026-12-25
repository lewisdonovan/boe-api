// Manual smoke test against the REAL services. Not run by CI or `npm test`.
// Usage: npm run build && npm run smoke   (set AEMET_API_KEY to include AEMET)
import { createBoeApi } from '../dist/index.js';

const api = createBoeApi({ aemetApiKey: process.env.AEMET_API_KEY, userAgent: 'boe-api-smoke-test' });
let failed = 0;

async function check(name, fn) {
  try {
    const detail = await fn();
    console.log(`ok   ${name}: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error instanceof Error ? error.message : error}`);
  }
}

/** Most recent weekday before today (BOE and BORME publish Monday to Saturday, BORME Monday to Friday). */
function lastWeekday() {
  const d = new Date();
  do d.setUTCDate(d.getUTCDate() - 1);
  while ([0, 6].includes(d.getUTCDay()));
  return d;
}
const day = lastWeekday();

await check('boe summary', async () => (await api.boe.summary(day)).items.length + ' items');
await check('boe document', async () => (await api.boe.document('BOE-A-2024-24843')).title.slice(0, 60));
await check('boe legislation search', async () => (await api.boe.searchLegislation({ title: 'Constitución Española', limit: 3 })).length + ' results');
await check('boe legislation block', async () => (await api.boe.legislationBlock('BOE-A-1978-31229', 'a1')).versions.length + ' versions');
await check('borme summary', async () => (await api.borme.summary(day)).items.length + ' items');
await check('borme document', async () => (await api.borme.document('BORME-A-2024-231-28')).acts.length + ' acts');
await check('ine operations', async () => (await api.ine.searchOperations('precios')).length + ' operations');
await check('ine series', async () => {
  const s = await api.ine.series('IPC251852', { last: 3 });
  return `${s.data.length} points, last ${s.data.at(-1)?.date} = ${s.data.at(-1)?.value}`;
});
if (process.env.AEMET_API_KEY) {
  await check('aemet forecast', async () => (await api.aemet.forecastDaily('28079')).prediccion.dia.length + ' days');
  await check('aemet observations', async () => (await api.aemet.observations('3195')).length + ' rows');
} else {
  console.log('skip aemet (set AEMET_API_KEY to include it)');
}

process.exitCode = failed ? 1 : 0;
