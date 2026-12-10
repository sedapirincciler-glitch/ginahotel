/**
 * Giden iş kuyruğu (ADR-003). Dışarıya giden her çağrı bir iştir.
 *  - Tekil anahtar: aynı iş iki kez kuyruğa girmez (iş zaten bekliyorsa yeni kayıt açılmaz).
 *  - Birden fazla worker güvenle çalışır (FOR UPDATE SKIP LOCKED).
 *  - Hata sınıfına göre: transient/rate_limited → bekleyip yeniden dene; auth/permanent/not_supported → başarısız + uyarı.
 *  - Bir işlem içinde iş eklemek, o işlemin geri kalanıyla birlikte kaydedilir (outbox): iş ya kaydolur ya hiç.
 */
import type { Db, Tx } from '../db.js';
import { siniflandir, yenidenDenenir, type IntegrationError } from './hata.js';

export interface Is { id: number; baglanti_id: string | null; otel_id: string | null; tur: string; yuk: any; deneme: number; en_fazla_deneme: number }
export type Isleyici = (is: Is) => Promise<void>;

const isleyiciler = new Map<string, Isleyici>();
export function isleyiciKaydet(tur: string, fn: Isleyici) { isleyiciler.set(tur, fn); }

export const POLITIKA = { tabanSn: 30, tavanSn: 3600 };

export function bekleme(deneme: number, h?: IntegrationError, rastgele = Math.random): number {
  if (h?.kind === 'rate_limited' && h.retryAfterSec) return h.retryAfterSec;
  const s = Math.min(POLITIKA.tabanSn * 2 ** (deneme - 1), POLITIKA.tavanSn);
  return Math.round(s * (0.9 + 0.2 * rastgele())); // ±%10 sapma: hepsi aynı anda tekrar denemesin
}

export async function isEkle(c: Tx | Db, is: { tur: string; tekilAnahtar: string; baglantiId?: string | null; otelId?: string | null; yuk?: unknown; enFazlaDeneme?: number; ne_zaman?: Date }) {
  const r = await c.query(
    `insert into entegrasyon_isi (baglanti_id, otel_id, tur, tekil_anahtar, yuk, en_fazla_deneme, sonraki_deneme)
     values ($1,$2,$3,$4,$5,$6,coalesce($7, now())) on conflict (tekil_anahtar) do nothing returning id`,
    [is.baglantiId ?? null, is.otelId ?? null, is.tur, is.tekilAnahtar, JSON.stringify(is.yuk ?? {}), is.enFazlaDeneme ?? 8, is.ne_zaman ?? null]);
  return (r.rows[0]?.id as number | undefined) ?? null;
}

/** Vadesi gelen işleri alır ve çalıştırır. Worker bunu döngüde çağırır. */
export async function calistir(db: Db, limit = 20): Promise<{ tamam: number; tekrar: number; basarisiz: number }> {
  const sonuc = { tamam: 0, tekrar: 0, basarisiz: 0 };
  const c = await db.connect();
  let isler: Is[];
  try {
    await c.query('begin');
    isler = (await c.query(
      `update entegrasyon_isi set durum = 'calisiyor', guncellendi = now()
       where id in (select id from entegrasyon_isi where durum = 'bekliyor' and sonraki_deneme <= now()
                    order by sonraki_deneme limit $1 for update skip locked)
       returning id, baglanti_id, otel_id, tur, yuk, deneme, en_fazla_deneme`, [limit])).rows;
    await c.query('commit');
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }

  for (const is of isler) {
    const fn = isleyiciler.get(is.tur);
    try {
      if (!fn) throw Object.assign(new Error(`İşleyici yok: ${is.tur}`), { kind: 'not_supported' });
      await fn(is);
      await db.query(`update entegrasyon_isi set durum = 'tamam', deneme = deneme + 1, son_hata = null, guncellendi = now() where id = $1`, [is.id]);
      sonuc.tamam++;
    } catch (e) {
      const h = (e as { kind?: string }).kind === 'not_supported' && !(e instanceof Error && 'retryAfterSec' in e)
        ? Object.assign(siniflandir(e), { kind: 'not_supported' as const }) : siniflandir(e);
      const deneme = is.deneme + 1;
      const tekrar = yenidenDenenir(h.kind) && deneme < is.en_fazla_deneme;
      await db.query(
        `update entegrasyon_isi set durum = $2, deneme = $3, son_hata = $4, son_hata_turu = $5,
           sonraki_deneme = now() + make_interval(secs => $6), guncellendi = now() where id = $1`,
        [is.id, tekrar ? 'bekliyor' : 'basarisiz', deneme, h.message.slice(0, 500), h.kind, tekrar ? bekleme(deneme, h) : 0]);
      if (tekrar) sonuc.tekrar++;
      else {
        sonuc.basarisiz++;
        if (is.otel_id) await db.query(
          `insert into uyari (otel_id, kural_kodu, oncelik, tekil_anahtar, mesaj, gerekce) values ($1,'ENT-IS-BASARISIZ','yuksek',$2,$3,$4)
           on conflict (tekil_anahtar) do update set durum = 'acik', mesaj = excluded.mesaj`,
          [is.otel_id, `is:${is.id}`, `Entegrasyon işi başarısız (${is.tur}, ${h.kind}): ${h.message}`.slice(0, 500), JSON.stringify({ isId: is.id, deneme })]);
      }
    }
  }
  return sonuc;
}

/** Başarısız bir işi elle yeniden kuyruğa al (panelden "Tekrar dene") */
export async function yenidenKuyruga(db: Db, isId: number) {
  await db.query(`update entegrasyon_isi set durum = 'bekliyor', deneme = 0, sonraki_deneme = now(), guncellendi = now() where id = $1 and durum = 'basarisiz'`, [isId]);
}
