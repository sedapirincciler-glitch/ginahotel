/**
 * API tarafı kimlik ve yetki yardımcıları (ADR-006).
 *  - `kimlikGerekli(db)`: Authorization: Bearer <belirteç> → req.kullanici; yoksa 401
 *  - `otelYetkisi(req, otelId, eylem)`: üye değilse 404 (otelin varlığı sızmasın), rol yetmiyorsa 403
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import { KimlikHatasi, oturumCoz, type OturumKullanici } from '../moduller/kimlik/depo.js';
import { izinli, type Eylem, type Rol } from '../moduller/kimlik/yetki.js';

declare module 'fastify' {
  interface FastifyRequest { kullanici: OturumKullanici | null }
}

export class ApiHatasi extends Error {
  constructor(public status: number, public kod: string, mesaj: string) { super(mesaj); }
}

export function kimlikGerekli(db: Db) {
  return async (req: FastifyRequest) => {
    const h = req.headers.authorization ?? '';
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    const k = m ? await oturumCoz(db, m[1]) : null;
    if (!k) throw new ApiHatasi(401, 'unauthorized', 'Giriş gerekli');
    req.kullanici = k;
  };
}

export function oturum(req: FastifyRequest): OturumKullanici {
  if (!req.kullanici) throw new ApiHatasi(401, 'unauthorized', 'Giriş gerekli');
  return req.kullanici;
}

export function otelYetkisi(req: FastifyRequest, otelId: string, eylem: Eylem): Rol {
  const k = oturum(req);
  const rol = k.uyelikler.get(otelId);
  if (!rol) throw new ApiHatasi(404, 'not_found', 'Kayıt bulunamadı');
  if (!izinli(rol, eylem)) throw new ApiHatasi(403, 'forbidden', 'Bu işlem için yetkiniz yok');
  return rol;
}

export function yoneticiGerekli(req: FastifyRequest) {
  if (!oturum(req).yonetici) throw new ApiHatasi(403, 'forbidden', 'Yalnızca GinaHotel yöneticisi');
}

const KIMLIK_KOD: Record<KimlikHatasi['kod'], [number, string]> = {
  gecersiz_giris: [401, 'invalid_credentials'],
  gecersiz_kod: [401, 'invalid_code'],
  gecersiz_belirtec: [401, 'invalid_token'],
  zayif_sifre: [422, 'weak_password'],
  cakisma: [409, 'conflict'],
  bulunamadi: [404, 'not_found'],
};

export function hataYakala(e: unknown, reply: FastifyReply) {
  if (e instanceof ApiHatasi) return reply.code(e.status).send({ error: e.kod, message: e.message });
  if (e instanceof KimlikHatasi) {
    const [s, k] = KIMLIK_KOD[e.kod];
    return reply.code(s).send({ error: k, message: e.message });
  }
  return undefined;
}
