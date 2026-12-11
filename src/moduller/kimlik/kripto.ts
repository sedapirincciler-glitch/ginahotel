/**
 * Şifre özeti (scrypt), TOTP (RFC 6238, doğrulama uygulaması) ve rastgele belirteçler. Dış paket yok: node:crypto.
 */
import { createHash, createHmac, randomBytes, scrypt as _scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(_scrypt) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>;

// ── Şifre ──────────────────────────────────────────────────────────────
const N = 16384, R = 8, P = 1, UZUNLUK = 64;
export const SIFRE_EN_AZ = 10;

export async function sifreOzeti(sifre: string): Promise<string> {
  const tuz = randomBytes(16);
  const h = await scrypt(sifre.normalize('NFKC'), tuz, UZUNLUK, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${tuz.toString('base64')}$${h.toString('base64')}`;
}

export async function sifreDogrula(sifre: string, ozet: string | null): Promise<boolean> {
  // Kullanıcı yoksa da aynı süre harcanır (kullanıcı adı yoklamasına karşı)
  const parca = (ozet ?? `scrypt$${N}$${R}$${P}$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(UZUNLUK).toString('base64')}`).split('$');
  const [, n, r, p, tuz, h] = parca;
  const beklenen = Buffer.from(h, 'base64');
  const gercek = await scrypt(sifre.normalize('NFKC'), Buffer.from(tuz, 'base64'), beklenen.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return ozet != null && timingSafeEqual(beklenen, gercek);
}

// ── Belirteçler ────────────────────────────────────────────────────────
export function belirtec(onek: string): string {
  return `${onek}_${randomBytes(32).toString('base64url')}`;
}
export function ozet(deger: string): string {
  return createHash('sha256').update(deger).digest('hex');
}

// ── Base32 (RFC 4648) ──────────────────────────────────────────────────
const ALFABE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(b: Buffer): string {
  let bit = 0, deger = 0, out = '';
  for (const x of b) {
    deger = (deger << 8) | x; bit += 8;
    while (bit >= 5) { out += ALFABE[(deger >>> (bit - 5)) & 31]; bit -= 5; }
  }
  if (bit > 0) out += ALFABE[(deger << (5 - bit)) & 31];
  return out;
}
export function base32Coz(s: string): Buffer {
  const temiz = s.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bit = 0, deger = 0; const out: number[] = [];
  for (const ch of temiz) {
    const i = ALFABE.indexOf(ch);
    if (i < 0) throw new Error('Geçersiz base32');
    deger = (deger << 5) | i; bit += 5;
    if (bit >= 8) { out.push((deger >>> (bit - 8)) & 255); bit -= 8; }
  }
  return Buffer.from(out);
}

// ── TOTP ───────────────────────────────────────────────────────────────
export const TOTP_ADIM = 30;
export const TOTP_HANE = 6;

export function totpSirriUret(): string {
  return base32(randomBytes(20));
}

export function hotp(anahtar: Buffer, sayac: number, hane = TOTP_HANE): string {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(sayac));
  const h = createHmac('sha1', anahtar).update(b).digest();
  const o = h[h.length - 1] & 0xf;
  const kod = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(kod % 10 ** hane).padStart(hane, '0');
}

export function totp(sirBase32: string, zamanMs = Date.now()): string {
  return hotp(base32Coz(sirBase32), Math.floor(zamanMs / 1000 / TOTP_ADIM));
}

/**
 * Kodu doğrular; ±1 adım saat kaymasına izin verir. Başarılıysa kullanılan adımı döner.
 * `sonAdim` ve öncesi reddedilir: aynı kod (ya da daha eski kod) ikinci kez kullanılamaz.
 */
export function totpDogrula(sirBase32: string, kod: string, sonAdim: number | null, zamanMs = Date.now()): number | null {
  if (!/^\d{6}$/.test(kod)) return null;
  const anahtar = base32Coz(sirBase32);
  const simdi = Math.floor(zamanMs / 1000 / TOTP_ADIM);
  for (const adim of [simdi - 1, simdi, simdi + 1]) {
    if (sonAdim != null && adim <= sonAdim) continue;
    if (timingSafeEqual(Buffer.from(hotp(anahtar, adim)), Buffer.from(kod))) return adim;
  }
  return null;
}

export function otpauthAdresi(sirBase32: string, ePosta: string): string {
  const etiket = encodeURIComponent(`GinaHotel:${ePosta}`);
  return `otpauth://totp/${etiket}?secret=${sirBase32}&issuer=GinaHotel&algorithm=SHA1&digits=${TOTP_HANE}&period=${TOTP_ADIM}`;
}

// ── Kurtarma kodları ───────────────────────────────────────────────────
/** 10 kod, "xxxxx-xxxxx" (karışmasın diye 0/O, 1/I yok) */
export function kurtarmaKodlari(adet = 10): string[] {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: adet }, () => {
    const b = randomBytes(10);
    const s = [...b].map((x) => a[x % a.length]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
export function kurtarmaKoduNormal(k: string): string {
  return k.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}
