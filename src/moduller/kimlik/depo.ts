/**
 * Kimlik servisi (ADR-006): kullanıcı, giriş, 2FA (TOTP), kurtarma kodları, oturum, davet, üyelik.
 * Bu tablolar otele bağlı değildir; sahip rolüyle (tx() dışında) okunur. Otel verisi her zaman tx() + RLS ile.
 *
 * Kurallar
 *  K-01 2FA herkese zorunlu. Şifre doğru olsa bile 2FA kurulmadan tam oturum açılmaz.
 *  K-02 5 hatalı deneme (şifre ya da kod) → hesap 15 dk kilitli. Kilitliyken doğru şifre de reddedilir.
 *  K-03 Hata mesajı genel: e-postanın kayıtlı olup olmadığı anlaşılmaz.
 *  K-04 Aynı TOTP kodu ikinci kez kullanılamaz; kurtarma kodu tek kullanımlıktır.
 *  K-05 Belirteçler yalnızca özetiyle saklanır. Tam oturum 12 saat, 2FA ara adımı 10 dakika, davet 72 saat.
 *  K-06 Şifre değişince ve 2FA sıfırlanınca kullanıcının bütün oturumları kapanır.
 */
import type { Db } from '../../db.js';
import { coz, sifrele } from '../../entegrasyon/sifreleme.js';
import {
  SIFRE_EN_AZ, belirtec, kurtarmaKodlari, kurtarmaKoduNormal, otpauthAdresi, ozet, sifreDogrula, sifreOzeti, totpDogrula, totpSirriUret,
} from './kripto.js';
import type { Rol } from './yetki.js';

export class KimlikHatasi extends Error {
  constructor(public kod: 'gecersiz_giris' | 'gecersiz_kod' | 'gecersiz_belirtec' | 'zayif_sifre' | 'cakisma' | 'bulunamadi', mesaj: string) { super(mesaj); }
}

export const SURE = { tamSaat: 12, araDakika: 10, davetSaat: 72, kilitDakika: 15, enFazlaDeneme: 5 };

export interface OturumKullanici {
  id: string; ePosta: string; ad: string; yonetici: boolean;
  uyelikler: Map<string, Rol>;
  oturumId: string;
}

function sifreKontrol(s: string) {
  if (typeof s !== 'string' || s.length < SIFRE_EN_AZ) throw new KimlikHatasi('zayif_sifre', `Şifre en az ${SIFRE_EN_AZ} karakter olmalı`);
}

export async function kullaniciOlustur(db: Db, k: { ePosta: string; ad: string; sifre?: string; yonetici?: boolean }) {
  if (k.sifre != null) sifreKontrol(k.sifre);
  const oz = k.sifre != null ? await sifreOzeti(k.sifre) : null;
  try {
    const r = await db.query('insert into kullanici (e_posta, ad, sifre_ozeti, gina_yonetici) values ($1,$2,$3,$4) returning id',
      [k.ePosta.trim(), k.ad.trim(), oz, k.yonetici ?? false]);
    return r.rows[0].id as string;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new KimlikHatasi('cakisma', 'Bu e-postayla bir kullanıcı zaten var');
    throw e;
  }
}

async function oturumAc(db: Db, kullaniciId: string, asama: 'iki_adim_bekliyor' | 'iki_adim_kurulum' | 'tam', ip?: string) {
  const b = belirtec(asama === 'tam' ? 'gh' : 'ghp');
  const sure = asama === 'tam' ? `${SURE.tamSaat} hours` : `${SURE.araDakika} minutes`;
  const r = await db.query(
    `insert into oturum (kullanici_id, belirtec_ozeti, asama, bitis, ip) values ($1,$2,$3, now() + $4::interval, $5) returning bitis`,
    [kullaniciId, ozet(b), asama, sure, ip ?? null]);
  return { belirtec: b, bitis: r.rows[0].bitis as Date };
}

async function hataSay(db: Db, kullaniciId: string) {
  await db.query(
    `update kullanici set
       basarisiz_deneme = case when basarisiz_deneme + 1 >= $2 then 0 else basarisiz_deneme + 1 end,
       kilit_bitis = case when basarisiz_deneme + 1 >= $2 then now() + $3::interval else kilit_bitis end
     where id = $1`, [kullaniciId, SURE.enFazlaDeneme, `${SURE.kilitDakika} minutes`]);
}

export type GirisSonucu =
  | { durum: 'iki_adim_gerekli'; belirtec: string; bitis: Date }
  | { durum: 'iki_adim_kurulumu_gerekli'; belirtec: string; bitis: Date };

/** K-01..K-03 */
export async function girisYap(db: Db, ePosta: string, sifre: string, ip?: string): Promise<GirisSonucu> {
  const r = await db.query(
    `select id, sifre_ozeti, durum, totp_aktif, kilit_bitis > now() as kilitli from kullanici where lower(e_posta) = lower($1)`, [ePosta.trim()]);
  const k = r.rows[0];
  const dogru = await sifreDogrula(sifre ?? '', k?.sifre_ozeti ?? null); // kullanıcı yoksa da aynı süre
  const genel = new KimlikHatasi('gecersiz_giris', 'E-posta ya da şifre hatalı, ya da hesap geçici olarak kilitli');
  if (!k || k.durum !== 'aktif' || k.kilitli) throw genel;
  if (!dogru) { await hataSay(db, k.id); throw genel; }
  await db.query('update kullanici set basarisiz_deneme = 0, kilit_bitis = null where id = $1', [k.id]);
  if (k.totp_aktif) return { durum: 'iki_adim_gerekli', ...(await oturumAc(db, k.id, 'iki_adim_bekliyor', ip)) };
  return { durum: 'iki_adim_kurulumu_gerekli', ...(await oturumAc(db, k.id, 'iki_adim_kurulum', ip)) };
}

async function araOturum(db: Db, b: string, asama: 'iki_adim_bekliyor' | 'iki_adim_kurulum') {
  const r = await db.query(
    `select o.id, o.kullanici_id, k.e_posta, k.totp_sirri_sifreli, k.totp_son_adim, k.kilit_bitis > now() as kilitli
     from oturum o join kullanici k on k.id = o.kullanici_id
     where o.belirtec_ozeti = $1 and o.asama = $2 and o.bitis > now() and k.durum = 'aktif'`, [ozet(b ?? ''), asama]);
  if (!r.rowCount) throw new KimlikHatasi('gecersiz_belirtec', 'Oturum adımı geçersiz ya da süresi doldu; yeniden giriş yapın');
  return r.rows[0];
}

/** Giriş sonrası 2FA: doğrulama uygulamasındaki 6 haneli kod ya da kurtarma kodu (K-04) */
export async function ikiAdimDogrula(db: Db, araBelirtec: string, kod: string, ip?: string) {
  const o = await araOturum(db, araBelirtec, 'iki_adim_bekliyor');
  if (o.kilitli) throw new KimlikHatasi('gecersiz_kod', 'Hesap geçici olarak kilitli');
  const girilen = String(kod ?? '').trim();
  let gecti = false;
  if (/^\d{6}$/.test(girilen)) {
    const sir = coz(o.totp_sirri_sifreli).sir;
    const adim = totpDogrula(sir, girilen, o.totp_son_adim == null ? null : Number(o.totp_son_adim));
    if (adim != null) {
      // Aynı adımın iki eşzamanlı istekte kullanılmasına karşı koşullu güncelleme
      const u = await db.query('update kullanici set totp_son_adim = $2 where id = $1 and (totp_son_adim is null or totp_son_adim < $2)', [o.kullanici_id, adim]);
      gecti = u.rowCount === 1;
    }
  } else if (girilen.length >= 10) {
    const u = await db.query('update kurtarma_kodu set kullanildi = now() where kullanici_id = $1 and kod_ozeti = $2 and kullanildi is null',
      [o.kullanici_id, ozet(kurtarmaKoduNormal(girilen))]);
    gecti = u.rowCount === 1;
  }
  if (!gecti) { await hataSay(db, o.kullanici_id); throw new KimlikHatasi('gecersiz_kod', 'Kod hatalı ya da daha önce kullanıldı'); }
  await db.query('delete from oturum where id = $1', [o.id]);
  await db.query('update kullanici set basarisiz_deneme = 0, son_giris = now() where id = $1', [o.kullanici_id]);
  return oturumAc(db, o.kullanici_id, 'tam', ip);
}

/** 2FA kurulumu 1. adım: sır üretilir, uygulamaya eklemek için adres döner (QR kodu istemci çizer) */
export async function ikiAdimKurulumBaslat(db: Db, araBelirtec: string) {
  const o = await araOturum(db, araBelirtec, 'iki_adim_kurulum');
  const sir = totpSirriUret();
  await db.query('update kullanici set totp_sirri_sifreli = $2, totp_aktif = false, totp_son_adim = null where id = $1', [o.kullanici_id, sifrele({ sir })]);
  return { sir, adres: otpauthAdresi(sir, o.e_posta) };
}

/** 2FA kurulumu 2. adım: uygulamadaki kod doğrulanınca 2FA açılır, kurtarma kodları BİR KEZ gösterilir */
export async function ikiAdimKurulumTamamla(db: Db, araBelirtec: string, kod: string, ip?: string) {
  const o = await araOturum(db, araBelirtec, 'iki_adim_kurulum');
  if (!o.totp_sirri_sifreli) throw new KimlikHatasi('gecersiz_kod', 'Önce kurulumu başlatın');
  const adim = totpDogrula(coz(o.totp_sirri_sifreli).sir, String(kod ?? '').trim(), null);
  if (adim == null) { await hataSay(db, o.kullanici_id); throw new KimlikHatasi('gecersiz_kod', 'Kod hatalı; uygulamadaki güncel kodu girin'); }
  const kodlar = kurtarmaKodlari();
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query('update kullanici set totp_aktif = true, totp_son_adim = $2, basarisiz_deneme = 0, son_giris = now() where id = $1', [o.kullanici_id, adim]);
    await c.query('delete from kurtarma_kodu where kullanici_id = $1', [o.kullanici_id]);
    for (const k of kodlar) await c.query('insert into kurtarma_kodu (kullanici_id, kod_ozeti) values ($1,$2)', [o.kullanici_id, ozet(kurtarmaKoduNormal(k))]);
    await c.query('delete from oturum where id = $1', [o.id]);
    await c.query('commit');
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
  return { ...(await oturumAc(db, o.kullanici_id, 'tam', ip)), kurtarmaKodlari: kodlar };
}

/** Her istekte: tam oturum → kullanıcı ve üyelikleri */
export async function oturumCoz(db: Db, b: string): Promise<OturumKullanici | null> {
  if (!b) return null;
  const r = await db.query(
    `update oturum o set son_kullanim = now()
     from kullanici k
     where o.belirtec_ozeti = $1 and o.asama = 'tam' and o.bitis > now() and k.id = o.kullanici_id and k.durum = 'aktif' and k.totp_aktif
     returning o.id as oturum_id, k.id, k.e_posta, k.ad, k.gina_yonetici`, [ozet(b)]);
  if (!r.rowCount) return null;
  const k = r.rows[0];
  const u = await db.query('select otel_id, rol from uyelik where kullanici_id = $1', [k.id]);
  return { id: k.id, ePosta: k.e_posta, ad: k.ad, yonetici: k.gina_yonetici, oturumId: k.oturum_id, uyelikler: new Map(u.rows.map((x) => [x.otel_id, x.rol])) };
}

export async function cikis(db: Db, oturumId: string) {
  await db.query('delete from oturum where id = $1', [oturumId]);
}

/** K-06 */
export async function sifreDegistir(db: Db, kullaniciId: string, mevcut: string, yeni: string) {
  const r = await db.query('select sifre_ozeti from kullanici where id = $1', [kullaniciId]);
  if (!(await sifreDogrula(mevcut ?? '', r.rows[0]?.sifre_ozeti ?? null))) {
    await hataSay(db, kullaniciId);
    throw new KimlikHatasi('gecersiz_giris', 'Mevcut şifre hatalı');
  }
  sifreKontrol(yeni);
  await db.query('update kullanici set sifre_ozeti = $2 where id = $1', [kullaniciId, await sifreOzeti(yeni)]);
  await db.query('delete from oturum where kullanici_id = $1', [kullaniciId]);
}

/** Telefon kaybolursa: yönetici 2FA'yı sıfırlar, kullanıcı bir sonraki girişte yeniden kurar (K-06) */
export async function ikiAdimSifirla(db: Db, kullaniciId: string) {
  const r = await db.query('update kullanici set totp_aktif = false, totp_sirri_sifreli = null, totp_son_adim = null where id = $1', [kullaniciId]);
  if (!r.rowCount) throw new KimlikHatasi('bulunamadi', 'Kullanıcı bulunamadı');
  await db.query('delete from kurtarma_kodu where kullanici_id = $1', [kullaniciId]);
  await db.query('delete from oturum where kullanici_id = $1', [kullaniciId]);
}

// ── Üyelik ve davet ────────────────────────────────────────────────────

export async function uyeEkle(db: Db, u: { otelId: string; ePosta: string; ad: string; rol: Rol; ekleyen: string }) {
  const var_ = await db.query('select id, sifre_ozeti from kullanici where lower(e_posta) = lower($1)', [u.ePosta.trim()]);
  let kullaniciId: string; let davetBelirteci: string | undefined;
  if (var_.rowCount) {
    kullaniciId = var_.rows[0].id;
  } else {
    kullaniciId = await kullaniciOlustur(db, { ePosta: u.ePosta, ad: u.ad });
  }
  if (!var_.rowCount || !var_.rows[0].sifre_ozeti) {
    davetBelirteci = belirtec('ghi');
    await db.query(`insert into davet (belirtec_ozeti, kullanici_id, bitis) values ($1,$2, now() + $3::interval)`, [ozet(davetBelirteci), kullaniciId, `${SURE.davetSaat} hours`]);
  }
  try {
    await db.query('insert into uyelik (kullanici_id, otel_id, rol, ekleyen) values ($1,$2,$3,$4)', [kullaniciId, u.otelId, u.rol, u.ekleyen]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new KimlikHatasi('cakisma', 'Bu kullanıcı zaten bu otelin üyesi');
    throw e;
  }
  return { kullaniciId, davetBelirteci };
}

export async function daveriKabulEt(db: Db, davetBelirteci: string, sifre: string, ip?: string) {
  sifreKontrol(sifre);
  const r = await db.query(
    `update davet set kullanildi = now() where belirtec_ozeti = $1 and kullanildi is null and bitis > now() returning kullanici_id`, [ozet(davetBelirteci ?? '')]);
  if (!r.rowCount) throw new KimlikHatasi('gecersiz_belirtec', 'Davet geçersiz, kullanılmış ya da süresi dolmuş');
  const id = r.rows[0].kullanici_id;
  await db.query('update kullanici set sifre_ozeti = $2 where id = $1', [id, await sifreOzeti(sifre)]);
  return { durum: 'iki_adim_kurulumu_gerekli' as const, ...(await oturumAc(db, id, 'iki_adim_kurulum', ip)) };
}

export async function uyeler(db: Db, otelId: string) {
  return (await db.query(
    `select k.id, k.e_posta, k.ad, u.rol, k.totp_aktif, k.sifre_ozeti is not null as aktiflesti
     from uyelik u join kullanici k on k.id = u.kullanici_id where u.otel_id = $1 order by k.ad`, [otelId])).rows;
}

export async function uyeCikar(db: Db, otelId: string, kullaniciId: string) {
  const r = await db.query('delete from uyelik where otel_id = $1 and kullanici_id = $2 returning rol', [otelId, kullaniciId]);
  if (!r.rowCount) throw new KimlikHatasi('bulunamadi', 'Üyelik bulunamadı');
  return r.rows[0].rol as Rol;
}

export async function sahipSayisi(db: Db, otelId: string) {
  return (await db.query(`select count(*)::int n from uyelik where otel_id = $1 and rol = 'sahip'`, [otelId])).rows[0].n as number;
}

export async function oteller(db: Db, otelIds: string[]) {
  if (!otelIds.length) return [];
  return (await db.query('select id, ad from otel where id = any($1::uuid[])', [otelIds])).rows;
}
