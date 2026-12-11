/** Test yardımcıları: geçici veritabanı ve uçtan uca giriş (şifre + doğrulama uygulaması kodu). */
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { createDb, migrate, type Db } from '../src/db.js';
import { kullaniciOlustur } from '../src/moduller/kimlik/depo.js';
import { totp } from '../src/moduller/kimlik/kripto.js';

const ADMIN = process.env.DATABASE_ADMIN_URL ?? 'postgres://gina:gina@localhost/gina';

export async function geciciDb(ad: string): Promise<{ db: Db; kapat: () => Promise<void> }> {
  const dbAd = `gina_test_${ad}_${process.pid}`;
  const a = new pg.Client(ADMIN); await a.connect(); await a.query(`drop database if exists ${dbAd}`); await a.query(`create database ${dbAd}`); await a.end();
  const db = createDb(ADMIN.replace(/\/[^/]+$/, `/${dbAd}`));
  await migrate(db);
  return {
    db,
    kapat: async () => {
      await db.end();
      const b = new pg.Client(ADMIN); await b.connect(); await b.query(`drop database if exists ${dbAd}`); await b.end();
    },
  };
}

export interface TestKullanici { token: string; secret: string; email: string; password: string; recoveryCodes: string[] }

/** Kurulum belirteciyle 2FA'yı kurar ve tam oturum açar */
export async function ikiAdimKur(app: FastifyInstance, setupToken: string) {
  const s = await app.inject({ method: 'POST', url: '/v1/auth/mfa/setup', payload: { setup_token: setupToken } });
  if (s.statusCode !== 200) throw new Error(`setup ${s.statusCode} ${s.body}`);
  const secret = s.json().secret as string;
  const a = await app.inject({ method: 'POST', url: '/v1/auth/mfa/activate', payload: { setup_token: setupToken, code: totp(secret) } });
  if (a.statusCode !== 200) throw new Error(`activate ${a.statusCode} ${a.body}`);
  return { token: a.json().token as string, secret, recoveryCodes: a.json().recovery_codes as string[] };
}

/** Kullanıcıyı oluşturur (yoksa), şifreyle girer, 2FA kurar → tam belirteç */
export async function yeniKullaniciGiris(app: FastifyInstance, db: Db, k: { email: string; name: string; password?: string; admin?: boolean }): Promise<TestKullanici> {
  const password = k.password ?? 'cok-gizli-sifre-123';
  await kullaniciOlustur(db, { ePosta: k.email, ad: k.name, sifre: password, yonetici: k.admin });
  const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: k.email, password } });
  if (l.json().status !== 'mfa_setup_required') throw new Error(`login ${l.body}`);
  return { ...(await ikiAdimKur(app, l.json().setup_token)), email: k.email, password };
}

/** Daveti kabul edip 2FA kurar */
export async function davetleGiris(app: FastifyInstance, inviteToken: string, email: string, password = 'davetli-sifre-123'): Promise<TestKullanici> {
  const r = await app.inject({ method: 'POST', url: '/v1/auth/accept-invite', payload: { invite_token: inviteToken, password } });
  if (r.statusCode !== 200) throw new Error(`accept ${r.statusCode} ${r.body}`);
  return { ...(await ikiAdimKur(app, r.json().setup_token)), email, password };
}

export const yetki = (t: string) => ({ authorization: `Bearer ${t}` });
