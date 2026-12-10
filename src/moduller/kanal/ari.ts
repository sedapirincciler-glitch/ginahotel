/**
 * Müsaitlik, fiyat ve kısıt gönderimi (ADR-002 kural 4, 5, 8, 9).
 * Giden kutusu yalnızca "kirli" anahtarları tutar; değer gönderim anında hesaplanır.
 */
import { Decimal } from 'decimal.js';
import { tx, type Db } from '../../db.js';
import { uyariAc } from '../pms/rezervasyon.js';
import { baglam, type Baglanti } from './alim.js';
import { AdapterError, type AriUpdate, type ChannelManagerAdapter } from './tipler.js';

const SIFIR = '00000000-0000-0000-0000-000000000000';

type Satir = Omit<AriUpdate, 'dateFrom' | 'dateTo'> & { gun: string };

function ertesiGun(g: string) { const d = new Date(g + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }

/** Ardışık ve aynı değerli günleri tek aralıkta birleştirir, sağlayıcının gün sınırına göre böler. */
export function araliklaraBirlestir(satirlar: Satir[], maxGun: number): AriUpdate[] {
  const anahtar = ({ gun: _g, ...rest }: Satir) => JSON.stringify(rest);
  const sirali = [...satirlar].sort((a, b) => (anahtar(a) + a.gun).localeCompare(anahtar(b) + b.gun) || a.gun.localeCompare(b.gun));
  const out: AriUpdate[] = [];
  let acik: (AriUpdate & { n: number; k: string }) | undefined;
  for (const s of sirali) {
    const { gun, ...deger } = s;
    const k = anahtar(s);
    if (acik && acik.k === k && ertesiGun(acik.dateTo) === gun && acik.n < maxGun) { acik.dateTo = gun; acik.n++; continue; }
    if (acik) { const { n: _n, k: _k, ...u } = acik; out.push(u); }
    acik = { ...deger, dateFrom: gun, dateTo: gun, n: 1, k };
  }
  if (acik) { const { n: _n, k: _k, ...u } = acik; out.push(u); }
  // Deterministik sıra: oda tipi, fiyat planı, başlangıç günü
  return out.sort((a, b) => a.remoteRoomTypeId.localeCompare(b.remoteRoomTypeId)
    || (a.remoteRatePlanId ?? '').localeCompare(b.remoteRatePlanId ?? '') || a.dateFrom.localeCompare(b.dateFrom));
}

export async function ariGonder(db: Db, adapter: ChannelManagerAdapter, b: Baglanti): Promise<{ gonderilen: number; cagri: number }> {
  const cap = adapter.capabilities;
  // Anlık görüntü: bu andan sonra işaretlenenler bir sonraki turda gider (kaybolmaz)
  const { satirlar, anlik, otel } = await tx(db, [b.otel_id], async (c) => {
    const anlik = (await c.query('select now() as t')).rows[0].t as Date;
    const otel = (await c.query('select kdv_orani, konaklama_vergisi_orani from otel where id = $1', [b.otel_id])).rows[0];
    const rows = (await c.query(
      `select k.oda_tipi_id, k.fiyat_plani_id, k.gun::text as gun,
              eo.dis_id as dis_oda, ef.dis_id as dis_plan,
              case when k.fiyat_plani_id = $3 then greatest(0, musait_oda(k.oda_tipi_id, k.gun)) end as musait,
              f.fiyat, fp.para_birimi, f.min_konaklama, f.max_konaklama, f.giris_kapali, f.cikis_kapali, f.satis_kapali
       from kanal_giden_kutusu k
       join kanal_eslestirme eo on eo.baglanti_id = k.baglanti_id and eo.tur = 'oda_tipi' and eo.ic_id = k.oda_tipi_id
       left join kanal_eslestirme ef on ef.baglanti_id = k.baglanti_id and ef.tur = 'fiyat_plani' and ef.ic_id = k.fiyat_plani_id
       left join fiyat_plani fp on fp.id = k.fiyat_plani_id
       left join gunluk_fiyat f on f.fiyat_plani_id = k.fiyat_plani_id and f.gun = k.gun
       where k.baglanti_id = $1 and k.isaretlendi <= $2`, [b.id, anlik, SIFIR])).rows;
    return { satirlar: rows, anlik, otel };
  });
  if (!satirlar.length) return { gonderilen: 0, cagri: 0 };

  let cagri = 0;
  let guncellemeler: AriUpdate[] = [];
  try {
  const r = new Set(cap.restrictions);
  const vergiCarpani = cap.ratesTaxIncluded
    ? (otel.kdv_orani != null && otel.konaklama_vergisi_orani != null ? new Decimal(1).add(otel.kdv_orani).add(otel.konaklama_vergisi_orani) : null)
    : new Decimal(1);
  const ari: Satir[] = [];
  for (const s of satirlar) {
    if (s.fiyat_plani_id === SIFIR) { if (cap.availability) ari.push({ remoteRoomTypeId: s.dis_oda, availability: s.musait, gun: s.gun }); continue; }
    if (!s.dis_plan) continue;
    const u: Satir = { remoteRoomTypeId: s.dis_oda, remoteRatePlanId: s.dis_plan, gun: s.gun };
    if (cap.rates && s.fiyat != null) {
      if (!vergiCarpani) throw new AdapterError('permanent', 'Kanal vergi dahil fiyat bekliyor ama otelin KDV / konaklama vergisi oranları girilmemiş');
      u.rate = new Decimal(s.fiyat).mul(vergiCarpani).toFixed(2);
      u.currency = s.para_birimi;
    }
    if (r.has('minStay')) u.minStay = s.min_konaklama;
    if (r.has('maxStay')) u.maxStay = s.max_konaklama;
    if (r.has('closedToArrival')) u.closedToArrival = !!s.giris_kapali;
    if (r.has('closedToDeparture')) u.closedToDeparture = !!s.cikis_kapali;
    if (r.has('stopSell')) u.stopSell = !!s.satis_kapali;
    ari.push(u);
  }
  guncellemeler = araliklaraBirlestir(ari, cap.maxDaysPerUpdate);
    for (let i = 0; i < guncellemeler.length; i += cap.maxUpdatesPerCall) {
      await adapter.pushAri(baglam(b, `ari:${b.id}:${anlik.toISOString()}:${i}`), guncellemeler.slice(i, i + cap.maxUpdatesPerCall));
      cagri++;
    }
  } catch (e) {
    const err = e instanceof AdapterError ? e : new AdapterError('transient', (e as Error).message);
    await tx(db, [b.otel_id], async (c) => {
      await c.query('update kanal_giden_kutusu set deneme = deneme + 1, son_hata = $3 where baglanti_id = $1 and isaretlendi <= $2', [b.id, anlik, err.message]);
      if (err.kind === 'auth') await c.query(`update entegrasyon_baglantisi set durum = 'bozuk' where id = $1`, [b.id]);
      if (err.kind !== 'transient' && err.kind !== 'rate_limited')
        await uyariAc(c, { otelId: b.otel_id, kural: 'KNL-GONDERIM', oncelik: 'yuksek', anahtar: `ari:${b.id}:${err.kind}`,
          mesaj: `${adapter.provider}: müsaitlik/fiyat gönderilemedi (${err.kind}): ${err.message}`, gerekce: { baglantiId: b.id } });
    });
    throw err;
  }
  await tx(db, [b.otel_id], (c) => c.query('delete from kanal_giden_kutusu where baglanti_id = $1 and isaretlendi <= $2', [b.id, anlik]));
  return { gonderilen: guncellemeler.length, cagri };
}

/** Tam senkron: eşleşmiş tüm oda tipleri ve fiyat planları için önümüzdeki N gün (günde bir, ADR-002 kural 8). */
export async function tamSenkronIsaretle(db: Db, b: Baglanti, gun = 365) {
  await tx(db, [b.otel_id], async (c) => {
    await c.query(
      `insert into kanal_giden_kutusu (baglanti_id, otel_id, oda_tipi_id, fiyat_plani_id, gun)
       select $1::uuid, $2::uuid, e.ic_id, $4::uuid, g::date from kanal_eslestirme e
       cross join generate_series(current_date, current_date + ($3::int - 1), interval '1 day') g
       where e.baglanti_id = $1 and e.tur = 'oda_tipi'
       union all
       select $1::uuid, $2::uuid, fp.oda_tipi_id, fp.id, g::date from kanal_eslestirme e join fiyat_plani fp on fp.id = e.ic_id
       cross join generate_series(current_date, current_date + ($3::int - 1), interval '1 day') g
       where e.baglanti_id = $1 and e.tur = 'fiyat_plani'
       on conflict (baglanti_id, oda_tipi_id, fiyat_plani_id, gun) do update set isaretlendi = now()`, [b.id, b.otel_id, gun, SIFIR]);
  });
}
