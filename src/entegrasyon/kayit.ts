/**
 * Ortak kayıt defteri (ADR-003): alan + sağlayıcı → adaptör üreticisi.
 * Her alanın adaptör tipi kendi sözleşmesidir (src/entegrasyon/sozlesmeler, kanal için src/moduller/kanal/tipler.ts).
 */
export type Alan =
  | 'kanal_yoneticisi' | 'pms' | 'odeme' | 'efatura' | 'kbs' | 'tga' | 'mesaj' | 'eposta' | 'kur' | 'muhasebe'
  | 'kimlik_dogrulama' | 'kilit' | 'llm' | 'ses' | 'rakip_fiyat' | 'etkinlik' | 'yorum' | 'wifi';

export interface SaglayiciBilgisi {
  alan: Alan;
  saglayici: string;
  ad: string;
  /** Bağlantı kurulurken istenecek kimlik bilgisi alanları (ör. apiKey, secretKey) */
  kimlikAlanlari: string[];
  sandboxVar: boolean;
  /** Veri hangi ülkede işleniyor — KVKK yurt dışı aktarım envanteri */
  veriKonumu: 'TR' | 'yurt_disi' | 'bilinmiyor';
}

interface Kayit<T> { bilgi: SaglayiciBilgisi; uret: () => T }

const YASAK = new Set(['hotelrunner']); // 25 Kasım kararı — her alanda
const kayitlar = new Map<string, Kayit<unknown>>();
const k = (alan: Alan, saglayici: string) => `${alan}:${saglayici.toLowerCase()}`;

export function kaydet<T>(bilgi: SaglayiciBilgisi, uret: () => T) {
  if (YASAK.has(bilgi.saglayici.toLowerCase())) throw new Error(`${bilgi.saglayici} entegrasyonu yazılmaz (karar, 25 Kasım 2026)`);
  kayitlar.set(k(bilgi.alan, bilgi.saglayici), { bilgi, uret });
}

export function al<T>(alan: Alan, saglayici: string): T {
  const r = kayitlar.get(k(alan, saglayici));
  if (!r) throw new Error(`Kayıtlı adaptör yok: ${alan}/${saglayici}`);
  return r.uret() as T;
}

export function bilgi(alan: Alan, saglayici: string): SaglayiciBilgisi | undefined {
  return kayitlar.get(k(alan, saglayici))?.bilgi;
}

export function katalog(): SaglayiciBilgisi[] {
  return [...kayitlar.values()].map((r) => r.bilgi);
}
