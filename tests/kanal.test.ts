/**
 * Kanal yöneticisi ortak katmanı — sahte kanal yöneticisiyle uçtan uca (ADR-002).
 * Gerçek adaptörler (Channex vb.) aynı senaryoları geçmek zorundadır.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createDb, migrate, tx, type Db } from '../src/db.js';
import { sahteAdaptor, sahteWebhook, type SahteDurum } from '../src/moduller/kanal/adaptorler/sahte.js';
import { baglantiGetir, cekVeIsle, gelenIsle, webhookAl, type Baglanti } from '../src/moduller/kanal/alim.js';
import { araliklaraBirlestir, ariGonder, tamSenkronIsaretle } from '../src/moduller/kanal/ari.js';
import { adaptorKaydet } from '../src/moduller/kanal/kayit.js';
import { buildApp } from '../src/api/app.js';
import { fiyatKirli } from '../src/moduller/pms/rezervasyon.js';
import { AdapterError, type BookingEvent } from '../src/moduller/kanal/tipler.js';

const ADMIN = process.env.DATABASE_ADMIN_URL ?? 'postgres://gina:gina@localhost/gina';
const DBNAME = `gina_kanal_${process.pid}`;
let db: Db;

// 3 Deluxe oda, 2 kanal bağlantısı (iki ayrı kanal yöneticisi gibi)
let otel: string, deluxe: string, bar: string, b1: Baglanti, b2: Baglanti;
const s1: SahteDurum = { roomTypes: [{ id: 'RT-DLX', name: 'Deluxe' }], ratePlans: [{ id: 'RP-BAR', name: 'BAR', roomTypeId: 'RT-DLX' }], pushes: [], queue: [], acked: [] };
const s2: SahteDurum = { roomTypes: [{ id: 'X1', name: 'Deluxe' }], ratePlans: [], pushes: [], queue: [], acked: [] };
const a1 = sahteAdaptor(s1);
const a2 = sahteAdaptor(s2, { rates: false, restrictions: [] });

const rez = (over: Partial<BookingEvent> = {}): BookingEvent => ({
  externalId: 'BK-1', revision: 1, status: 'new', channel: 'booking.com', arrival: '2027-07-10', departure: '2027-07-13',
  currency: 'EUR', total: '600.00', taxIncluded: false, commission: '108.00', bookedAt: '2027-03-01T10:00:00Z',
  rooms: [{ remoteRoomTypeId: 'RT-DLX', remoteRatePlanId: 'RP-BAR', adults: 2, children: 0 }],
  guest: { name: 'Test Misafir' }, payment: { collectedBy: 'ota' }, ...over,
});

async function q(sql: string, p: unknown[] = []) { return tx(db, [otel], (c) => c.query(sql, p)); }
const musait = async (gun: string) => (await q('select musait_oda($1, $2) n', [deluxe, gun])).rows[0].n;

beforeAll(async () => {
  const a = new pg.Client(ADMIN); await a.connect(); await a.query(`create database ${DBNAME}`); await a.end();
  db = createDb(ADMIN.replace(/\/[^/]+$/, `/${DBNAME}`));
  await migrate(db);
  otel = (await db.query(`insert into otel (ad, oda_sayisi, raporlama_pb) values ('Kanal Test', 3, 'EUR') returning id`)).rows[0].id;
  const ids: string[] = [];
  await tx(db, [otel], async (c) => {
    deluxe = (await c.query(`insert into oda_tipi (otel_id, kod, ad) values ($1, 'DLX', 'Deluxe') returning id`, [otel])).rows[0].id;
    for (const no of ['101', '102', '103']) await c.query(`insert into oda (otel_id, oda_tipi_id, no) values ($1,$2,$3)`, [otel, deluxe, no]);
    bar = (await c.query(`insert into fiyat_plani (otel_id, oda_tipi_id, kod, ad, para_birimi) values ($1,$2,'BAR','Esnek','EUR') returning id`, [otel, deluxe])).rows[0].id;
    for (const [s, ad] of [['sahte', 'Kanal A'], ['sahte', 'Kanal B']]) ids.push((await c.query(`insert into entegrasyon_baglantisi (otel_id, alan, saglayici, ad) values ($1,'kanal_yoneticisi',$2,$3) returning id`, [otel, s, ad])).rows[0].id);
    await c.query(`insert into kanal_eslestirme values ($1,$2,'oda_tipi',$3,'RT-DLX'), ($1,$2,'fiyat_plani',$4,'RP-BAR'), ($5,$2,'oda_tipi',$3,'X1')`, [ids[0], otel, deluxe, bar, ids[1]]);
  });
  b1 = await baglantiGetir(db, ids[0]); b2 = await baglantiGetir(db, ids[1]);
});
afterAll(async () => {
  await db?.end();
  const a = new pg.Client(ADMIN); await a.connect(); await a.query(`drop database if exists ${DBNAME}`); await a.end();
});

describe('kayıt defteri', () => {
  it('HotelRunner adaptörü kaydedilemez (karar)', () => {
    expect(() => adaptorKaydet('HotelRunner', () => a1)).toThrow(/yazılmaz/);
  });
  it('veritabanı da HotelRunner bağlantısını reddeder', async () => {
    await expect(q(`insert into entegrasyon_baglantisi (otel_id, alan, saglayici, ad) values ($1,'pms','HotelRunner','x')`, [otel])).rejects.toThrow();
  });
});

describe('gelen rezervasyon', () => {
  it('imzasız webhook reddedilir', async () => {
    const { body } = sahteWebhook('e0', rez());
    await expect(webhookAl(db, a1, b1, body, { 'x-signature': 'beef' })).rejects.toThrow(/imza/);
  });

  it('yeni rezervasyon: deftere yazılır, geceye bölünür, müsaitlik düşer, iki kanala da gönderilir', async () => {
    const w = sahteWebhook('e1', rez());
    expect(await webhookAl(db, a1, b1, w.body, w.headers)).toBe(1);
    expect(await gelenIsle(db, b1, a1)).toEqual({ islendi: 1, yok_sayildi: 0, hata: 0 });
    const r = (await q(`select durum, kanal, odeme_durumu, fazla_satis from rezervasyon where dis_kimlik = 'BK-1'`)).rows[0];
    expect(r).toMatchObject({ durum: 'onayli', kanal: 'booking.com', odeme_durumu: 'ota_tahsil_etti', fazla_satis: false });
    const g = (await q(`select gece::text, brut_tutar, net_tutar, bolme_yontemi from gece_geliri order by gece`)).rows;
    expect(g.map((x) => [x.gece, x.brut_tutar])).toEqual([['2027-07-10', 200], ['2027-07-11', 200], ['2027-07-12', 200]]);
    expect(g[0]).toMatchObject({ net_tutar: 200, bolme_yontemi: 'esit_bolme' });
    expect(await musait('2027-07-11')).toBe(2);
    expect(s1.acked).toContain('e1');

    await ariGonder(db, a1, b1);
    await ariGonder(db, a2, b2);
    expect(s1.pushes.at(-1)).toEqual([{ remoteRoomTypeId: 'RT-DLX', availability: 2, dateFrom: '2027-07-10', dateTo: '2027-07-12' }]);
    expect(s2.pushes.at(-1)).toEqual([{ remoteRoomTypeId: 'X1', availability: 2, dateFrom: '2027-07-10', dateTo: '2027-07-12' }]);
  });

  it('aynı olay iki kez gelirse tek kayıt kalır', async () => {
    const w = sahteWebhook('e1', rez());
    expect(await webhookAl(db, a1, b1, w.body, w.headers)).toBe(0);
    expect((await q(`select count(*)::int n from rezervasyon`)).rows[0].n).toBe(1);
  });

  it('değişiklik: tarihler kayar, eski ve yeni günlerin müsaitliği güncellenir; eski revizyon yok sayılır', async () => {
    const w = sahteWebhook('e2', rez({ revision: 3, status: 'modified', arrival: '2027-07-11', departure: '2027-07-14',
      rooms: [{ remoteRoomTypeId: 'RT-DLX', remoteRatePlanId: 'RP-BAR', adults: 2, children: 0,
        nightly: [{ date: '2027-07-11', amount: '180.00' }, { date: '2027-07-12', amount: '200.00' }, { date: '2027-07-13', amount: '220.00' }] }] }));
    await webhookAl(db, a1, b1, w.body, w.headers);
    const eski = sahteWebhook('e-eski', rez({ revision: 2, status: 'modified' }));
    await webhookAl(db, a1, b1, eski.body, eski.headers);
    expect(await gelenIsle(db, b1, a1)).toEqual({ islendi: 1, yok_sayildi: 1, hata: 0 });
    const g = (await q(`select gece::text, brut_tutar, bolme_yontemi from gece_geliri order by gece`)).rows;
    expect(g.map((x) => [x.gece, x.brut_tutar])).toEqual([['2027-07-11', 180], ['2027-07-12', 200], ['2027-07-13', 220]]);
    expect(g[0].bolme_yontemi).toBe('kaynak_gecelik');
    expect(await musait('2027-07-10')).toBe(3);
    await ariGonder(db, a1, b1);
    expect(s1.pushes.at(-1)).toEqual([
      { remoteRoomTypeId: 'RT-DLX', availability: 3, dateFrom: '2027-07-10', dateTo: '2027-07-10' },
      { remoteRoomTypeId: 'RT-DLX', availability: 2, dateFrom: '2027-07-11', dateTo: '2027-07-13' },
    ]);
  });

  it('eşleşmemiş oda tipi: rezervasyon kaybolmaz, uyarı açılır', async () => {
    const w = sahteWebhook('e3', rez({ externalId: 'BK-2', rooms: [{ remoteRoomTypeId: 'BILINMEYEN', adults: 1, children: 0 }] }));
    await webhookAl(db, a1, b1, w.body, w.headers);
    await gelenIsle(db, b1, a1);
    expect((await q(`select eslesmemis from rezervasyon where dis_kimlik = 'BK-2'`)).rows[0].eslesmemis).toBe(true);
    expect((await q(`select count(*)::int n from uyari where kural_kodu = 'KNL-ESLESMEMIS'`)).rows[0].n).toBe(1);
  });

  it('fazla satış: kabul edilir, işaretlenir, tüm kanallara 0 gider (sorguyla gelen rezervasyonlar)', async () => {
    for (let i = 0; i < 3; i++) s1.queue.push({ externalEventId: `p${i}`, booking: rez({ externalId: `OB-${i}`, arrival: '2027-08-01', departure: '2027-08-02', total: '150.00' }) });
    expect(await cekVeIsle(db, a1, b1)).toEqual({ islendi: 3, yok_sayildi: 0, hata: 0 });
    s2.queue.push({ externalEventId: 'x1', booking: rez({ externalId: 'EX-1', channel: 'expedia', arrival: '2027-08-01', departure: '2027-08-02',
      total: '150.00', rooms: [{ remoteRoomTypeId: 'X1', adults: 2, children: 0 }] }) });
    await cekVeIsle(db, a2, b2);
    expect((await q(`select fazla_satis from rezervasyon where dis_kimlik = 'EX-1'`)).rows[0].fazla_satis).toBe(true);
    expect((await q(`select oncelik from uyari where kural_kodu = 'KNL-FAZLA-SATIS'`)).rows[0].oncelik).toBe('yuksek');
    await ariGonder(db, a1, b1);
    expect(s1.pushes.at(-1)).toEqual([{ remoteRoomTypeId: 'RT-DLX', availability: 0, dateFrom: '2027-08-01', dateTo: '2027-08-01' }]);
  });

  it('iptal: gelirden düşer ama silinmez, müsaitlik geri gelir', async () => {
    const w = sahteWebhook('e4', rez({ revision: 9, status: 'cancelled', arrival: '2027-07-11', departure: '2027-07-14', cancelledAt: '2027-04-01T00:00:00Z' }));
    await webhookAl(db, a1, b1, w.body, w.headers);
    await gelenIsle(db, b1, a1);
    expect((await q(`select durum, iptal_tarihi is not null as t from rezervasyon where dis_kimlik = 'BK-1'`)).rows[0]).toEqual({ durum: 'iptal', t: true });
    expect((await q(`select bool_or(sayilir) s from gece_geliri g join rezervasyon_odasi ro on ro.id = g.rezervasyon_odasi_id join rezervasyon r on r.id = ro.rezervasyon_id where r.dis_kimlik = 'BK-1'`)).rows[0].s).toBe(false);
    expect(await musait('2027-07-12')).toBe(3);
  });
});

describe('fiyat ve kısıt gönderimi', () => {
  it('ardışık aynı günler birleşir, sağlayıcının gün sınırına göre bölünür', () => {
    const s = Array.from({ length: 5 }, (_, i) => ({ remoteRoomTypeId: 'A', availability: 1, gun: `2027-01-0${i + 1}` }));
    expect(araliklaraBirlestir(s, 3).map((u) => [u.dateFrom, u.dateTo])).toEqual([['2027-01-01', '2027-01-03'], ['2027-01-04', '2027-01-05']]);
  });

  it('fiyat + kısıtlar yalnızca destekleyen kanala gider', async () => {
    await ariGonder(db, a1, b1); await ariGonder(db, a2, b2); // önceki testlerden kalan müsaitlik
    s1.pushes.length = 0; s2.pushes.length = 0;
    await tx(db, [otel], async (c) => {
      for (const gun of ['2027-09-01', '2027-09-02', '2027-09-03'])
        await c.query(`insert into gunluk_fiyat (otel_id, fiyat_plani_id, gun, fiyat, min_konaklama, giris_kapali) values ($1,$2,$3,$4,2,$5)`,
          [otel, bar, gun, gun === '2027-09-03' ? 190 : 175, gun === '2027-09-01']);
      await fiyatKirli(c, otel, bar, ['2027-09-01', '2027-09-02', '2027-09-03']);
    });
    await ariGonder(db, a1, b1);
    await ariGonder(db, a2, b2);
    const base = { remoteRoomTypeId: 'RT-DLX', remoteRatePlanId: 'RP-BAR', currency: 'EUR', minStay: 2, closedToDeparture: false, stopSell: false };
    expect(s1.pushes[0]).toEqual([
      { ...base, rate: '175.00', closedToArrival: true, dateFrom: '2027-09-01', dateTo: '2027-09-01' },
      { ...base, rate: '175.00', closedToArrival: false, dateFrom: '2027-09-02', dateTo: '2027-09-02' },
      { ...base, rate: '190.00', closedToArrival: false, dateFrom: '2027-09-03', dateTo: '2027-09-03' },
    ]);
    expect(s2.pushes).toEqual([]); // B fiyat planı eşleşmemiş ve fiyat desteklemiyor
  });

  it('vergi dahil fiyat isteyen kanal: oran yoksa gönderilmez ve uyarı açılır, oran girilince çarpılır', async () => {
    const vd = sahteAdaptor(s1, { ratesTaxIncluded: true });
    await tx(db, [otel], (c) => fiyatKirli(c, otel, bar, ['2027-09-02']));
    await expect(ariGonder(db, vd, b1)).rejects.toThrow(/vergi/);
    expect((await q(`select count(*)::int n from uyari where kural_kodu = 'KNL-GONDERIM'`)).rows[0].n).toBe(1);
    await db.query(`update otel set kdv_orani = 0.10, konaklama_vergisi_orani = 0.02 where id = $1`, [otel]);
    s1.pushes.length = 0;
    await ariGonder(db, vd, b1);
    expect(s1.pushes[0][0].rate).toBe('196.00'); // 175 × 1,12
  });

  it('geçici hata: kutu silinmez, bir sonraki turda gönderilir', async () => {
    await tx(db, [otel], (c) => fiyatKirli(c, otel, bar, ['2027-09-03']));
    s1.failNext = new AdapterError('transient', 'zaman aşımı');
    await expect(ariGonder(db, a1, b1)).rejects.toThrow(/zaman aşımı/);
    expect((await q(`select deneme from kanal_giden_kutusu where baglanti_id = $1`, [b1.id])).rows[0].deneme).toBe(1);
    await ariGonder(db, a1, b1);
    expect((await q(`select count(*)::int n from kanal_giden_kutusu where baglanti_id = $1`, [b1.id])).rows[0].n).toBe(0);
  });

  it('kimlik hatası: bağlantı "bozuk" olur', async () => {
    await tx(db, [otel], (c) => fiyatKirli(c, otel, bar, ['2027-09-03']));
    s1.failNext = new AdapterError('auth', 'API anahtarı geçersiz');
    await expect(ariGonder(db, a1, b1)).rejects.toThrow();
    expect((await q(`select durum from entegrasyon_baglantisi where id = $1`, [b1.id])).rows[0].durum).toBe('bozuk');
  });

  it('tam senkron: 30 gün × (müsaitlik + fiyat), aralıklara birleşmiş hâlde gider', async () => {
    s2.pushes.length = 0;
    await tamSenkronIsaretle(db, b2, 30);
    const r = await ariGonder(db, a2, b2);
    expect(r.cagri).toBe(1);
    expect(s2.pushes[0]).toEqual([expect.objectContaining({ remoteRoomTypeId: 'X1', availability: 3 })]);
  });
});

describe('webhook adresi (HTTP)', () => {
  it('imzalı olay 200, imzasız 401, bilinmeyen bağlantı 404; olay kutuya yazılır', async () => {
    adaptorKaydet('sahte', () => a1);
    await db.query(`update entegrasyon_baglantisi set durum = 'aktif' where id = $1`, [b1.id]);
    const app = await buildApp({ db });
    const w = sahteWebhook('http-1', rez({ externalId: 'HTTP-1', arrival: '2027-10-01', departure: '2027-10-02', total: '100.00' }));
    const ok = await app.inject({ method: 'POST', url: `/v1/channel-connections/${b1.id}/webhook`, payload: w.body, headers: { ...w.headers, 'content-type': 'application/json' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ received: true, new_events: 1 });
    const bad = await app.inject({ method: 'POST', url: `/v1/channel-connections/${b1.id}/webhook`, payload: w.body, headers: { 'x-signature': '00', 'content-type': 'application/json' } });
    expect(bad.statusCode).toBe(401);
    const nf = await app.inject({ method: 'POST', url: '/v1/channel-connections/00000000-0000-0000-0000-000000000000/webhook', payload: '{}', headers: { 'content-type': 'application/json' } });
    expect(nf.statusCode).toBe(404);
    expect((await gelenIsle(db, b1, a1)).islendi).toBe(1);
    // Diğer API'lerin JSON gövdesi etkilenmemeli
    const calc = await app.inject({ method: 'GET', url: '/v1/budget-keys' });
    expect(calc.statusCode).toBe(200);
    await app.close();
  });
});
