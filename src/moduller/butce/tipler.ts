/** Bütçe girdisi. Biçim, ginahotel-butce skill'inin girdi JSON'uyla aynıdır (references/girdi-bicimi.md). */

export type ParaBirimi = 'EUR' | 'TRY';

export interface ButceGirdisi {
  otel: {
    ad: string;
    yil: number;
    oda_sayisi: number;
    raporlama_pb: ParaBirimi;
    adr_pb?: ParaBirimi;
    versiyon?: number;
    durum?: 'Taslak' | 'Onaylandı';
    hazirlayan?: string;
    tarih?: string;
  };
  /** Tam 12 eleman, Ocak → Aralık */
  aylar: Array<{
    acik_gun: number;
    kapali_oda_gecesi?: number;
    /** 72 ya da 0.72 */
    doluluk?: number;
    adr?: number;
    diger_gelir?: number;
    /** 1 EUR = ? TRY */
    kur?: number | null;
  }>;
  kanallar?: Array<{ ad: string; pay: number; komisyon: number }>;
  giderler?: Array<{
    kategori: string;
    davranis?: 'sabit' | 'degisken' | 'değişken';
    pb?: ParaBirimi;
    aylik: number[] | number;
    kod?: string;
    not?: string;
  }>;
  varsayimlar?: unknown[];
  kararlar?: unknown[];
  acik_sorular?: unknown[];
}

/** 12 ay + yıl. Tanımsız oran (payda 0) null'dır; ekranda "–" gösterilir. */
export interface Seri {
  aylar: (number | null)[];
  yil: number | null;
}

export interface GiderSonucu {
  kod: string;
  kategori: string;
  davranis: 'sabit' | 'degisken';
  kategori_adayi: boolean;
  tutar: Seri;
}

export interface ButceSonucu {
  otel: ButceGirdisi['otel'];
  raporlama_pb: ParaBirimi;
  /** Anahtar → seri. Anahtarlar `anahtarlar.ts` içindedir. */
  satirlar: Record<string, Seri>;
  giderler: GiderSonucu[];
  uyarilar: string[];
}

export class ButceGirdiHatasi extends Error {}
