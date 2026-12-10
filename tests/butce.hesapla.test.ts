import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { butceHesapla } from '../src/moduller/butce/hesapla.js';
import { TUM_ANAHTARLAR } from '../src/moduller/butce/anahtarlar.js';
import { ButceGirdiHatasi, type ButceGirdisi, type Seri } from '../src/moduller/butce/tipler.js';

const oku = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));
const girdi: ButceGirdisi = oku('ornek_girdi.json');
// Beklenen değerler: ginahotel-butce skill'inin Excel'i, LibreOffice ile hesaplatılmış hâli.
const excel = oku('ornek_beklenen_excel.json');

const ESLESME: Record<string, string> = {
  CAP_AVAILABLE_RN: 'satisa_acik_oda_gecesi',
  CAP_SOLD_RN: 'satilan_oda_gecesi',
  KPI_OCCUPANCY: 'doluluk',
  KPI_ADR: 'adr',
  KPI_REVPAR: 'revpar',
  R01: 'oda_geliri',
  R02: 'ota_komisyonu',
  RES_NET_ROOM_REVENUE: 'net_oda_geliri',
  R03: 'diger_gelir',
  RES_TOTAL_REVENUE: 'toplam_gelir',
  RES_TOTAL_EXPENSES: 'toplam_gider',
  RES_GROSS_PROFIT: 'brut_kar',
  RES_PROFIT_MARGIN: 'kar_marji',
};

function ayni(gercek: Seri, beklenen: { aylar: (number | null)[]; yil: number | null }) {
  [...gercek.aylar, gercek.yil].forEach((v, i) => {
    const b = [...beklenen.aylar, beklenen.yil][i];
    if (b === null) expect(v).toBeNull();
    else expect(v).toBeCloseTo(b, 6);
  });
}

describe('bütçe hesabı — Excel ile birebir', () => {
  const s = butceHesapla(girdi);

  for (const [anahtar, excelAdi] of Object.entries(ESLESME)) {
    it(`${anahtar} = Excel "${excelAdi}"`, () => ayni(s.satirlar[anahtar], excel[excelAdi]));
  }

  it('her gider kategorisi Excel ile aynı', () => {
    for (const gd of s.giderler) ayni(gd.tutar, excel.giderler[gd.kategori]);
    expect(s.giderler.map((g) => g.kod)).toEqual(['G01', 'G02', 'G03', 'G04', 'G05', 'G07', 'G08', 'G09', 'G10']);
  });

  it('uyarı yok ve her satır kayıtlı bir anahtar', () => {
    expect(s.uyarilar).toEqual([]);
    const kayitli = new Set(TUM_ANAHTARLAR.map((a) => a.anahtar));
    for (const k of Object.keys(s.satirlar)) expect(kayitli.has(k)).toBe(true);
  });
});

describe('bütçe hesabı — kurallar', () => {
  const kopya = (): ButceGirdisi => structuredClone(girdi);

  it('kapalı ayda oranlar null ("–"), gelir 0 (AK-BUD01-3)', () => {
    const s = butceHesapla(girdi);
    expect(s.satirlar.KPI_OCCUPANCY.aylar[0]).toBeNull();
    expect(s.satirlar.R01.aylar[0]).toBe(0);
  });

  it('yıl doluluğu aylık oranların ortalaması değil, toplamlardan', () => {
    const s = butceHesapla(girdi);
    const d = s.satirlar;
    expect(d.KPI_OCCUPANCY.yil).toBeCloseTo(d.CAP_SOLD_RN.yil! / d.CAP_AVAILABLE_RN.yil!, 12);
  });

  it('doluluk %100 üstü reddedilir (AK-BUD01-4)', () => {
    const g = kopya();
    g.aylar[6].doluluk = 120;
    expect(() => butceHesapla(g)).toThrow(ButceGirdiHatasi);
  });

  it('negatif ADR reddedilir', () => {
    const g = kopya();
    g.aylar[6].adr = -1;
    expect(() => butceHesapla(g)).toThrow(/ADR negatif/);
  });

  it('farklı para biriminde kur eksikse hata (PB-03)', () => {
    const g = kopya();
    g.aylar[3].kur = null;
    expect(() => butceHesapla(g)).toThrow(/Nis/);
  });

  it('standart dışı kategori "kategori adayı" olur (S-07)', () => {
    const g = kopya();
    g.giderler!.push({ kategori: 'Resepsiyon personeli', aylik: 100, pb: 'EUR' });
    const s = butceHesapla(g);
    expect(s.giderler.at(-1)!.kategori_adayi).toBe(true);
    expect(s.uyarilar.some((u) => u.includes('kategori adayı'))).toBe(true);
  });

  it('kanal payları %100 değilse uyarı', () => {
    const g = kopya();
    g.kanallar![0].pay = 40;
    expect(butceHesapla(g).uyarilar.some((u) => u.includes('%95.0'))).toBe(true);
  });
});
