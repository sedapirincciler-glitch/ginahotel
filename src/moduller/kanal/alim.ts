/**
 * Kanal yöneticisinden gelen rezervasyonlar (ADR-002 kural 1, 2, 3, 6).
 *  1) Ham olay önce gelen kutusuna yazılır (tekil) → kaybolmaz.
 *  2) İşleme: eşleştirme, sürüm kontrolü, deftere yazım, fazla satış kontrolü.
 */
import { tx, type Db, type Tx } from '../../db.js';
import { eksiMusaitlik, rezervasyonYaz, uyariAc, type RezervasyonDurumu } from '../pms/rezervasyon.js';
import type { AdapterContext, BookingEvent, ChannelManagerAdapter, VerifiedEvent } from './tipler.js';

export interface Baglanti { id: string; otel_id: string; alan?: string; saglayici: string; ayarlar: Record<string, unknown>; son_imlec: string | null }

export async function baglantiGetir(db: Db, id: string): Promise<Baglanti> {
  const r = await db.query(`select id, otel_id, alan, saglayici, ayarlar, son_imlec from entegrasyon_baglantisi where id = $1 and alan in ('kanal_yoneticisi', 'pms')`, [id]);
  if (!r.rowCount) throw new Error('Kanal bağlantısı bulunamadı');
  return r.rows[0];
}

export function baglam(b: Baglanti, anahtar: string): AdapterContext {
  return { connectionId: b.id, hotelId: b.otel_id, settings: b.ayarlar, idempotencyKey: anahtar };
}

export async function gelenKaydet(db: Db, b: Baglanti, olaylar: VerifiedEvent[]): Promise<number> {
  return tx(db, [b.otel_id], async (c) => {
    let yeni = 0;
    for (const o of olaylar) {
      const r = await c.query(
        `insert into entegrasyon_gelen_kutusu (baglanti_id, otel_id, dis_olay_id, yuk, olay_turu) values ($1,$2,$3,$4,'rezervasyon') on conflict do nothing`,
        [b.id, b.otel_id, o.externalEventId, o.booking]);
      yeni += r.rowCount ?? 0;
    }
    return yeni;
  });
}

/** Webhook: imzayı adaptör doğrular, olay kutuya yazılır. İşleme ayrıca (worker) yapılır. */
export async function webhookAl(db: Db, adapter: ChannelManagerAdapter, b: Baglanti, rawBody: Buffer, headers: Record<string, string>) {
  if (!adapter.parseWebhook) throw new Error(`${adapter.provider} webhook desteklemiyor`);
  const olaylar = adapter.parseWebhook(baglam(b, `webhook:${Date.now()}`), rawBody, headers);
  return gelenKaydet(db, b, olaylar);
}

const DURUM: Record<BookingEvent['status'], RezervasyonDurumu> = { new: 'onayli', modified: 'onayli', cancelled: 'iptal' };

async function esle(c: Tx, baglantiId: string, tur: 'oda_tipi' | 'fiyat_plani', disId?: string): Promise<string | null> {
  if (!disId) return null;
  const r = await c.query('select ic_id from kanal_eslestirme where baglanti_id = $1 and tur = $2 and dis_id = $3', [baglantiId, tur, disId]);
  return r.rows[0]?.ic_id ?? null;
}

async function olayIsle(c: Tx, b: Baglanti, olayId: string, bk: BookingEvent): Promise<'islendi' | 'yok_sayildi'> {
  const onceki = (await c.query('select id, dis_surum from rezervasyon where baglanti_id = $1 and dis_kimlik = $2', [b.id, bk.externalId])).rows[0];
  if (onceki && onceki.dis_surum != null && Number(onceki.dis_surum) >= bk.revision) return 'yok_sayildi'; // eski ya da tekrar

  const odalar = [];
  let eslesmemis = false;
  for (const r of bk.rooms) {
    const odaTipiId = await esle(c, b.id, 'oda_tipi', r.remoteRoomTypeId);
    const fiyatPlaniId = await esle(c, b.id, 'fiyat_plani', r.remoteRatePlanId);
    if (!odaTipiId) eslesmemis = true;
    odalar.push({ odaTipiId, fiyatPlaniId, disOdaTipi: r.remoteRoomTypeId, disFiyatPlani: r.remoteRatePlanId, yetiskin: r.adults, cocuk: r.children,
      gecelik: r.nightly?.map((n) => ({ gun: n.date, tutar: n.amount })), tutar: r.amount });
  }
  const sonuc = await rezervasyonYaz(c, {
    otelId: b.otel_id, kaynak: 'kanal_yoneticisi', baglantiId: b.id, disKimlik: bk.externalId, disSurum: bk.revision, kanal: bk.channel,
    durum: DURUM[bk.status], giris: bk.arrival, cikis: bk.departure, paraBirimi: bk.currency, toplam: bk.total, vergiDahil: bk.taxIncluded,
    komisyon: bk.commission, misafir: { ad: bk.guest?.name, eposta: bk.guest?.email, telefon: bk.guest?.phone },
    odemeDurumu: bk.payment ? (bk.payment.collectedBy === 'ota' ? 'ota_tahsil_etti' : 'otel_tahsil_edecek') : undefined,
    odemeRef: bk.payment?.token, eslesmemis, rezervasyonTarihi: bk.bookedAt, iptalTarihi: bk.cancelledAt, odalar,
  });

  if (eslesmemis) {
    await uyariAc(c, { otelId: b.otel_id, kural: 'KNL-ESLESMEMIS', oncelik: 'yuksek', anahtar: `eslesmemis:${sonuc.id}`,
      mesaj: `${bk.channel} rezervasyonu ${bk.externalId}: oda tipi eşleşmedi. Rezervasyon kaydedildi; oda tipini atayın ve eşleştirmeyi tamamlayın.`,
      gerekce: { disOdaTipleri: bk.rooms.map((r) => r.remoteRoomTypeId) } });
  }
  if (DURUM[bk.status] === 'onayli') {
    const eksi = await eksiMusaitlik(c, sonuc.etkilenenOdaTipleri, sonuc.etkilenenGunler);
    if (eksi.length) {
      await c.query('update rezervasyon set fazla_satis = true where id = $1', [sonuc.id]);
      await uyariAc(c, { otelId: b.otel_id, kural: 'KNL-FAZLA-SATIS', oncelik: 'yuksek', anahtar: `fazla_satis:${sonuc.id}`,
        mesaj: `Fazla satış: ${bk.channel} rezervasyonu ${bk.externalId} müsait oda yokken geldi (${eksi.map((e) => e.gun).join(', ')}). Tüm kanallara 0 gönderiliyor.`,
        gerekce: eksi });
    }
  }
  return 'islendi';
}

/** Gelen kutusundaki bekleyen olayları sırayla işler. Her olay kendi işleminde: biri hata verirse diğerleri devam eder. */
export async function gelenIsle(db: Db, b: Baglanti, adapter?: ChannelManagerAdapter) {
  const bekleyen = (await db.query(`select id, dis_olay_id, yuk from entegrasyon_gelen_kutusu where baglanti_id = $1 and durum = 'alindi' order by id`, [b.id])).rows;
  const sonuc = { islendi: 0, yok_sayildi: 0, hata: 0 };
  const alinan: string[] = [];
  for (const o of bekleyen) {
    try {
      const d = await tx(db, [b.otel_id], async (c) => {
        const durum = await olayIsle(c, b, o.dis_olay_id, o.yuk);
        await c.query(`update entegrasyon_gelen_kutusu set durum = $2, islendi = now(), hata = null where id = $1`, [o.id, durum]);
        return durum;
      });
      sonuc[d]++;
      alinan.push(o.dis_olay_id);
    } catch (e) {
      sonuc.hata++;
      await db.query(`update entegrasyon_gelen_kutusu set durum = 'hata', hata = $2 where id = $1`, [o.id, (e as Error).message]);
      await tx(db, [b.otel_id], (c) => uyariAc(c, { otelId: b.otel_id, kural: 'KNL-ALIM-HATA', oncelik: 'yuksek', anahtar: `alim_hata:${o.id}`,
        mesaj: `Kanal rezervasyonu işlenemedi (${o.dis_olay_id}): ${(e as Error).message}`, gerekce: { gelenKutusuId: o.id } }));
    }
  }
  if (adapter?.acknowledge && adapter.capabilities.bookingAck && alinan.length) await adapter.acknowledge(baglam(b, `ack:${alinan[0]}`), alinan);
  return sonuc;
}

/** Mutabakat: webhook kaçsa da düzenli sorgu yakalar (ADR-002 kural 8). */
export async function cekVeIsle(db: Db, adapter: ChannelManagerAdapter, b: Baglanti) {
  if (!adapter.pullBookings) return { islendi: 0, yok_sayildi: 0, hata: 0 };
  const { events, nextCursor } = await adapter.pullBookings(baglam(b, `pull:${Date.now()}`), b.son_imlec ?? undefined);
  await gelenKaydet(db, b, events);
  await db.query('update entegrasyon_baglantisi set son_cekme = now(), son_imlec = coalesce($2, son_imlec) where id = $1', [b.id, nextCursor ?? null]);
  return gelenIsle(db, b, adapter);
}
