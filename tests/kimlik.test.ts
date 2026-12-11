/**
 * Giriş, 2FA (doğrulama uygulaması), roller, otel ayrımı ve RLS (ADR-006, K-01..K-06).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { tx, type Db } from '../src/db.js';
import { base32, base32Coz, hotp, totp, totpDogrula } from '../src/moduller/kimlik/kripto.js';
import { izinli, rolAtayabilir } from '../src/moduller/kimlik/yetki.js';
import { davetleGiris, geciciDb, yeniKullaniciGiris, yetki, type TestKullanici } from './yardimci.js';

describe('TOTP (RFC 6238 test vectors)', () => {
  const sir = base32(Buffer.from('12345678901234567890'));
  it('base32 round trip', () => {
    expect(sir).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Coz(sir).toString()).toBe('12345678901234567890');
  });
  it('matches the RFC 6238 SHA-1 vectors', () => {
    const k = Buffer.from('12345678901234567890');
    expect(hotp(k, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(hotp(k, Math.floor(1111111109 / 30), 8)).toBe('07081804');
    expect(hotp(k, Math.floor(2000000000 / 30), 8)).toBe('69279037');
  });
  it('accepts ±1 step, refuses reuse and older codes (K-04)', () => {
    const t = 1_800_000_000_000;
    const kod = totp(sir, t);
    const adim = totpDogrula(sir, kod, null, t);
    expect(adim).toBe(Math.floor(t / 1000 / 30));
    expect(totpDogrula(sir, kod, adim, t)).toBeNull();             // aynı kod tekrar
    expect(totpDogrula(sir, totp(sir, t - 30_000), null, t)).not.toBeNull(); // saat kayması
    expect(totpDogrula(sir, totp(sir, t - 90_000), null, t)).toBeNull();     // çok eski
    expect(totpDogrula(sir, 'abcdef', null, t)).toBeNull();
  });
});

describe('role matrix', () => {
  it('only the owner approves budgets; staff sees no financials', () => {
    expect(izinli('sahip', 'budget.approve')).toBe(true);
    expect(izinli('danisman', 'budget.approve')).toBe(false);
    expect(izinli('personel', 'budget.read')).toBe(false);
    expect(izinli('personel', 'reservations.write')).toBe(true);
    expect(rolAtayabilir({ rol: 'danisman', yonetici: false }, 'sahip')).toBe(false);
    expect(rolAtayabilir({ rol: 'danisman', yonetici: false }, 'personel')).toBe(true);
  });
});

/** Son kullanılan adımdan sonraki, şu an hâlâ geçerli kod (30 sn sınırına denk gelse de) */
const sonrakiKod = (sir: string, son: number) => hotp(base32Coz(sir), Math.max(son + 1, Math.floor(Date.now() / 30_000)));

let db: Db, kapat: () => Promise<void>, app: Awaited<ReturnType<typeof buildApp>>;
let cenk: TestKullanici;
const ornekButce = {
  months: Array.from({ length: 12 }, (_, i) => ({ open_days: i >= 4 && i <= 9 ? 30 : 0, closed_room_nights: 0, occupancy: 0.6, adr: 150, other_revenue: 0, fx_rate: 50 })),
  channels: [{ name: 'Direkt', share: 1, commission: 0 }],
  expenses: [{ category: 'Personel', behavior: 'fixed', currency: 'TRY', monthly: Array(12).fill(100000) }],
};

beforeAll(async () => {
  ({ db, kapat } = await geciciDb('kimlik'));
  app = await buildApp({ db, hizSiniri: { genel: 10_000, giris: 10_000 } });
  cenk = await yeniKullaniciGiris(app, db, { email: 'cenk@ginahotel.test', name: 'Cenk', admin: true });
});
afterAll(async () => { await app?.close(); await kapat?.(); });

describe('login and 2FA (K-01..K-04)', () => {
  it('wrong password and unknown email give the same answer (K-03)', async () => {
    const a = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'cenk@ginahotel.test', password: 'yanlis-sifre-0000' } });
    const b = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'yok@ginahotel.test', password: 'yanlis-sifre-0000' } });
    expect(a.statusCode).toBe(401); expect(b.statusCode).toBe(401);
    expect(a.json()).toEqual(b.json());
    await db.query("update kullanici set basarisiz_deneme = 0 where e_posta = 'cenk@ginahotel.test'");
  });

  it('setup token cannot be used as a session; wrong first code is refused (K-01)', async () => {
    await (await import('../src/moduller/kimlik/depo.js')).kullaniciOlustur(db, { ePosta: 'yeni@ginahotel.test', ad: 'Yeni', sifre: 'cok-gizli-sifre-123' });
    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'yeni@ginahotel.test', password: 'cok-gizli-sifre-123' } });
    expect(l.json().status).toBe('mfa_setup_required');
    const st = l.json().setup_token;
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(st) })).statusCode).toBe(401);
    const s = await app.inject({ method: 'POST', url: '/v1/auth/mfa/setup', payload: { setup_token: st } });
    expect(s.json().otpauth_url).toMatch(/^otpauth:\/\/totp\/GinaHotel%3Ayeni%40ginahotel\.test\?secret=[A-Z2-7]+&issuer=GinaHotel/);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/activate', payload: { setup_token: st, code: '000000' } })).statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/mfa/activate', payload: { setup_token: st, code: totp(s.json().secret) } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().recovery_codes).toHaveLength(10);
    // kurulum belirteci tek kullanımlık
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/setup', payload: { setup_token: st } })).statusCode).toBe(401);
  });

  it('after 2FA is on: login asks for the code; the same code cannot be reused (K-04)', async () => {
    const me = await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(cenk.token) });
    expect(me.json()).toMatchObject({ email: 'cenk@ginahotel.test', is_platform_admin: true });

    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: cenk.email, password: cenk.password } });
    expect(l.json().status).toBe('mfa_required');
    const son = Number((await db.query("select totp_son_adim from kullanici where e_posta = 'cenk@ginahotel.test'")).rows[0].totp_son_adim);
    const kullanilmis = hotp(base32Coz(cenk.secret), son); // en son kabul edilen kod
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: l.json().mfa_token, code: kullanilmis } })).statusCode).toBe(401);
    const v = await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: l.json().mfa_token, code: sonrakiKod(cenk.secret, son) } });
    expect(v.statusCode).toBe(200);
    expect(v.json().token).toMatch(/^gh_/);
    await db.query("update kullanici set basarisiz_deneme = 0 where e_posta = 'cenk@ginahotel.test'");
  });

  it('a recovery code works exactly once', async () => {
    const kod = cenk.recoveryCodes[0];
    const giris = async () => (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: cenk.email, password: cenk.password } })).json().mfa_token;
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: await giris(), code: kod.toUpperCase() } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: await giris(), code: kod } })).statusCode).toBe(401);
    await db.query("update kullanici set basarisiz_deneme = 0 where e_posta = 'cenk@ginahotel.test'");
  });

  it('5 wrong passwords lock the account for 15 minutes, even for the right password (K-02)', async () => {
    const u = await yeniKullaniciGiris(app, db, { email: 'kilit@ginahotel.test', name: 'Kilit' });
    for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: 'yanlis-sifre-0000' } });
    expect((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: u.password } })).statusCode).toBe(401);
    await db.query("update kullanici set kilit_bitis = now() - interval '1 second' where e_posta = $1", [u.email]);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: u.password } })).statusCode).toBe(200);
  });

  it('logout ends the session; password change ends all sessions (K-06)', async () => {
    const u = await yeniKullaniciGiris(app, db, { email: 'cikis@ginahotel.test', name: 'Çıkış' });
    expect((await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: yetki(u.token) })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(u.token) })).statusCode).toBe(401);

    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: u.password } });
    const son = Number((await db.query('select totp_son_adim from kullanici where e_posta = $1', [u.email])).rows[0].totp_son_adim);
    const v = await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: l.json().mfa_token, code: sonrakiKod(u.secret, son) } });
    const t = v.json().token;
    expect((await app.inject({ method: 'POST', url: '/v1/auth/password', headers: yetki(t), payload: { current_password: u.password, new_password: 'kisa' } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/password', headers: yetki(t), payload: { current_password: u.password, new_password: 'yepyeni-sifre-456' } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(t) })).statusCode).toBe(401);
  });

  it('admin can reset a lost 2FA; the user must set it up again', async () => {
    const u = await yeniKullaniciGiris(app, db, { email: 'telefon@ginahotel.test', name: 'Telefon' });
    const me = (await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(u.token) })).json();
    expect((await app.inject({ method: 'POST', url: `/v1/users/${me.id}/mfa/reset`, headers: yetki(u.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/v1/users/${me.id}/mfa/reset`, headers: yetki(cenk.token) })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(u.token) })).statusCode).toBe(401);
    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: u.password } });
    expect(l.json().status).toBe('mfa_setup_required');
  });
});

describe('roles and hotel isolation', () => {
  let otelA: string, otelB: string, butceA: string;
  let sahipA: TestKullanici, personelA: TestKullanici, sahipB: TestKullanici;

  it('only a GinaHotel admin creates hotels; the creator joins as consultant', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/hotels', headers: yetki(cenk.token), payload: { name: 'Otel A', room_count: 12, reporting_currency: 'EUR' } });
    expect(r.statusCode).toBe(201);
    otelA = r.json().id;
    otelB = (await app.inject({ method: 'POST', url: '/v1/hotels', headers: yetki(cenk.token), payload: { name: 'Otel B', room_count: 20, reporting_currency: 'TRY' } })).json().id;
    const me = (await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(cenk.token) })).json();
    expect(me.memberships).toEqual(expect.arrayContaining([{ hotel_id: otelA, hotel_name: 'Otel A', role: 'consultant' }]));
    const baskasi = await yeniKullaniciGiris(app, db, { email: 'herhangi@ginahotel.test', name: 'Herhangi' });
    expect((await app.inject({ method: 'POST', url: '/v1/hotels', headers: yetki(baskasi.token), payload: { name: 'X', room_count: 1, reporting_currency: 'EUR' } })).statusCode).toBe(403);
  });

  it('invite: owner sets a password and 2FA, then sees the hotel as owner', async () => {
    const m = await app.inject({ method: 'POST', url: `/v1/hotels/${otelA}/members`, headers: yetki(cenk.token), payload: { email: 'sahip@otela.test', name: 'Ayşe Sahip', role: 'owner' } });
    expect(m.statusCode).toBe(201);
    expect(m.json().invite_token).toMatch(/^ghi_/);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/accept-invite', payload: { invite_token: m.json().invite_token, password: 'kisa' } })).statusCode).toBe(422);
    sahipA = await davetleGiris(app, m.json().invite_token, 'sahip@otela.test');
    // davet tek kullanımlık
    expect((await app.inject({ method: 'POST', url: '/v1/auth/accept-invite', payload: { invite_token: m.json().invite_token, password: 'baska-sifre-1234' } })).statusCode).toBe(401);
    const me = (await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(sahipA.token) })).json();
    expect(me.memberships).toEqual([{ hotel_id: otelA, hotel_name: 'Otel A', role: 'owner' }]);

    const mb = await app.inject({ method: 'POST', url: `/v1/hotels/${otelB}/members`, headers: yetki(cenk.token), payload: { email: 'sahip@otelb.test', name: 'Mehmet Sahip', role: 'owner' } });
    sahipB = await davetleGiris(app, mb.json().invite_token, 'sahip@otelb.test');
  });

  it('consultant may add staff but not owners; owner may add staff', async () => {
    const danismanTokeni = cenk.token;
    // Cenk yönetici olduğu için her rolü atayabilir; yönetici olmayan bir danışmanla deneyelim
    const d = await app.inject({ method: 'POST', url: `/v1/hotels/${otelA}/members`, headers: yetki(danismanTokeni), payload: { email: 'danisman@ginahotel.test', name: 'Danışman', role: 'consultant' } });
    const danisman = await davetleGiris(app, d.json().invite_token, 'danisman@ginahotel.test');
    expect((await app.inject({ method: 'POST', url: `/v1/hotels/${otelA}/members`, headers: yetki(danisman.token), payload: { email: 'x@otela.test', name: 'X', role: 'owner' } })).statusCode).toBe(403);
    const p = await app.inject({ method: 'POST', url: `/v1/hotels/${otelA}/members`, headers: yetki(sahipA.token), payload: { email: 'resepsiyon@otela.test', name: 'Resepsiyon', role: 'staff' } });
    expect(p.statusCode).toBe(201);
    personelA = await davetleGiris(app, p.json().invite_token, 'resepsiyon@otela.test');
    expect((await app.inject({ method: 'POST', url: `/v1/hotels/${otelA}/members`, headers: yetki(sahipA.token), payload: { email: 'resepsiyon@otela.test', name: 'Resepsiyon', role: 'staff' } })).statusCode).toBe(409);
  });

  it('staff cannot see members or budgets; consultant prepares, only owner approves (VER-02)', async () => {
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${otelA}/members`, headers: yetki(personelA.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/v1/hotels/${otelA}/budgets`, headers: yetki(personelA.token), payload: { year: 2027, ...ornekButce } })).statusCode).toBe(403);
    const b = await app.inject({ method: 'POST', url: `/v1/hotels/${otelA}/budgets`, headers: yetki(cenk.token), payload: { year: 2027, ...ornekButce } });
    expect(b.statusCode).toBe(201);
    butceA = b.json().id;
    expect((await app.inject({ method: 'GET', url: `/v1/budgets/${butceA}`, headers: yetki(personelA.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/v1/budgets/${butceA}/approve`, headers: yetki(cenk.token) })).statusCode).toBe(403);
    const a = await app.inject({ method: 'POST', url: `/v1/budgets/${butceA}/approve`, headers: yetki(sahipA.token) });
    expect(a.statusCode).toBe(200);
    expect(a.json().active_version.approved_by).toBe('Ayşe Sahip');
    const kayit = await db.query('select onaylayan_id, olusturan_id from butce_versiyonu where butce_id = $1', [butceA]);
    expect(kayit.rows[0].onaylayan_id).toBeTruthy();
    expect(kayit.rows[0].olusturan_id).toBeTruthy();
  });

  it("another hotel's owner gets 404 for budget and members (no leak)", async () => {
    expect((await app.inject({ method: 'GET', url: `/v1/budgets/${butceA}`, headers: yetki(sahipB.token) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${otelA}/members`, headers: yetki(sahipB.token) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/v1/budgets/${butceA}/approve`, headers: yetki(sahipB.token) })).statusCode).toBe(404);
  });

  it('the last owner cannot be removed', async () => {
    const uyeler = (await app.inject({ method: 'GET', url: `/v1/hotels/${otelA}/members`, headers: yetki(sahipA.token) })).json().members;
    const sahip = uyeler.find((u: any) => u.role === 'owner');
    expect(uyeler.find((u: any) => u.role === 'staff')).toMatchObject({ mfa_enabled: true, activated: true });
    expect((await app.inject({ method: 'DELETE', url: `/v1/hotels/${otelA}/members/${sahip.user_id}`, headers: yetki(cenk.token) })).statusCode).toBe(409);
    const personel = uyeler.find((u: any) => u.role === 'staff');
    expect((await app.inject({ method: 'DELETE', url: `/v1/hotels/${otelA}/members/${personel.user_id}`, headers: yetki(sahipA.token) })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: yetki(personelA.token) })).json().memberships).toEqual([]);
  });

  it('RLS is enforced at runtime: a transaction sees only its hotels', async () => {
    const goruneen = await tx(db, [otelB], async (c) => ({
      oteller: (await c.query('select id from otel')).rows.map((r) => r.id),
      butceler: (await c.query('select id from butce')).rows.length,
    }));
    expect(goruneen.oteller).toEqual([otelB]);
    expect(goruneen.butceler).toBe(0); // Otel A'nın bütçesi görünmez
    await expect(tx(db, [otelB], (c) => c.query('insert into butce (otel_id, yil) values ($1, 2030)', [otelA]))).rejects.toThrow(/row-level security/);
  });
});

describe('access without a session', () => {
  it('stored data needs login; the stateless calculator does not', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/budgets/00000000-0000-0000-0000-000000000000' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: 'Bearer gh_sahte' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/budget-keys' })).statusCode).toBe(200);
  });

  it('login is rate limited per IP', async () => {
    const sinirli = await buildApp({ db, hizSiniri: { genel: 1000, giris: 3 } });
    const kodlar = [];
    for (let i = 0; i < 4; i++) kodlar.push((await sinirli.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'yok@x.test', password: 'yanlis-sifre-0000' } })).statusCode);
    expect(kodlar).toEqual([401, 401, 401, 429]);
    await sinirli.close();
  });
});
