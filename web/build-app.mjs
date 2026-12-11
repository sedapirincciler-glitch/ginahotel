// Builds the real app into web/dist-app (served by the API at /). No demo code, no PGlite.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./', import.meta.url));
const out = root + 'dist-app/';
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [root + 'src/main.tsx'], bundle: true, format: 'esm', target: 'es2022', outfile: out + 'app.js', minify: true,
  jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning', legalComments: 'none', metafile: false,
});
copyFileSync(root + 'src/styles.css', out + 'app.css');
copyFileSync(root + 'src/index.app.html', out + 'index.html');
console.log('built', out);
