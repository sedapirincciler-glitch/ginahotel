/**
 * Bütçe kaydetme, güncelleme, onaylama ve revizyon (spec §A4.7 VER-01..04).
 *  - VER-01: otel × yıl için tek bütçe, aynı anda tek aktif versiyon.
 *  - VER-02: taslak → onaylı; onaylı bütçe kilitlidir. Yalnızca otel sahibi onaylar (rol kontrolü API'de: budget.approve).
 *  - VER-03: onaylı bütçe değişecekse gerekçeli yeni versiyon (no + 1); önceki versiyon arşivlenir, silinmez.
 */
import { tx, type Db, type Tx } from '../../db.js';
import { calculateBudget, type ApiInput } from '../../api/v1/budgets.js';
import { TUM_ANAHTARLAR } from './anahtarlar.js';

export class IsHatasi extends Error {
  constructor(public kod: 'bulunamadi' | 'cakisma' | 'kilitli', mesaj: string) { super(mesaj); }
}

export type BudgetBody = Omit<ApiInput, 'hotel'> & { adr_currency?: 'EUR' | 'TRY' };

interface Otel { id: string; ad: string; oda_sayisi: number; raporlama_pb: 'EUR' | 'TRY' }

async function otelGetir(c: Tx, otelId: string): Promise<Otel> {
  const r = await c.query('select id, ad, oda_sayisi, raporlama_pb from otel where id = $1', [otelId]);
  if (!r.rowCount) throw new IsHatasi('bulunamadi', 'Otel bulunamadı');
  return r.rows[0];
}

/** Otel bilgisi her zaman otel kaydından gelir; istek yalnızca ay, kanal ve gider verir. */
function hesapla(otel: Otel, yil: number, body: BudgetBody) {
  const girdi: ApiInput = {
    hotel: { name: otel.ad, year: yil, room_count: otel.oda_sayisi, reporting_currency: otel.raporlama_pb, adr_currency: body.adr_currency ?? otel.raporlama_pb },
    months: body.months, channels: body.channels, expenses: body.expenses,
  };
  return { girdi, sonuc: calculateBudget(girdi) }; // iş kuralı hatası ButceGirdiHatasi fırlatır
}

const AD = new Map(TUM_ANAHTARLAR.map((k) => [k.anahtar, k]));

/** Aktarım biçimi: R01..R03 ve gider kalemleri, ay başına bir satır. */
async function kalemleriYaz(c: Tx, versiyonId: string, otelId: string, girdi: ApiInput, sonuc: ReturnType<typeof calculateBudget>) {
  await c.query('delete from butce_kalemi where versiyon_id = $1', [versiyonId]);
  const satirlar: unknown[][] = [];
  for (const kod of ['R01', 'R02', 'R03']) {
    const k = AD.get(kod)!;
    sonuc.lines[kod].months.forEach((t, i) => {
      const m = girdi.months[i];
      const doluluk = kod === 'R01' && m.occupancy != null ? (m.occupancy > 1 ? m.occupancy / 100 : m.occupancy) : null;
      satirlar.push([versiyonId, otelId, i + 1, kod, k.ad, k.tur, t, sonuc.currency, doluluk, kod === 'R01' ? m.adr ?? null : null]);
    });
  }
  for (const g of sonuc.expenses) {
    g.amount.months.forEach((t, i) => satirlar.push([versiyonId, otelId, i + 1, g.code, g.category, 'gider', t, sonuc.currency, null, null]));
  }
  for (const s of satirlar) {
    await c.query(
      `insert into butce_kalemi (versiyon_id, otel_id, ay, kalem_kodu, kalem_adi, tur, tutar, para_birimi, hedef_doluluk, hedef_adr)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (versiyon_id, kalem_kodu, ay) do update set tutar = butce_kalemi.tutar + excluded.tutar`, s);
    // Aynı koda düşen iki gider satırı (ör. iki "Diğer") toplanır.
  }
}

export async function otelOlustur(db: Db, o: { name: string; room_count: number; reporting_currency: 'EUR' | 'TRY' }) {
  const r = await db.query('insert into otel (ad, oda_sayisi, raporlama_pb) values ($1,$2,$3) returning id', [o.name, o.room_count, o.reporting_currency]);
  return r.rows[0].id as string;
}

export async function butceOlustur(db: Db, otelId: string, yil: number, body: BudgetBody, kim?: string, kimId?: string) {
  return tx(db, [otelId], async (c) => {
    const otel = await otelGetir(c, otelId);
    const var_ = await c.query('select id from butce where otel_id = $1 and yil = $2', [otelId, yil]);
    if (var_.rowCount) throw new IsHatasi('cakisma', `Bu otelin ${yil} bütçesi zaten var (VER-01). Taslağı güncelleyin ya da revizyon açın.`);
    const { girdi, sonuc } = hesapla(otel, yil, body);
    const b = await c.query('insert into butce (otel_id, yil) values ($1,$2) returning id', [otelId, yil]);
    const butceId = b.rows[0].id;
    const v = await c.query(
      `insert into butce_versiyonu (butce_id, otel_id, no, durum, anahtar_surumu, raporlama_pb, girdi, sonuc, uyarilar, olusturan, olusturan_id)
       values ($1,$2,1,'taslak',$3,$4,$5,$6,$7,$8,$9) returning id`,
      [butceId, otelId, sonuc.key_version, sonuc.currency, girdi, sonuc, JSON.stringify(sonuc.warnings), kim ?? null, kimId ?? null]);
    await kalemleriYaz(c, v.rows[0].id, otelId, girdi, sonuc);
    return butceId as string;
  });
}

async function aktifVersiyon(c: Tx, butceId: string) {
  const r = await c.query(
    `select v.*, b.yil from butce_versiyonu v join butce b on b.id = v.butce_id
     where v.butce_id = $1 and v.durum in ('taslak','onayli') for update of v`, [butceId]);
  if (!r.rowCount) throw new IsHatasi('bulunamadi', 'Bütçe bulunamadı');
  return r.rows[0];
}

/** Bütçenin oteli. API önce bunu bulur, oturumdaki üyelikle karşılaştırır (ADR-006), sonra RLS'li işlem açılır. */
export async function butceOteli(db: Db, butceId: string): Promise<string> {
  const r = await db.query('select otel_id from butce where id = $1', [butceId]).catch(() => ({ rowCount: 0, rows: [] as any[] }));
  if (!r.rowCount) throw new IsHatasi('bulunamadi', 'Bütçe bulunamadı');
  return r.rows[0].otel_id;
}

export async function taslakGuncelle(db: Db, butceId: string, body: BudgetBody) {
  const otelId = await butceOteli(db, butceId);
  return tx(db, [otelId], async (c) => {
    const v = await aktifVersiyon(c, butceId);
    if (v.durum !== 'taslak') throw new IsHatasi('kilitli', 'Bütçe onaylandı ve kilitli (VER-02). Değişiklik için gerekçeli revizyon açın (VER-03).');
    const { girdi, sonuc } = hesapla(await otelGetir(c, otelId), v.yil, body);
    await c.query(
      `update butce_versiyonu set girdi=$2, sonuc=$3, uyarilar=$4, anahtar_surumu=$5, raporlama_pb=$6, guncellendi=now() where id=$1`,
      [v.id, girdi, sonuc, JSON.stringify(sonuc.warnings), sonuc.key_version, sonuc.currency]);
    await kalemleriYaz(c, v.id, otelId, girdi, sonuc);
  });
}

export async function onayla(db: Db, butceId: string, onaylayan: string, onaylayanId?: string) {
  const otelId = await butceOteli(db, butceId);
  return tx(db, [otelId], async (c) => {
    const v = await aktifVersiyon(c, butceId);
    if (v.durum === 'onayli') throw new IsHatasi('cakisma', 'Bütçe zaten onaylı');
    await c.query("update butce_versiyonu set durum='onayli', onaylayan=$2, onaylayan_id=$3, onay_zamani=now(), guncellendi=now() where id=$1", [v.id, onaylayan, onaylayanId ?? null]);
  });
}

export async function revizyonAc(db: Db, butceId: string, r: { reason: string; requested_by: string; created_by?: string; created_by_id?: string }, body?: BudgetBody) {
  const otelId = await butceOteli(db, butceId);
  return tx(db, [otelId], async (c) => {
    const v = await aktifVersiyon(c, butceId);
    if (v.durum !== 'onayli') throw new IsHatasi('cakisma', 'Revizyon yalnızca onaylı bütçeye açılır; taslağı doğrudan güncelleyin.');
    const eski: ApiInput = v.girdi;
    const yeniBody: BudgetBody = body ?? { months: eski.months, channels: eski.channels, expenses: eski.expenses, adr_currency: eski.hotel.adr_currency };
    const { girdi, sonuc } = hesapla(await otelGetir(c, otelId), v.yil, yeniBody);
    await c.query("update butce_versiyonu set durum='arsiv', guncellendi=now() where id=$1", [v.id]);
    const n = await c.query(
      `insert into butce_versiyonu (butce_id, otel_id, no, durum, anahtar_surumu, raporlama_pb, girdi, sonuc, uyarilar, olusturan, revizyon_nedeni, revizyon_talep_eden, olusturan_id)
       values ($1,$2,$3,'taslak',$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [butceId, otelId, v.no + 1, sonuc.key_version, sonuc.currency, girdi, sonuc, JSON.stringify(sonuc.warnings), r.created_by ?? null, r.reason, r.requested_by, r.created_by_id ?? null]);
    await kalemleriYaz(c, n.rows[0].id, otelId, girdi, sonuc);
    return v.no + 1;
  });
}

const DURUM = { taslak: 'draft', onayli: 'approved', arsiv: 'archived' } as const;

export async function butceGetir(db: Db, butceId: string) {
  const otelId = await butceOteli(db, butceId);
  return tx(db, [otelId], async (c) => {
    const r = await c.query(
      `select b.id, b.otel_id, b.yil, v.no, v.durum, v.anahtar_surumu, v.raporlama_pb, v.girdi, v.sonuc, v.onaylayan, v.onay_zamani, v.revizyon_nedeni, v.revizyon_talep_eden
       from butce b join butce_versiyonu v on v.butce_id = b.id where b.id = $1 order by v.no`, [butceId]);
    const aktif = r.rows.find((x) => x.durum !== 'arsiv');
    return {
      id: butceId, hotel_id: otelId, year: aktif.yil,
      active_version: {
        number: aktif.no, status: DURUM[aktif.durum as keyof typeof DURUM], key_version: aktif.anahtar_surumu, currency: aktif.raporlama_pb,
        approved_by: aktif.onaylayan, approved_at: aktif.onay_zamani, input: aktif.girdi, result: aktif.sonuc,
      },
      versions: r.rows.map((x) => ({ number: x.no, status: DURUM[x.durum as keyof typeof DURUM], approved_by: x.onaylayan, approved_at: x.onay_zamani, revision_reason: x.revizyon_nedeni, revision_requested_by: x.revizyon_talep_eden })),
    };
  });
}

/** Excel "Aktarım" sayfasıyla aynı uzun biçim. */
export async function kalemler(db: Db, butceId: string) {
  const otelId = await butceOteli(db, butceId);
  return tx(db, [otelId], async (c) => (await c.query(
    `select k.ay as month, k.kalem_kodu as code, k.kalem_adi as name, k.tur as type, k.tutar as amount, k.para_birimi as currency,
            k.hedef_doluluk as target_occupancy, k.hedef_adr as target_adr
     from butce_kalemi k join butce_versiyonu v on v.id = k.versiyon_id
     where v.butce_id = $1 and v.durum in ('taslak','onayli') order by k.kalem_kodu, k.ay`, [butceId])).rows);
}
