/**
 * Ortak entegrasyon katmanı (ADR-003): şifreleme, kayıt defteri, bağlantı + sağlık, iş kuyruğu.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createDb, migrate, type Db } from '../src/db.js';
import { coz, maskele, sifrele } from '../src/entegrasyon/sifreleme.js';
import { al, kaydet, katalog } from '../src/entegrasyon/kayit.js';
import { BOZUK_ESIGI, baglantiGetir, baglantiOlustur, cagir, kimlikBilgisi, kimlikOzeti, saglik } from '../src/entegrasyon/baglanti.js';
import { bekleme, calistir, isEkle, isleyiciKaydet, yenidenKuyruga } from '../src/entegrasyon/isler.js';
import { IntegrationError } from '../src/entegrasyon/hata.js';

const ADMIN = process.env.DATABASE_ADMIN_URL ?? 'postgres://gina:gina@localhost/gina';
const DBNAME = `gina_ent_${process.pid}`;
let db: Db;
let otel: string;

beforeAll(async () => {
  const a = new pg.Client(ADMIN); await a.connect(); await a.query(`create database ${DBNAME}`); await a.end();
  db = createDb(ADMIN.replace(/\/[^/]+$/, `/${DBNAME}`));
  await migrate(db);
  otel = (await db.query(`insert into otel (ad, oda_sayisi, raporlama_pb) values ('Ent Test', 10, 'EUR') returning id`)).rows[0].id;
  kaydet({ alan: 'odeme', saglayici: 'testpay', ad: 'Test Pay', kimlikAlanlari: ['apiKey', 'secretKey'], sandboxVar: true, veriKonumu: 'TR' }, () => ({ ad: 'testpay' }));
});
afterAll(async () => {
  await db?.end();
  const a = new pg.Client(ADMIN); await a.connect(); await a.query(`drop database if exists ${DBNAME}`); await a.end();
});

describe('şifreleme', () => {
  it('şifrele → çöz; şifreli metin anahtarı içermez; her seferinde farklı', () => {
    const k = { apiKey: 'sk_live_1234567890abcdef', secretKey: 'gizli-deger' };
    const s1 = sifrele(k), s2 = sifrele(k);
    expect(s1).not.toBe(s2);
    expect(s1).not.toContain('sk_live');
    expect(s1.startsWith('v1:')).toBe(true);
    expect(coz(s1)).toEqual(k);
  });
  it('değiştirilmiş şifreli metin reddedilir (bütünlük)', () => {
    const s = sifrele({ a: 'b' }).split(':');
    s[3] = Buffer.from('bozuk').toString('base64');
    expect(() => coz(s.join(':'))).toThrow();
  });
  it('maskele', () => expect(maskele('sk_live_1234567890abcdef')).toBe('sk_l…cdef'));
});

describe('kayıt defteri', () => {
  it('HotelRunner hiçbir alanda kaydedilemez', () => {
    expect(() => kaydet({ alan: 'pms', saglayici: 'HotelRunner', ad: 'x', kimlikAlanlari: [], sandboxVar: false, veriKonumu: 'TR' }, () => ({}))).toThrow(/yazılmaz/);
  });
  it('alan + sağlayıcı ile adaptör üretir, katalogda görünür', () => {
    expect(al<{ ad: string }>('odeme', 'TestPay').ad).toBe('testpay');
    expect(katalog().some((k) => k.saglayici === 'testpay' && k.alan === 'odeme')).toBe(true);
    expect(() => al('odeme', 'yok')).toThrow(/Kayıtlı adaptör yok/);
  });
});

describe('bağlantı ve sağlık', () => {
  let id: string;
  it('eksik kimlik bilgisiyle bağlantı açılmaz', async () => {
    await expect(baglantiOlustur(db, { otelId: otel, alan: 'odeme', saglayici: 'testpay', ad: 'iyzico test', kimlik: { apiKey: 'x' } })).rejects.toThrow(/secretKey/);
  });
  it('kimlik bilgisi şifreli yazılır, yalnızca maskeli özet gösterilir', async () => {
    id = await baglantiOlustur(db, { otelId: otel, alan: 'odeme', saglayici: 'TestPay', ad: 'iyzico test', sandbox: true, kimlik: { apiKey: 'sandbox-key-123456', secretKey: 'sandbox-secret-987654' } });
    const ham = (await db.query('select kimlik_bilgisi_sifreli from entegrasyon_baglantisi where id = $1', [id])).rows[0].kimlik_bilgisi_sifreli;
    expect(ham).not.toContain('sandbox-key');
    expect(await kimlikBilgisi(db, id)).toEqual({ apiKey: 'sandbox-key-123456', secretKey: 'sandbox-secret-987654' });
    expect(await kimlikOzeti(db, id)).toEqual({ apiKey: 'sand…3456', secretKey: 'sand…7654' });
    expect((await baglantiGetir(db, id)).saglayici).toBe('testpay');
  });
  it('çağrı kaydı: süre ve sonuç yazılır, yük yazılmaz', async () => {
    expect(await cagir(db, { id, otel_id: otel, alan: 'odeme' }, 'createCheckout', async () => 'tamam')).toBe('tamam');
    const k = (await db.query('select * from entegrasyon_cagri_kaydi where baglanti_id = $1', [id])).rows[0];
    expect(k).toMatchObject({ islem: 'createCheckout', basarili: true, hata_turu: null });
    expect(Object.keys(k)).not.toContain('yuk');
  });
  it(`${BOZUK_ESIGI} ardışık geçici hata → bağlantı "bozuk" + uyarı; başarılı çağrı düzeltir`, async () => {
    for (let i = 0; i < BOZUK_ESIGI; i++)
      await expect(cagir(db, { id, otel_id: otel, alan: 'odeme' }, 'getPayment', async () => { throw new Error('ECONNRESET'); })).rejects.toThrow();
    let b = (await db.query('select durum, ardisik_hata from entegrasyon_baglantisi where id = $1', [id])).rows[0];
    expect(b).toEqual({ durum: 'bozuk', ardisik_hata: BOZUK_ESIGI });
    expect((await db.query(`select count(*)::int n from uyari where kural_kodu = 'ENT-BOZUK'`)).rows[0].n).toBe(1);
    await cagir(db, { id, otel_id: otel, alan: 'odeme' }, 'getPayment', async () => 1);
    b = (await db.query('select durum, ardisik_hata from entegrasyon_baglantisi where id = $1', [id])).rows[0];
    expect(b).toEqual({ durum: 'aktif', ardisik_hata: 0 });
  });
  it('kimlik hatası (auth) tek seferde "bozuk" yapar', async () => {
    await expect(cagir(db, { id, otel_id: otel, alan: 'odeme' }, 'x', async () => { throw new IntegrationError('auth', 'anahtar geçersiz'); })).rejects.toThrow();
    expect((await db.query('select durum from entegrasyon_baglantisi where id = $1', [id])).rows[0].durum).toBe('bozuk');
  });
  it('sağlık özeti otel bazında', async () => {
    const s = await saglik(db, otel);
    expect(s.find((x) => x.id === id)).toMatchObject({ alan: 'odeme', durum: 'bozuk', sandbox: true });
  });
});

describe('iş kuyruğu', () => {
  const calisan: string[] = [];
  beforeAll(() => {
    isleyiciKaydet('test.basarili', async (is) => { calisan.push(is.yuk.ad); });
    isleyiciKaydet('test.gecici', async () => { throw new IntegrationError('transient', 'zaman aşımı'); });
    isleyiciKaydet('test.kalici', async () => { throw new IntegrationError('permanent', 'geçersiz veri'); });
    isleyiciKaydet('test.yavas', async () => { await new Promise((r) => setTimeout(r, 150)); calisan.push('yavas'); });
  });

  it('aynı tekil anahtarla ikinci iş eklenmez', async () => {
    expect(await isEkle(db, { tur: 'test.basarili', tekilAnahtar: 't:1', otelId: otel, yuk: { ad: 'bir' } })).not.toBeNull();
    expect(await isEkle(db, { tur: 'test.basarili', tekilAnahtar: 't:1', otelId: otel, yuk: { ad: 'iki' } })).toBeNull();
    expect(await calistir(db)).toMatchObject({ tamam: 1 });
    expect(calisan).toEqual(['bir']);
  });

  it('geçici hata: bekleyerek yeniden dener, üst sınırda başarısız + uyarı', async () => {
    await isEkle(db, { tur: 'test.gecici', tekilAnahtar: 't:2', otelId: otel, enFazlaDeneme: 2 });
    expect(await calistir(db)).toMatchObject({ tekrar: 1 });
    let r = (await db.query(`select durum, deneme, son_hata_turu, sonraki_deneme > now() as ileride from entegrasyon_isi where tekil_anahtar = 't:2'`)).rows[0];
    expect(r).toEqual({ durum: 'bekliyor', deneme: 1, son_hata_turu: 'transient', ileride: true });
    await db.query(`update entegrasyon_isi set sonraki_deneme = now() where tekil_anahtar = 't:2'`);
    expect(await calistir(db)).toMatchObject({ basarisiz: 1 });
    r = (await db.query(`select durum, deneme from entegrasyon_isi where tekil_anahtar = 't:2'`)).rows[0];
    expect(r).toEqual({ durum: 'basarisiz', deneme: 2 });
    expect((await db.query(`select count(*)::int n from uyari where kural_kodu = 'ENT-IS-BASARISIZ'`)).rows[0].n).toBe(1);
  });

  it('kalıcı hata yeniden denenmez; elle yeniden kuyruğa alınabilir', async () => {
    const id = (await isEkle(db, { tur: 'test.kalici', tekilAnahtar: 't:3', otelId: otel }))!;
    expect(await calistir(db)).toMatchObject({ basarisiz: 1, tekrar: 0 });
    await yenidenKuyruga(db, id);
    expect((await db.query('select durum, deneme from entegrasyon_isi where id = $1', [id])).rows[0]).toEqual({ durum: 'bekliyor', deneme: 0 });
    await db.query(`update entegrasyon_isi set durum = 'iptal' where id = $1`, [id]);
  });

  it('işleyicisi olmayan iş başarısız olur (sessizce kaybolmaz)', async () => {
    await isEkle(db, { tur: 'test.bilinmeyen', tekilAnahtar: 't:4', otelId: otel });
    expect(await calistir(db)).toMatchObject({ basarisiz: 1 });
    expect((await db.query(`select son_hata_turu from entegrasyon_isi where tekil_anahtar = 't:4'`)).rows[0].son_hata_turu).toBe('not_supported');
  });

  it('iki worker aynı anda çalışınca bir iş yalnızca bir kez çalışır', async () => {
    calisan.length = 0;
    for (let i = 0; i < 6; i++) await isEkle(db, { tur: 'test.yavas', tekilAnahtar: `t:yavas:${i}`, otelId: otel });
    const [a, b] = await Promise.all([calistir(db, 3), calistir(db, 3)]);
    expect(a.tamam + b.tamam).toBe(6);
    expect(calisan.length).toBe(6);
    expect((await db.query(`select count(*)::int n from entegrasyon_isi where tur = 'test.yavas' and deneme = 1 and durum = 'tamam'`)).rows[0].n).toBe(6);
  });

  it('bekleme: üstel artar, tavanı aşmaz, rate_limited sağlayıcının süresini kullanır', () => {
    const sabit = () => 0.5;
    expect(bekleme(1, undefined, sabit)).toBe(30);
    expect(bekleme(3, undefined, sabit)).toBe(120);
    expect(bekleme(20, undefined, sabit)).toBe(3600);
    expect(bekleme(1, new IntegrationError('rate_limited', 'yavaş', 42))).toBe(42);
  });
});
