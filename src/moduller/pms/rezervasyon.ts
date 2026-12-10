/**
 * Rezervasyon defterine tek giriş kapısı. Kanal yöneticisi, kendi rezervasyon motorumuz ve elle giriş
 * hepsi buradan yazar (ADR-002). Kurallar:
 *  - Değişiklikte odalar ve gece gelirleri silinip yeniden üretilir (mimari §4.4).
 *  - Etkilenen oda tipleri işlem boyunca kilitlenir (aynı anda iki satış olmasın).
 *  - Etkilenen günler otelin TÜM kanal bağlantıları için "kirli" işaretlenir (müsaitlik tüm kanallara gider).
 */
import { Decimal } from 'decimal.js';
import type { Tx } from '../../db.js';

export type RezervasyonDurumu = 'tutma' | 'onayli' | 'iptal' | 'no_show' | 'suresi_doldu';

export interface OdaGirdisi {
  odaTipiId: string | null;
  fiyatPlaniId?: string | null;
  disOdaTipi?: string;
  disFiyatPlani?: string;
  yetiskin: number;
  cocuk: number;
  gecelik?: Array<{ gun: string; tutar: string }>;
  tutar?: string;
}

export interface RezervasyonGirdisi {
  id?: string;
  otelId: string;
  kaynak: 'kanal_yoneticisi' | 'rezervasyon_motoru' | 'elle' | 'dis_pms';
  baglantiId?: string;
  disKimlik?: string;
  disSurum?: number;
  kanal: string;
  durum: RezervasyonDurumu;
  tutmaBitis?: Date;
  giris: string;
  cikis: string;
  paraBirimi: string;
  toplam: string;
  vergiDahil?: boolean;
  komisyon?: string;
  misafir?: { ad?: string; eposta?: string; telefon?: string };
  odemeDurumu?: string;
  odemeRef?: string;
  eslesmemis?: boolean;
  rezervasyonTarihi?: string;
  iptalTarihi?: string;
  odalar: OdaGirdisi[];
}

export function geceler(giris: string, cikis: string): string[] {
  const out: string[] = [];
  for (let d = new Date(giris + 'T00:00:00Z'); d < new Date(cikis + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** Oda tiplerini sabit sırayla kilitle (kilitlenme/deadlock olmasın). */
export async function odaTipleriniKilitle(c: Tx, odaTipiIds: (string | null | undefined)[]) {
  for (const id of [...new Set(odaTipiIds.filter(Boolean) as string[])].sort()) {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', [id]);
  }
}

/** Otelin aktif bağlantılarında bu oda tipleri × günler için müsaitlik gönderimini işaretle. */
export async function musaitlikKirli(c: Tx, otelId: string, odaTipiIds: string[], gunler: string[]) {
  if (!odaTipiIds.length || !gunler.length) return;
  await c.query(
    `insert into kanal_giden_kutusu (baglanti_id, otel_id, oda_tipi_id, gun)
     select e.baglanti_id, $1, e.ic_id, g::date
     from kanal_eslestirme e join entegrasyon_baglantisi b on b.id = e.baglanti_id and b.durum <> 'durduruldu' and b.alan = 'kanal_yoneticisi'
     join otel o on o.id = b.otel_id and o.rezervasyon_kaynagi = 'gina_pms'   -- dış PMS'te dağıtımı onların sistemi yapar
     cross join unnest($3::date[]) g
     where e.tur = 'oda_tipi' and e.ic_id = any($2::uuid[])
     on conflict (baglanti_id, oda_tipi_id, fiyat_plani_id, gun) do update set isaretlendi = now(), deneme = 0, son_hata = null`,
    [otelId, odaTipiIds, gunler]);
}

/** Fiyat planı × günler için fiyat/kısıt gönderimini işaretle. */
export async function fiyatKirli(c: Tx, otelId: string, fiyatPlaniId: string, gunler: string[]) {
  await c.query(
    `insert into kanal_giden_kutusu (baglanti_id, otel_id, oda_tipi_id, fiyat_plani_id, gun)
     select e.baglanti_id, $1, fp.oda_tipi_id, fp.id, g::date
     from fiyat_plani fp
     join kanal_eslestirme e on e.tur = 'fiyat_plani' and e.ic_id = fp.id
     join entegrasyon_baglantisi b on b.id = e.baglanti_id and b.durum <> 'durduruldu' and b.alan = 'kanal_yoneticisi'
     join otel o on o.id = b.otel_id and o.rezervasyon_kaynagi = 'gina_pms'
     cross join unnest($3::date[]) g
     where fp.id = $2
     on conflict (baglanti_id, oda_tipi_id, fiyat_plani_id, gun) do update set isaretlendi = now(), deneme = 0, son_hata = null`,
    [otelId, fiyatPlaniId, gunler]);
}

/** Vergi hariç tutar: oranlar otel ayarında yoksa ya da kaynak belirtmediyse null (mali müşavir teyidi bekleniyor). */
function netTutar(brut: Decimal, vergiDahil: boolean | undefined, kdv: number | null, kv: number | null): string | null {
  if (vergiDahil === false) return brut.toFixed(2);
  if (vergiDahil === true && kdv != null && kv != null) return brut.div(new Decimal(1).add(kdv).add(kv)).toFixed(2);
  return null;
}

function odaGeceleri(oda: OdaGirdisi, gunler: string[], varsayilan: Decimal) {
  if (oda.gecelik?.length) return { yontem: 'kaynak_gecelik' as const, satirlar: oda.gecelik.map((g) => ({ gun: g.gun, tutar: new Decimal(g.tutar) })) };
  const toplam = oda.tutar != null ? new Decimal(oda.tutar) : varsayilan;
  const n = gunler.length;
  const pay = toplam.div(n).toDecimalPlaces(2, Decimal.ROUND_DOWN);
  const satirlar = gunler.map((gun, i) => ({ gun, tutar: i === n - 1 ? toplam.sub(pay.mul(n - 1)) : pay })); // kuruş farkı son geceye
  return { yontem: 'esit_bolme' as const, satirlar };
}

/** Yaz ya da güncelle. Dönen `etkilenen`: eski + yeni oda tipleri ve günleri (müsaitlik için). */
export async function rezervasyonYaz(c: Tx, g: RezervasyonGirdisi): Promise<{ id: string; yeni: boolean; etkilenenOdaTipleri: string[]; etkilenenGunler: string[] }> {
  let mevcut: { id: string; giris: string; cikis: string } | undefined;
  if (g.id) mevcut = (await c.query(`select id, giris::text, cikis::text from rezervasyon where id = $1`, [g.id])).rows[0];
  else if (g.baglantiId && g.disKimlik)
    mevcut = (await c.query(`select id, giris::text, cikis::text from rezervasyon where baglanti_id = $1 and dis_kimlik = $2`, [g.baglantiId, g.disKimlik])).rows[0];

  const eskiTipler: string[] = mevcut
    ? (await c.query('select distinct oda_tipi_id from rezervasyon_odasi where rezervasyon_id = $1 and oda_tipi_id is not null', [mevcut.id])).rows.map((r) => r.oda_tipi_id)
    : [];
  await odaTipleriniKilitle(c, [...eskiTipler, ...g.odalar.map((o) => o.odaTipiId)]);

  const v = [g.otelId, g.kaynak, g.baglantiId ?? null, g.disKimlik ?? null, g.disSurum ?? null, g.kanal, g.durum, g.tutmaBitis ?? null,
    g.giris, g.cikis, g.paraBirimi, g.toplam, g.vergiDahil ?? null, g.komisyon ?? null, g.misafir?.ad ?? null, g.misafir?.eposta ?? null,
    g.misafir?.telefon ?? null, g.odemeDurumu ?? 'bilinmiyor', g.odemeRef ?? null, g.eslesmemis ?? false, g.rezervasyonTarihi ?? null, g.iptalTarihi ?? null];
  let id: string;
  if (mevcut) {
    id = mevcut.id;
    await c.query(
      `update rezervasyon set kaynak=$2, baglanti_id=$3, dis_kimlik=$4, dis_surum=$5, kanal=$6, durum=$7, tutma_bitis=$8, giris=$9, cikis=$10,
         para_birimi=$11, toplam=$12, vergi_dahil=$13, komisyon=$14, misafir_ad=$15, misafir_eposta=$16, misafir_telefon=$17,
         odeme_durumu=$18, odeme_ref=$19, eslesmemis=$20, rezervasyon_tarihi=coalesce($21, rezervasyon_tarihi), iptal_tarihi=$22,
         fazla_satis=false, guncellendi=now()
       where id=$23 and otel_id=$1`, [...v, id]);
    await c.query('delete from rezervasyon_odasi where rezervasyon_id = $1', [id]);
  } else {
    id = (await c.query(
      `insert into rezervasyon (otel_id, kaynak, baglanti_id, dis_kimlik, dis_surum, kanal, durum, tutma_bitis, giris, cikis, para_birimi, toplam,
         vergi_dahil, komisyon, misafir_ad, misafir_eposta, misafir_telefon, odeme_durumu, odeme_ref, eslesmemis, rezervasyon_tarihi, iptal_tarihi)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,coalesce($21, now()),$22) returning id`, v)).rows[0].id;
  }

  const otel = (await c.query('select kdv_orani, konaklama_vergisi_orani from otel where id = $1', [g.otelId])).rows[0];
  const gunler = geceler(g.giris, g.cikis);
  const varsayilan = new Decimal(g.toplam).div(Math.max(1, g.odalar.length));
  const sayilir = g.durum === 'onayli';
  for (const oda of g.odalar) {
    const ro = (await c.query(
      `insert into rezervasyon_odasi (rezervasyon_id, otel_id, oda_tipi_id, fiyat_plani_id, dis_oda_tipi, dis_fiyat_plani, yetiskin, cocuk)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [id, g.otelId, oda.odaTipiId, oda.fiyatPlaniId ?? null, oda.disOdaTipi ?? null, oda.disFiyatPlani ?? null, oda.yetiskin, oda.cocuk])).rows[0].id;
    const { yontem, satirlar } = odaGeceleri(oda, gunler, varsayilan);
    for (const s of satirlar) {
      await c.query(
        `insert into gece_geliri (otel_id, rezervasyon_odasi_id, gece, brut_tutar, para_birimi, net_tutar, bolme_yontemi, sayilir) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [g.otelId, ro, s.gun, s.tutar.toFixed(2), g.paraBirimi, netTutar(s.tutar, g.vergiDahil, otel.kdv_orani, otel.konaklama_vergisi_orani), yontem, sayilir]);
    }
  }

  const tipler = [...new Set([...eskiTipler, ...(g.odalar.map((o) => o.odaTipiId).filter(Boolean) as string[])])];
  const tumGunler = [...new Set([...(mevcut ? geceler(mevcut.giris, mevcut.cikis) : []), ...gunler])].sort();
  await musaitlikKirli(c, g.otelId, tipler, tumGunler);
  return { id, yeni: !mevcut, etkilenenOdaTipleri: tipler, etkilenenGunler: tumGunler };
}

/** Fazla satış kontrolü: müsaitliği eksiye düşen oda tipi × günler */
export async function eksiMusaitlik(c: Tx, odaTipiIds: string[], gunler: string[]) {
  if (!odaTipiIds.length || !gunler.length) return [];
  return (await c.query(
    `select t as oda_tipi_id, g::date::text as gun, musait_oda(t, g::date) as musait
     from unnest($1::uuid[]) t cross join unnest($2::date[]) g where musait_oda(t, g::date) < 0`, [odaTipiIds, gunler])).rows as { oda_tipi_id: string; gun: string; musait: number }[];
}

export async function uyariAc(c: Tx, u: { otelId: string; kural: string; oncelik: 'yuksek' | 'orta' | 'dusuk'; anahtar: string; mesaj: string; gerekce?: unknown }) {
  await c.query(
    `insert into uyari (otel_id, kural_kodu, oncelik, tekil_anahtar, mesaj, gerekce) values ($1,$2,$3,$4,$5,$6)
     on conflict (tekil_anahtar) do update set durum = 'acik', mesaj = excluded.mesaj, gerekce = excluded.gerekce`,
    [u.otelId, u.kural, u.oncelik, u.anahtar, u.mesaj, JSON.stringify(u.gerekce ?? {})]);
}
