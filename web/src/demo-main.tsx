/**
 * Demo entry: PostgreSQL (PGlite) in the browser + the real PMS modules + the same screens as the real app.
 * Assets beside the page: pglite.wasm, initdb.wasm, pgdata.txt (pglite.data, gzip + base64: the host serves no .data files).
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { PGlite } from '@electric-sql/pglite';
import { bootDemo } from './demo/boot.js';
import { MIGRATIONS } from './demo/migrations.js';
import { makeApi } from './api.js';
import { App } from './app/App.js';
import { translate, type Locale } from './i18n.js';

const status = document.getElementById('boot-status')!;
let locale: Locale = 'tr';
try { const l = localStorage.getItem('gina.locale'); if (l === 'en' || l === 'tr') locale = l; } catch { /* storage off */ }
const say = (k: string) => { status.textContent = translate(locale, k); };

async function start() {
  say('app.loading.engine');
  const b64 = await (await fetch('pgdata.txt')).text();
  const gz = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const fsBundle = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  const pg = await PGlite.create({ fsBundle, parsers: { 1700: Number, 20: Number } });
  const demo = await bootDemo(pg, MIGRATIONS, (s) => say(`app.loading.${s}`));
  demo.ctx.locale = locale;
  const api = makeApi((m, p, b) => demo.handle(m, p, b));
  const hotelName = (await pg.query<{ name: string }>('select name from hotel where id = $1', [demo.ctx.hotelId])).rows[0].name;
  document.getElementById('boot')!.remove();
  createRoot(document.getElementById('root')!).render(
    <App api={api} hotelId={demo.ctx.hotelId} hotelName={hotelName} today={demo.today} initialLocale={locale}
      demo={{ channelConnectionId: demo.ctx.channelConnectionId, reset: () => location.reload() }} />,
  );
}
start().catch((e) => { console.error(e); status.textContent = `${translate(locale, 'app.loadFailed')}: ${e?.message ?? e}`; });
