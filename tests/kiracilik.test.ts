/**
 * Otel ayrımı denetimi: veritabanının kendisine bakar, gelecekte eklenen tabloları da yakalar.
 *
 *  T-1 Otel verisi tutan her tabloda otel_id vardır, boş olamaz, RLS açıktır ve kural yalnızca izinli otelleri gösterir.
 *  T-2 otel_id'si olmayan tablolar yalnızca bilinen listededir (her yeni istisna bilinçli bir karar olmalı).
 *  T-3 Bir otelin işlemi başka otelin satırını okuyamaz, yazamaz; platform düzeyi kayıtları göremez.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tx, type Db } from '../src/db.js';
import { geciciDb } from './yardimci.js';

/** otel_id'siz tablolar ve nedenleri */
const ISTISNA: Record<string, string> = {
  otel: 'otelin kendisi; RLS id üzerinden',
  hesap: 'şirket kaydı, otel verisi yok',
  kullanici: 'kişi kaydı; otellere erişim uyelik ile',
  oturum: 'kimlik modülü, otel verisi yok',
  kurtarma_kodu: 'kimlik modülü, otel verisi yok',
  davet: 'kimlik modülü, otel verisi yok',
  _goc: 'migration kaydı',
};
/** otel_id'si boş olabilen tablolar: boş satırı yalnızca sistem görür (T-3) */
const BOS_OLABILIR = new Set(['entegrasyon_baglantisi', 'entegrasyon_cagri_kaydi', 'entegrasyon_gelen_kutusu', 'entegrasyon_isi']);

let db: Db, kapat: () => Promise<void>;
beforeAll(async () => { ({ db, kapat } = await geciciDb('kiracilik')); });
afterAll(async () => { await kapat?.(); });

describe('tenant isolation audit', () => {
  it('T-1/T-2: every table either carries otel_id with RLS, or is a known exception', async () => {
    const r = await db.query(`
      select c.relname as tablo, c.relrowsecurity as rls,
        (select is_nullable from information_schema.columns i where i.table_schema='public' and i.table_name=c.relname and i.column_name='otel_id') as bos,
        coalesce((select string_agg(pg_get_expr(p.polqual, p.polrelid), ' ') from pg_policy p where p.polrelid = c.oid), '') as kural
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')`);
    const sorunlar: string[] = [];
    for (const t of r.rows) {
      if (t.bos == null) { if (!(t.tablo in ISTISNA)) sorunlar.push(`${t.tablo}: otel_id yok ve istisna listesinde değil`); continue; }
      if (!t.rls) sorunlar.push(`${t.tablo}: RLS kapalı`);
      if (!/otel_id = ANY/.test(t.kural)) sorunlar.push(`${t.tablo}: kural otel_id'ye bakmıyor`);
      if (/IS NULL/i.test(t.kural)) sorunlar.push(`${t.tablo}: kural otelsiz satırları herkese gösteriyor`);
      if (t.bos === 'YES' && !BOS_OLABILIR.has(t.tablo)) sorunlar.push(`${t.tablo}: otel_id boş olabiliyor`);
    }
    expect(r.rows.find((t) => t.tablo === 'otel')?.rls).toBe(true);
    expect(sorunlar).toEqual([]);
  });

  it('T-3: a hotel transaction cannot read or write another hotel, nor see platform-level rows', async () => {
    const a = (await db.query(`insert into otel (ad, oda_sayisi, raporlama_pb) values ('A', 10, 'EUR') returning id`)).rows[0].id;
    const b = (await db.query(`insert into otel (ad, oda_sayisi, raporlama_pb) values ('B', 10, 'EUR') returning id`)).rows[0].id;
    await db.query(`insert into oda_tipi (otel_id, kod, ad) values ($1, 'DBL', 'Çift')`, [a]);
    await db.query(`insert into entegrasyon_baglantisi (otel_id, alan, saglayici, ad) values (null, 'kanal_yoneticisi', 'sahte', 'Platform hesabı')`);
    await db.query(`insert into entegrasyon_baglantisi (otel_id, alan, saglayici, ad) values ($1, 'kanal_yoneticisi', 'sahte', 'A bağlantısı')`, [a]);

    const gorunen = await tx(db, [b], async (c) => ({
      odaTipi: (await c.query('select count(*)::int n from oda_tipi')).rows[0].n,
      baglanti: (await c.query('select ad from entegrasyon_baglantisi')).rows.map((x) => x.ad),
      otel: (await c.query('select ad from otel')).rows.map((x) => x.ad),
    }));
    expect(gorunen).toEqual({ odaTipi: 0, baglanti: [], otel: ['B'] });

    // başka otelin satırını güncelleyemez (0 satır), başka otel adına yazamaz (RLS hatası)
    const g = await tx(db, [b], (c) => c.query(`update otel set ad = 'ele geçirildi' where id = $1`, [a]));
    expect(g.rowCount).toBe(0);
    await expect(tx(db, [b], (c) => c.query(`insert into entegrasyon_baglantisi (otel_id, alan, saglayici, ad) values ($1, 'odeme', 'sahte', 'x')`, [a]))).rejects.toThrow(/row-level security/);
    await expect(tx(db, [b], (c) => c.query(`insert into entegrasyon_baglantisi (otel_id, alan, saglayici, ad) values (null, 'odeme', 'sahte', 'x')`))).rejects.toThrow(/row-level security/);

    // sistem (tx dışı) platform kaydını görür
    expect((await db.query(`select count(*)::int n from entegrasyon_baglantisi where otel_id is null`)).rows[0].n).toBe(1);
  });

  it('T-3: empty permission list sees nothing at all', async () => {
    const n = await tx(db, [], async (c) => (await c.query(`select (select count(*) from otel) + (select count(*) from entegrasyon_baglantisi) + (select count(*) from uyelik) as n`)).rows[0].n);
    expect(Number(n)).toBe(0);
  });
});
