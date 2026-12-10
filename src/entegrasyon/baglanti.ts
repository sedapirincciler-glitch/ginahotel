/**
 * Bağlantılar ve sağlık (ADR-003). Kimlik bilgileri şifreli yazılır, yalnızca adaptöre verilirken çözülür.
 * Her dış çağrı `cagir()` üzerinden yapılır: süre ölçülür, sonuç kaydedilir, sağlık güncellenir.
 */
import type { Db } from '../db.js';
import { coz, maskele, sifrele } from './sifreleme.js';
import { siniflandir, IntegrationError } from './hata.js';
import { bilgi, type Alan } from './kayit.js';

export interface Baglanti {
  id: string;
  otel_id: string | null;
  alan: Alan;
  saglayici: string;
  ad: string;
  durum: 'aktif' | 'durduruldu' | 'bozuk';
  sandbox: boolean;
  ayarlar: Record<string, unknown>;
  son_imlec: string | null;
}

/** Bu kadar ardışık hatada bağlantı "bozuk" olur ve uyarı açılır */
export const BOZUK_ESIGI = 5;

export async function baglantiOlustur(db: Db, b: { otelId: string | null; alan: Alan; saglayici: string; ad: string; sandbox?: boolean; ayarlar?: Record<string, unknown>; kimlik?: Record<string, string> }) {
  const sb = bilgi(b.alan, b.saglayici);
  if (sb) {
    const eksik = sb.kimlikAlanlari.filter((a) => !b.kimlik?.[a]);
    if (eksik.length) throw new IntegrationError('permanent', `Eksik kimlik bilgisi: ${eksik.join(', ')}`);
  }
  const r = await db.query(
    `insert into entegrasyon_baglantisi (otel_id, alan, saglayici, ad, sandbox, ayarlar, kimlik_bilgisi_sifreli)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [b.otelId, b.alan, b.saglayici.toLowerCase(), b.ad, b.sandbox ?? false, b.ayarlar ?? {}, b.kimlik ? sifrele(b.kimlik) : null]);
  return r.rows[0].id as string;
}

export async function baglantiGetir(db: Db, id: string, alan?: Alan): Promise<Baglanti> {
  const r = await db.query(
    `select id, otel_id, alan, saglayici, ad, durum, sandbox, ayarlar, son_imlec from entegrasyon_baglantisi where id = $1 and ($2::text is null or alan = $2)`,
    [id, alan ?? null]);
  if (!r.rowCount) throw new IntegrationError('permanent', 'Entegrasyon bağlantısı bulunamadı');
  return r.rows[0];
}

/** Yalnızca adaptöre verilirken çağrılır; sonucu loglanmaz, API'de dönmez. */
export async function kimlikBilgisi(db: Db, id: string): Promise<Record<string, string> | undefined> {
  const r = await db.query('select kimlik_bilgisi_sifreli from entegrasyon_baglantisi where id = $1', [id]);
  const s = r.rows[0]?.kimlik_bilgisi_sifreli;
  return s ? coz(s) : undefined;
}

/** Ekranda göstermek için maskelenmiş kimlik bilgileri */
export async function kimlikOzeti(db: Db, id: string) {
  const k = await kimlikBilgisi(db, id);
  return k ? Object.fromEntries(Object.entries(k).map(([a, v]) => [a, maskele(v)])) : {};
}

/**
 * Bir dış çağrıyı sarar: süre, sonuç ve hata sınıfı kaydedilir; sağlık güncellenir.
 * Yük ve kişisel veri kaydedilmez. Hata yeniden fırlatılır (sınıflandırılmış hâliyle).
 */
export async function cagir<T>(db: Db, b: Pick<Baglanti, 'id' | 'otel_id' | 'alan'>, islem: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try {
    const sonuc = await fn();
    await db.query(`insert into entegrasyon_cagri_kaydi (baglanti_id, otel_id, alan, islem, basarili, sure_ms) values ($1,$2,$3,$4,true,$5)`,
      [b.id, b.otel_id, b.alan, islem, Date.now() - t0]);
    await db.query(`update entegrasyon_baglantisi set son_basarili = now(), ardisik_hata = 0, son_hata = null,
                      durum = case when durum = 'bozuk' then 'aktif' else durum end where id = $1`, [b.id]);
    return sonuc;
  } catch (e) {
    const h = siniflandir(e);
    await db.query(`insert into entegrasyon_cagri_kaydi (baglanti_id, otel_id, alan, islem, basarili, hata_turu, sure_ms) values ($1,$2,$3,$4,false,$5,$6)`,
      [b.id, b.otel_id, b.alan, islem, h.kind, Date.now() - t0]);
    const r = await db.query(
      `update entegrasyon_baglantisi set ardisik_hata = ardisik_hata + 1, son_hata = $2,
         durum = case when $3 or ardisik_hata + 1 >= $4 then 'bozuk' else durum end
       where id = $1 returning durum, ardisik_hata`, [b.id, `${h.kind}: ${h.message}`.slice(0, 500), h.kind === 'auth', BOZUK_ESIGI]);
    if (r.rows[0]?.durum === 'bozuk' && b.otel_id) {
      await db.query(
        `insert into uyari (otel_id, kural_kodu, oncelik, tekil_anahtar, mesaj, gerekce) values ($1,'ENT-BOZUK','yuksek',$2,$3,$4)
         on conflict (tekil_anahtar) do update set durum = 'acik', mesaj = excluded.mesaj`,
        [b.otel_id, `bozuk:${b.id}`, `${b.alan} bağlantısı çalışmıyor (${h.kind}). Bağlantı ayarlarını kontrol edin.`, JSON.stringify({ baglantiId: b.id, ardisikHata: r.rows[0].ardisik_hata })]);
    }
    throw h;
  }
}

export async function saglik(db: Db, otelId: string) {
  return (await db.query(
    `select b.id, b.alan, b.saglayici, b.ad, b.durum, b.sandbox, b.son_basarili, b.ardisik_hata, b.son_hata,
            (select count(*)::int from entegrasyon_isi i where i.baglanti_id = b.id and i.durum = 'bekliyor') as bekleyen_is,
            (select count(*)::int from entegrasyon_isi i where i.baglanti_id = b.id and i.durum = 'basarisiz') as basarisiz_is
     from entegrasyon_baglantisi b where b.otel_id = $1 or b.otel_id is null order by b.alan, b.ad`, [otelId])).rows;
}
