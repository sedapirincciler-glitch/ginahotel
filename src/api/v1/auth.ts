/**
 * Authentication, 2FA (authenticator app, TOTP), members and roles. ADR-006.
 *
 * Login flow
 *   POST /v1/auth/login            {email, password}       → mfa_required {mfa_token} | mfa_setup_required {setup_token}
 *   POST /v1/auth/mfa/verify       {mfa_token, code}       → {token, expires_at}     (code: 6 digits or a recovery code)
 *   POST /v1/auth/mfa/setup        {setup_token}           → {secret, otpauth_url}   (client renders the QR code)
 *   POST /v1/auth/mfa/activate     {setup_token, code}     → {token, expires_at, recovery_codes}  (shown once)
 *   POST /v1/auth/accept-invite    {invite_token, password}→ mfa_setup_required {setup_token}
 * Then send `Authorization: Bearer <token>` on every call.
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db.js';
import {
  cikis, daveriKabulEt, girisYap, ikiAdimDogrula, ikiAdimKurulumBaslat, ikiAdimKurulumTamamla, ikiAdimSifirla, oteller,
  sahipSayisi, sifreDegistir, uyeCikar, uyeEkle, uyeler,
} from '../../moduller/kimlik/depo.js';
import { API_ROL, ROL_API, rolAtayabilir, yetkiTablosu, type ApiRol } from '../../moduller/kimlik/yetki.js';
import { otelOlustur } from '../../moduller/butce/depo.js';
import { ApiHatasi, kimlikGerekli, otelYetkisi, oturum, yoneticiGerekli } from '../kimlik.js';

const tags = ['auth'];
const str = { type: 'string' } as const;
const uuid = { type: 'string', format: 'uuid' } as const;

export function authRoutes(db: Db, girisSiniri: number) {
  return async (app: FastifyInstance) => {
    const sinirli = { rateLimit: { max: girisSiniri, timeWindow: '1 minute' } };

    // ── Herkese açık adımlar (hız sınırlı) ────────────────────────────
    app.post<{ Body: { email: string; password: string } }>('/v1/auth/login', {
      config: sinirli,
      schema: { tags, summary: 'Log in with email and password (step 1 of 2)', body: { type: 'object', required: ['email', 'password'], properties: { email: str, password: str } } },
    }, async (req) => {
      const r = await girisYap(db, req.body.email, req.body.password, req.ip);
      return r.durum === 'iki_adim_gerekli'
        ? { status: 'mfa_required', mfa_token: r.belirtec, expires_at: r.bitis }
        : { status: 'mfa_setup_required', setup_token: r.belirtec, expires_at: r.bitis };
    });

    app.post<{ Body: { mfa_token: string; code: string } }>('/v1/auth/mfa/verify', {
      config: sinirli,
      schema: { tags, summary: 'Verify the authenticator code or a recovery code (step 2 of 2)', body: { type: 'object', required: ['mfa_token', 'code'], properties: { mfa_token: str, code: str } } },
    }, async (req) => {
      const o = await ikiAdimDogrula(db, req.body.mfa_token, req.body.code, req.ip);
      return { status: 'ok', token: o.belirtec, expires_at: o.bitis };
    });

    app.post<{ Body: { setup_token: string } }>('/v1/auth/mfa/setup', {
      config: sinirli,
      schema: { tags, summary: 'Start authenticator setup: returns the secret and otpauth URL', body: { type: 'object', required: ['setup_token'], properties: { setup_token: str } } },
    }, async (req) => {
      const s = await ikiAdimKurulumBaslat(db, req.body.setup_token);
      return { secret: s.sir, otpauth_url: s.adres };
    });

    app.post<{ Body: { setup_token: string; code: string } }>('/v1/auth/mfa/activate', {
      config: sinirli,
      schema: { tags, summary: 'Confirm the first code; 2FA is on. Recovery codes are shown only once', body: { type: 'object', required: ['setup_token', 'code'], properties: { setup_token: str, code: str } } },
    }, async (req) => {
      const o = await ikiAdimKurulumTamamla(db, req.body.setup_token, req.body.code, req.ip);
      return { status: 'ok', token: o.belirtec, expires_at: o.bitis, recovery_codes: o.kurtarmaKodlari };
    });

    app.post<{ Body: { invite_token: string; password: string } }>('/v1/auth/accept-invite', {
      config: sinirli,
      schema: { tags, summary: 'Set a password from an invitation, then set up 2FA', body: { type: 'object', required: ['invite_token', 'password'], properties: { invite_token: str, password: str } } },
    }, async (req) => {
      const r = await daveriKabulEt(db, req.body.invite_token, req.body.password, req.ip);
      return { status: 'mfa_setup_required', setup_token: r.belirtec, expires_at: r.bitis };
    });

    // ── Giriş gerektirenler ───────────────────────────────────────────
    await app.register(async (a) => {
      a.addHook('onRequest', kimlikGerekli(db));
      const security = [{ bearer: [] }];

      a.get('/v1/me', { schema: { tags, security, summary: 'Current user and hotel memberships' } }, async (req) => {
        const k = oturum(req);
        const ot = new Map((await oteller(db, [...k.uyelikler.keys()])).map((o) => [o.id, o.ad]));
        return {
          id: k.id, email: k.ePosta, name: k.ad, is_platform_admin: k.yonetici,
          memberships: [...k.uyelikler].map(([otelId, rol]) => ({ hotel_id: otelId, hotel_name: ot.get(otelId), role: ROL_API[rol] })),
        };
      });

      a.get('/v1/roles', { schema: { tags, security, summary: 'Which role may do what' } }, async () => ({ permissions: yetkiTablosu() }));

      a.post('/v1/auth/logout', { schema: { tags, security, summary: 'End this session' } }, async (req, reply) => {
        await cikis(db, oturum(req).oturumId);
        return reply.code(204).send();
      });

      a.post<{ Body: { current_password: string; new_password: string } }>('/v1/auth/password', {
        schema: { tags, security, summary: 'Change password (ends all sessions)', body: { type: 'object', required: ['current_password', 'new_password'], properties: { current_password: str, new_password: str } } },
      }, async (req, reply) => {
        await sifreDegistir(db, oturum(req).id, req.body.current_password, req.body.new_password);
        return reply.code(204).send();
      });

      a.post<{ Body: { name: string; room_count: number; reporting_currency: 'EUR' | 'TRY' } }>('/v1/hotels', {
        schema: { tags: ['hotels'], security, summary: 'Create a hotel (GinaHotel admin). The creator joins as consultant', body: {
          type: 'object', required: ['name', 'room_count', 'reporting_currency'],
          properties: { name: { type: 'string', minLength: 1 }, room_count: { type: 'integer', minimum: 1 }, reporting_currency: { type: 'string', enum: ['EUR', 'TRY'] } },
        } },
      }, async (req, reply) => {
        yoneticiGerekli(req);
        const id = await otelOlustur(db, req.body);
        await db.query(`insert into uyelik (kullanici_id, otel_id, rol, ekleyen) values ($1,$2,'danisman',$1)`, [oturum(req).id, id]);
        return reply.code(201).send({ id });
      });

      a.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/members', {
        schema: { tags: ['members'], security, summary: 'List members', params: { type: 'object', properties: { hotelId: uuid } } },
      }, async (req) => {
        otelYetkisi(req, req.params.hotelId, 'members.read');
        return { members: (await uyeler(db, req.params.hotelId)).map((u) => ({ user_id: u.id, email: u.e_posta, name: u.ad, role: ROL_API[u.rol as keyof typeof ROL_API], mfa_enabled: u.totp_aktif, activated: u.aktiflesti })) };
      });

      a.post<{ Params: { hotelId: string }; Body: { email: string; name: string; role: ApiRol } }>('/v1/hotels/:hotelId/members', {
        schema: { tags: ['members'], security, summary: 'Add a member. New users get an invite token (to be emailed once email is wired)',
          params: { type: 'object', properties: { hotelId: uuid } },
          body: { type: 'object', required: ['email', 'name', 'role'], properties: { email: { type: 'string', format: 'email' }, name: { type: 'string', minLength: 1 }, role: { type: 'string', enum: ['owner', 'staff', 'consultant'] } } } },
      }, async (req, reply) => {
        const k = oturum(req);
        const rolum = k.yonetici ? k.uyelikler.get(req.params.hotelId) : otelYetkisi(req, req.params.hotelId, 'members.manage');
        if (k.yonetici && !rolum && !(await oteller(db, [req.params.hotelId])).length) throw new ApiHatasi(404, 'not_found', 'Kayıt bulunamadı');
        const rol = API_ROL[req.body.role];
        if (!rolAtayabilir({ rol: rolum, yonetici: k.yonetici }, rol)) throw new ApiHatasi(403, 'forbidden', 'Bu rolü atama yetkiniz yok');
        const r = await uyeEkle(db, { otelId: req.params.hotelId, ePosta: req.body.email, ad: req.body.name, rol, ekleyen: k.id });
        return reply.code(201).send({ user_id: r.kullaniciId, role: req.body.role, invite_token: r.davetBelirteci ?? null });
      });

      a.delete<{ Params: { hotelId: string; userId: string } }>('/v1/hotels/:hotelId/members/:userId', {
        schema: { tags: ['members'], security, summary: 'Remove a member', params: { type: 'object', properties: { hotelId: uuid, userId: uuid } } },
      }, async (req, reply) => {
        const k = oturum(req);
        const rolum = k.yonetici ? k.uyelikler.get(req.params.hotelId) : otelYetkisi(req, req.params.hotelId, 'members.manage');
        const hedef = (await uyeler(db, req.params.hotelId)).find((u) => u.id === req.params.userId);
        if (!hedef) throw new ApiHatasi(404, 'not_found', 'Üyelik bulunamadı');
        if (!rolAtayabilir({ rol: rolum, yonetici: k.yonetici }, hedef.rol)) throw new ApiHatasi(403, 'forbidden', 'Bu üyeyi çıkarma yetkiniz yok');
        if (hedef.rol === 'sahip' && (await sahipSayisi(db, req.params.hotelId)) <= 1) throw new ApiHatasi(409, 'last_owner', 'Otelin son sahibi çıkarılamaz');
        await uyeCikar(db, req.params.hotelId, req.params.userId);
        return reply.code(204).send();
      });

      a.post<{ Params: { userId: string } }>('/v1/users/:userId/mfa/reset', {
        schema: { tags, security, summary: 'Reset a user\'s 2FA when the phone is lost (GinaHotel admin)', params: { type: 'object', properties: { userId: uuid } } },
      }, async (req, reply) => {
        yoneticiGerekli(req);
        await ikiAdimSifirla(db, req.params.userId);
        return reply.code(204).send();
      });
    });
  };
}
