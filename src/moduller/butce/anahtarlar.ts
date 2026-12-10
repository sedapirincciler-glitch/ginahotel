/**
 * Bütçe kalem ve KPI anahtarları — TEK KAYNAK.
 *
 * Kurallar:
 *  - Bir anahtar yayımlandıktan sonra ADI ve ANLAMI değişmez, silinmez. Gerekirse `kullanimdan_kalkti` işaretlenir.
 *  - Yeni anahtar eklenince ANAHTAR_SURUMU bir artar.
 *  - R01..R03 ve G01..G12 kodları bütçe Excel'inin "Aktarım" sayfasında zaten kullanılıyor; dokunulmaz.
 *  - Bütçe skill'inin Excel üreticisi de bu listeyi kullanır (anahtarlar.json olarak dışa verilir).
 *
 * Kaynak: references/is-kurallari.md (ginahotel-butce skill), Is_Analisti_Faz1_Spec.md §A2, §A4.
 */

export const ANAHTAR_SURUMU = 1;

export type AnahtarTuru = 'kapasite' | 'kpi' | 'gelir' | 'gelir_indirimi' | 'gider' | 'sonuc';
export type Birim = 'gun' | 'oda_gecesi' | 'oran' | 'para';

export interface AnahtarTanimi {
  anahtar: string;
  ad: string;
  tur: AnahtarTuru;
  birim: Birim;
  /** Yıl (ve hafta/ay toplamı) nasıl hesaplanır: 'topla' ya da pay/payda anahtarlarından oran */
  toplama: 'topla' | { pay: string; payda: string };
  kural?: string;
  kullanimdan_kalkti?: boolean;
}

export const KAPASITE_KPI_SONUC: AnahtarTanimi[] = [
  { anahtar: 'CAP_OPEN_DAYS', ad: 'Açık gün', tur: 'kapasite', birim: 'gun', toplama: 'topla' },
  { anahtar: 'CAP_CLOSED_RN', ad: 'Planlı kapalı/bakım oda gecesi', tur: 'kapasite', birim: 'oda_gecesi', toplama: 'topla' },
  { anahtar: 'CAP_AVAILABLE_RN', ad: 'Satışa açık oda gecesi', tur: 'kapasite', birim: 'oda_gecesi', toplama: 'topla', kural: 'oda × açık gün − kapalı oda gecesi' },
  { anahtar: 'CAP_SOLD_RN', ad: 'Satılan oda gecesi', tur: 'kapasite', birim: 'oda_gecesi', toplama: 'topla', kural: 'ROUND(açık OG × doluluk)' },
  { anahtar: 'KPI_OCCUPANCY', ad: 'Doluluk', tur: 'kpi', birim: 'oran', toplama: { pay: 'CAP_SOLD_RN', payda: 'CAP_AVAILABLE_RN' }, kural: 'KPI-01' },
  { anahtar: 'KPI_ADR', ad: 'ADR', tur: 'kpi', birim: 'para', toplama: { pay: 'R01', payda: 'CAP_SOLD_RN' }, kural: 'KPI-02, vergi hariç' },
  { anahtar: 'KPI_REVPAR', ad: 'RevPAR', tur: 'kpi', birim: 'para', toplama: { pay: 'R01', payda: 'CAP_AVAILABLE_RN' }, kural: 'KPI-03' },
  { anahtar: 'RES_NET_ROOM_REVENUE', ad: 'Net oda geliri', tur: 'sonuc', birim: 'para', toplama: 'topla', kural: 'KPI-05: R01 + R02 (R02 negatif)' },
  { anahtar: 'RES_TOTAL_REVENUE', ad: 'Toplam gelir', tur: 'sonuc', birim: 'para', toplama: 'topla' },
  { anahtar: 'RES_TOTAL_EXPENSES', ad: 'Toplam gider', tur: 'sonuc', birim: 'para', toplama: 'topla' },
  { anahtar: 'RES_GROSS_PROFIT', ad: 'Brüt kâr', tur: 'sonuc', birim: 'para', toplama: 'topla' },
  { anahtar: 'RES_PROFIT_MARGIN', ad: 'Kâr marjı', tur: 'sonuc', birim: 'oran', toplama: { pay: 'RES_GROSS_PROFIT', payda: 'RES_TOTAL_REVENUE' } },
];

export const GELIR_KALEMLERI: AnahtarTanimi[] = [
  { anahtar: 'R01', ad: 'Oda geliri (brüt)', tur: 'gelir', birim: 'para', toplama: 'topla', kural: 'ADR × satılan OG; vergi hariç' },
  { anahtar: 'R02', ad: 'OTA komisyonu', tur: 'gelir_indirimi', birim: 'para', toplama: 'topla', kural: 'Gelirden düşülür, gider değildir (negatif)' },
  { anahtar: 'R03', ad: 'Diğer gelir', tur: 'gelir', birim: 'para', toplama: 'topla' },
];

/** Spec §A4.4 Öneri listesi (S-07: Cenk teyit edecek). Yeme-içme kategorisi yoktur. */
export const GIDER_KATEGORILERI: AnahtarTanimi[] = [
  ['G01', 'Housekeeping personeli'],
  ['G02', 'Temizlik malzemesi ve çamaşır'],
  ['G03', 'Enerji ve su'],
  ['G04', 'Kira / bina'],
  ['G05', 'Bakım ve onarım'],
  ['G06', 'Self-servis giriş ve check-in hizmetleri'],
  ['G07', 'Yazılım ve abonelikler'],
  ['G08', 'Pazarlama'],
  ['G09', 'Sigorta'],
  ['G10', 'Muhasebe ve danışmanlık'],
  ['G11', 'Vergi ve harçlar'],
  ['G12', 'Diğer'],
].map(([anahtar, ad]) => ({ anahtar, ad, tur: 'gider' as const, birim: 'para' as const, toplama: 'topla' as const }));

export const TUM_ANAHTARLAR: AnahtarTanimi[] = [...KAPASITE_KPI_SONUC, ...GELIR_KALEMLERI, ...GIDER_KATEGORILERI];

const ADDAN_KOD = new Map(GIDER_KATEGORILERI.map((k) => [k.ad, k.anahtar]));

/** Standart kategori adından kodu bulur; yoksa undefined (kategori adayı). */
export function giderKodu(kategoriAdi: string): string | undefined {
  return ADDAN_KOD.get(kategoriAdi);
}
