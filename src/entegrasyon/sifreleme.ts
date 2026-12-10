/**
 * Kimlik bilgilerinin şifrelenmesi (ADR-003, NFR-02). AES-256-GCM.
 * Biçim: "v<sürüm>:<iv b64>:<etiket b64>:<şifreli b64>". Anahtar sürümü sayesinde anahtar döndürülebilir.
 * Anahtarlar: ENTEGRASYON_ANAHTARI_V1 (base64, 32 bayt). Ortam değişkeni → ileride barındırmanın KMS'i.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const AKTIF_SURUM = Number(process.env.ENTEGRASYON_ANAHTAR_SURUMU ?? 1);

function anahtar(surum: number): Buffer {
  const v = process.env[`ENTEGRASYON_ANAHTARI_V${surum}`];
  if (!v) {
    if (process.env.NODE_ENV === 'production') throw new Error(`ENTEGRASYON_ANAHTARI_V${surum} tanımlı değil`);
    return Buffer.alloc(32, 7); // yalnızca geliştirme ve test
  }
  const b = Buffer.from(v, 'base64');
  if (b.length !== 32) throw new Error(`ENTEGRASYON_ANAHTARI_V${surum} 32 bayt olmalı`);
  return b;
}

export function sifrele(acik: Record<string, string>): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', anahtar(AKTIF_SURUM), iv);
  const veri = Buffer.concat([c.update(JSON.stringify(acik), 'utf8'), c.final()]);
  return `v${AKTIF_SURUM}:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${veri.toString('base64')}`;
}

export function coz(metin: string): Record<string, string> {
  const [v, iv, etiket, veri] = metin.split(':');
  const d = createDecipheriv('aes-256-gcm', anahtar(Number(v.slice(1))), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(etiket, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(veri, 'base64')), d.final()]).toString('utf8'));
}

/** Ekranda gösterim için: "sk_live_…a91f" */
export function maskele(deger: string): string {
  return deger.length <= 8 ? '••••' : `${deger.slice(0, 4)}…${deger.slice(-4)}`;
}
