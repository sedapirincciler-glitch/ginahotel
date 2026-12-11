// Compiles the API, the worker and the admin script to dist/ (Node 22, ESM). Packages stay in node_modules.
import { build } from 'esbuild';
await build({
  entryPoints: { server: 'src/server.ts', worker: 'src/worker.ts', 'create-admin': 'scripts/create-admin.ts' },
  outdir: 'dist', bundle: true, platform: 'node', target: 'node22', format: 'esm', packages: 'external',
  sourcemap: true, logLevel: 'warning',
});
console.log('built dist/');
