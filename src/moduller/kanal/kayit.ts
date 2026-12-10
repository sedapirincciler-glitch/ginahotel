import type { ChannelManagerAdapter } from './tipler.js';

/** Adaptör kayıt defteri. Yeni kanal yöneticisi = yeni adaptör + burada bir satır. */
const adaptorler = new Map<string, () => ChannelManagerAdapter>();

const YASAK = new Set(['hotelrunner']); // 25 Kasım kararı: HotelRunner ile entegrasyon yok

export function adaptorKaydet(saglayici: string, uret: () => ChannelManagerAdapter) {
  const s = saglayici.toLowerCase();
  if (YASAK.has(s)) throw new Error(`${saglayici} adaptörü yazılmaz (karar, 25 Kasım 2026)`);
  adaptorler.set(s, uret);
}

export function adaptorAl(saglayici: string): ChannelManagerAdapter {
  const u = adaptorler.get(saglayici.toLowerCase());
  if (!u) throw new Error(`Kayıtlı kanal yöneticisi adaptörü yok: ${saglayici}`);
  return u();
}

export function kayitliSaglayicilar(): string[] {
  return [...adaptorler.keys()];
}
