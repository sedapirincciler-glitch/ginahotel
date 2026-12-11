// Builds the browser demo into web/dist-demo: one page + app.js + app.css + PGlite assets.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./', import.meta.url));
const out = root + 'dist-demo/';
mkdirSync(out, { recursive: true });
const shim = (p) => root + 'src/demo/shims/' + p;
const stub = { name: 'node-stub', setup(b) {
  b.onResolve({ filter: /^(node:)?crypto$/ }, () => ({ path: shim('crypto.ts') }));
  b.onResolve({ filter: /^pg$/ }, () => ({ path: shim('pg.ts') }));
  b.onResolve({ filter: /^(node:)?(fs|util|path)$/ }, () => ({ path: shim('node-misc.ts') }));
  b.onResolve({ filter: /^(node:)?(module|url|os|stream|fs\/promises)$/ }, (a) => ({ path: a.path, namespace: 'empty' }));
  b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'export default {}; export const createRequire = () => () => ({}); export const fileURLToPath = (u) => u;', loader: 'js' }));
} };
await build({
  entryPoints: [root + 'src/demo-main.tsx'], bundle: true, format: 'esm', target: 'es2022', outfile: out + 'app.js', minify: true,
  loader: { '.sql': 'text' }, plugins: [stub], inject: [shim('globals.ts')], define: { 'process.env.NODE_ENV': '"production"' },
  jsx: 'automatic', logLevel: 'warning', legalComments: 'none',
});
const pgl = root + '../node_modules/@electric-sql/pglite/dist/';
copyFileSync(pgl + 'pglite.wasm', out + 'pglite.wasm');
copyFileSync(pgl + 'initdb.wasm', out + 'initdb.wasm');
writeFileSync(out + 'pgdata.txt', gzipSync(readFileSync(pgl + 'pglite.data'), { level: 9 }).toString('base64'));
copyFileSync(root + 'src/styles.css', out + 'app.css');
copyFileSync(root + 'src/index.html', out + 'index.html');
console.log('built', out);
