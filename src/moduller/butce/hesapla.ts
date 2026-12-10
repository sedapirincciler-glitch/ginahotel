/**
 * Yıllık bütçe hesabı. ginahotel-butce skill'inin Excel formülleriyle birebir aynı sonucu verir
 * (tests/butce.hesapla.test.ts bunu örnek dosya üzerinde doğrular).
 *
 * Kurallar: is-kurallari.md §1–§6.
 *  - Para hesapları Decimal ile yapılır; ara adımda yuvarlama yoktur. Yalnızca satılan oda gecesi tam sayıya yuvarlanır.
 *  - Yıl oranları aylık oranların ortalaması değil, pay ve payda toplamlarından hesaplanır.
 *  - Payda 0 ise oran null döner ("–").
 */
import { Decimal } from 'decimal.js';
import { giderKodu } from './anahtarlar.js';
import { ButceGirdiHatasi, type ButceGirdisi, type ButceSonucu, type GiderSonucu, type ParaBirimi, type Seri } from './tipler.js';

const AY_ADI = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const IZINLI_PB = new Set(['EUR', 'TRY']);
const D0 = new Decimal(0);

function ayGunSayisi(yil: number, ay: number): number {
  return new Date(Date.UTC(yil, ay, 0)).getUTCDate(); // ay: 1..12
}

/** 0,72 ya da 72 → 0.72 */
function oran(deger: number | null | undefined, alan: string): Decimal {
  if (deger == null) return D0;
  let d = new Decimal(deger);
  if (d.gt(1)) d = d.div(100);
  if (d.lt(0) || d.gt(1)) throw new ButceGirdiHatasi(`${alan}: yüzde 0 ile 100 arasında olmalı (gelen: ${deger})`);
  return d;
}

function pb(deger: string | undefined, varsayilan: ParaBirimi, alan: string): ParaBirimi {
  const p = (deger ?? varsayilan).toUpperCase();
  if (!IZINLI_PB.has(p)) throw new ButceGirdiHatasi(`${alan}: para birimi EUR ya da TRY olmalı (PB-01); gelen: ${p}`);
  return p as ParaBirimi;
}

/** 1 EUR = kur TRY. EUR→TRY çarp, TRY→EUR böl. */
function cevir(tutar: Decimal, kaynak: ParaBirimi, hedef: ParaBirimi, kur: Decimal | null): Decimal {
  if (kaynak === hedef) return tutar;
  if (!kur) throw new ButceGirdiHatasi('Kur eksik');
  return kaynak === 'EUR' ? tutar.mul(kur) : tutar.div(kur);
}

const toplam = (xs: Decimal[]) => xs.reduce((a, b) => a.add(b), D0);
const bol = (pay: Decimal, payda: Decimal): number | null => (payda.isZero() ? null : pay.div(payda).toNumber());
const sayi = (x: Decimal) => x.toNumber() || 0; // -0 → 0
const seri = (xs: Decimal[]): Seri => ({ aylar: xs.map(sayi), yil: sayi(toplam(xs)) });
function oranSerisi(pay: Decimal[], payda: Decimal[]): Seri {
  return { aylar: pay.map((p, i) => bol(p, payda[i])), yil: bol(toplam(pay), toplam(payda)) };
}

export function butceHesapla(g: ButceGirdisi): ButceSonucu {
  const uyarilar: string[] = [];
  const o = g.otel ?? ({} as ButceGirdisi['otel']);
  for (const alan of ['ad', 'oda_sayisi', 'yil', 'raporlama_pb'] as const) {
    if (o[alan] == null || o[alan] === '') throw new ButceGirdiHatasi(`otel.${alan} eksik`);
  }
  const oda = Math.trunc(Number(o.oda_sayisi));
  if (oda <= 0) throw new ButceGirdiHatasi("otel.oda_sayisi 0'dan büyük olmalı");
  const rpb = pb(o.raporlama_pb, 'EUR', 'raporlama_pb');
  const adrPb = pb(o.adr_pb, rpb, 'adr_pb');
  const yil = Math.trunc(Number(o.yil));

  if (!Array.isArray(g.aylar) || g.aylar.length !== 12)
    throw new ButceGirdiHatasi(`aylar listesinde 12 ay olmalı (gelen: ${g.aylar?.length ?? 0})`);

  // ---- aylar: doğrulama
  const aylar = g.aylar.map((a, i) => {
    const ad = AY_ADI[i];
    const gun = ayGunSayisi(yil, i + 1);
    const acik = Math.trunc(Number(a.acik_gun ?? 0));
    if (acik < 0 || acik > gun) throw new ButceGirdiHatasi(`${ad}: açık gün 0 ile ${gun} arasında olmalı (gelen: ${acik})`);
    const kapali = new Decimal(a.kapali_oda_gecesi ?? 0);
    if (kapali.lt(0) || kapali.gt(oda * acik))
      throw new ButceGirdiHatasi(`${ad}: kapalı/bakım oda gecesi 0 ile ${oda * acik} arasında olmalı`);
    const doluluk = oran(a.doluluk, `${ad} doluluk`);
    const adr = new Decimal(a.adr ?? 0);
    if (adr.lt(0)) throw new ButceGirdiHatasi(`${ad}: ADR negatif olamaz (AK-BUD01-4)`);
    if (acik === 0 && (doluluk.gt(0) || adr.gt(0)))
      uyarilar.push(`${ad}: otel kapalı (açık gün 0); doluluk ve ADR yok sayılır (AK-BUD01-3).`);
    if (acik > 0 && doluluk.gt(0) && adr.isZero()) uyarilar.push(`${ad}: doluluk var ama ADR 0.`);
    const kur = a.kur ? new Decimal(a.kur) : null;
    return { acik, kapali, doluluk, adr, diger: new Decimal(a.diger_gelir ?? 0), kur };
  });

  // ---- kanallar → ağırlıklı komisyon oranı
  const kanallar = g.kanallar ?? [];
  let komisyonOrani = D0;
  if (kanallar.length === 0) {
    uyarilar.push('Kanal karması girilmedi; OTA komisyonu 0 hesaplanacak (S-24).');
  } else {
    let payToplam = D0;
    for (const k of kanallar) {
      const p = oran(k.pay, `kanal ${k.ad} payı`);
      const c = oran(k.komisyon, `kanal ${k.ad} komisyonu`);
      payToplam = payToplam.add(p);
      komisyonOrani = komisyonOrani.add(p.mul(c));
    }
    if (payToplam.sub(1).abs().gt(0.001))
      uyarilar.push(`Kanal payları toplamı %${payToplam.mul(100).toFixed(1)}; %100 olmalı.`);
  }

  // ---- giderler: doğrulama
  const giderGirdileri = (g.giderler ?? []).map((gd) => {
    if (!gd.kategori) throw new ButceGirdiHatasi('Her gider satırında kategori olmalı');
    const dav = (gd.davranis ?? 'sabit').toLowerCase();
    if (!['sabit', 'degisken', 'değişken'].includes(dav))
      throw new ButceGirdiHatasi(`${gd.kategori}: davranış 'sabit' ya da 'degisken' olmalı`);
    const gpb = pb(gd.pb, rpb, gd.kategori);
    if (gd.aylik == null) throw new ButceGirdiHatasi(`${gd.kategori}: 'aylik' listesi (12 değer) eksik`);
    const degerler = Array.isArray(gd.aylik) ? gd.aylik : Array(12).fill(gd.aylik);
    if (degerler.length !== 12) throw new ButceGirdiHatasi(`${gd.kategori}: 'aylik' listesinde 12 değer olmalı`);
    const tutarlar = degerler.map((v) => new Decimal(v ?? 0));
    if (tutarlar.some((t) => t.lt(0))) uyarilar.push(`${gd.kategori}: negatif tutar var; iade/düzeltme olarak kabul edildi.`);
    const standart = giderKodu(gd.kategori);
    const kategoriAdayi = !standart && !gd.kod;
    if (kategoriAdayi)
      uyarilar.push(`'${gd.kategori}' standart kategori listesinde yok; kategori adayı olarak işaretlendi (S-07).`);
    return {
      kod: gd.kod ?? standart ?? 'G9x',
      kategori: gd.kategori,
      davranis: (dav === 'sabit' ? 'sabit' : 'degisken') as 'sabit' | 'degisken',
      pb: gpb,
      tutarlar,
      kategoriAdayi,
    };
  });

  const kurGerekli = adrPb !== rpb || giderGirdileri.some((gd) => gd.pb !== rpb);
  if (kurGerekli) {
    const eksik = aylar.flatMap((a, i) => (a.kur ? [] : [AY_ADI[i]]));
    if (eksik.length)
      throw new ButceGirdiHatasi(
        `Farklı para birimi var; şu aylar için bütçe kuru (1 EUR = ? TRY) gerekli (PB-03): ${eksik.join(', ')}`,
      );
  }

  // ---- hesap
  const acikOG = aylar.map((a) => new Decimal(oda * a.acik).sub(a.kapali));
  // Excel ROUND = yarımda sıfırdan uzağa; Decimal.ROUND_HALF_UP aynı davranır.
  const satilan = aylar.map((a, i) => acikOG[i].mul(a.doluluk).toDecimalPlaces(0, Decimal.ROUND_HALF_UP));
  const odaGeliri = aylar.map((a, i) => cevir(a.adr.mul(satilan[i]), adrPb, rpb, a.kur));
  const komisyon = odaGeliri.map((r) => r.mul(komisyonOrani).neg());
  const netOda = odaGeliri.map((r, i) => r.add(komisyon[i]));
  const diger = aylar.map((a) => a.diger);
  const gelir = netOda.map((n, i) => n.add(diger[i]));

  const giderler: GiderSonucu[] = [];
  const giderSatirlari = giderGirdileri.map((gd) => {
    const t = gd.tutarlar.map((v, i) => {
      const yerel = gd.davranis === 'degisken' ? v.mul(satilan[i]) : v;
      return cevir(yerel, gd.pb, rpb, aylar[i].kur);
    });
    giderler.push({ kod: gd.kod, kategori: gd.kategori, davranis: gd.davranis, kategori_adayi: gd.kategoriAdayi, tutar: seri(t) });
    return t;
  });
  const gider = aylar.map((_, i) => toplam(giderSatirlari.map((s) => s[i])));
  const kar = gelir.map((x, i) => x.sub(gider[i]));

  const satirlar: Record<string, Seri> = {
    CAP_OPEN_DAYS: seri(aylar.map((a) => new Decimal(a.acik))),
    CAP_CLOSED_RN: seri(aylar.map((a) => a.kapali)),
    CAP_AVAILABLE_RN: seri(acikOG),
    CAP_SOLD_RN: seri(satilan),
    KPI_OCCUPANCY: oranSerisi(satilan, acikOG),
    KPI_ADR: oranSerisi(odaGeliri, satilan),
    KPI_REVPAR: oranSerisi(odaGeliri, acikOG),
    R01: seri(odaGeliri),
    R02: seri(komisyon),
    R03: seri(diger),
    RES_NET_ROOM_REVENUE: seri(netOda),
    RES_TOTAL_REVENUE: seri(gelir),
    RES_TOTAL_EXPENSES: seri(gider),
    RES_GROSS_PROFIT: seri(kar),
    RES_PROFIT_MARGIN: oranSerisi(kar, gelir),
  };
  return { otel: o, raporlama_pb: rpb, satirlar, giderler, uyarilar };
}
