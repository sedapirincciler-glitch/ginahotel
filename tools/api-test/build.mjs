// Builds the self-contained API test console: bundles the real API code + sample request into one HTML file.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
const dir = new URL('.', import.meta.url).pathname;
const r = await build({
  stdin: { contents: "import { calculateBudget, budgetKeys } from '../../src/api/v1/budgets.ts'; globalThis.GinaAPI = { calculateBudget, budgetKeys };", resolveDir: dir, loader: 'ts' },
  bundle: true, format: 'iife', minify: true, platform: 'browser', write: false,
});
const tr = JSON.parse(readFileSync(dir + '../../tests/fixtures/ornek_girdi.json', 'utf8'));
const sample = {
  hotel: { name: tr.otel.ad, year: tr.otel.yil, room_count: tr.otel.oda_sayisi, reporting_currency: tr.otel.raporlama_pb, adr_currency: tr.otel.adr_pb },
  months: tr.aylar.map((a) => ({ open_days: a.acik_gun, closed_room_nights: a.kapali_oda_gecesi, occupancy: a.doluluk, adr: a.adr, other_revenue: a.diger_gelir, fx_rate: a.kur })),
  channels: tr.kanallar.map((k) => ({ name: k.ad, share: k.pay, commission: k.komisyon })),
  expenses: tr.giderler.map((g) => ({ category: g.kategori, behavior: g.davranis === 'sabit' ? 'fixed' : 'variable', currency: g.pb, monthly: g.aylik })),
};
const html = readFileSync(dir + 'index.src.html', 'utf8')
  .replace('/*ENGINE*/', () => r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'))
  .replace('/*SAMPLE*/', () => JSON.stringify(sample));
writeFileSync(dir + 'index.html', html);
console.log('built', html.length);
