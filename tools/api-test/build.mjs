// Builds the self-contained API test console: bundles the real API code + sample request into one HTML file.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
const dir = new URL('.', import.meta.url).pathname;
const r = await build({
  stdin: { contents: "import { calculateBudget, budgetKeys } from '../../src/api/v1/budgets.ts'; globalThis.GinaAPI = { calculateBudget, budgetKeys };", resolveDir: dir, loader: 'ts' },
  bundle: true, format: 'iife', minify: true, platform: 'browser', write: false,
});
const { _note, ...sample } = JSON.parse(readFileSync(dir + '../../tests/fixtures/sample_budget_input.json', 'utf8'));
const html = readFileSync(dir + 'index.src.html', 'utf8')
  .replace('/*ENGINE*/', () => r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'))
  .replace('/*SAMPLE*/', () => JSON.stringify(sample));
writeFileSync(dir + 'index.html', html);
console.log('built', html.length);
