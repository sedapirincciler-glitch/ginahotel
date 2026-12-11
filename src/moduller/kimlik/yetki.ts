/**
 * Roller ve yetkiler (ADR-006). Rol otel bazındadır: aynı kişi bir otelde sahip, başka otelde danışman olabilir.
 *
 *   sahip     otel sahibi: her şey; bütçeyi YALNIZCA o onaylar (VER-02)
 *   danisman  GinaHotel ekibi (Cenk): bütçe hazırlar, raporları görür, onaylayamaz
 *   personel  resepsiyon, kat hizmetleri: rezervasyon ve folyo; finansal rapor ve bütçe görmez
 *
 * GinaHotel yöneticisi (kullanici.gina_yonetici) ayrıca otel açar, üye ekler, 2FA sıfırlar.
 * Otel verisine erişimi yine üyelikle gelir (açtığı otele otomatik danışman olarak eklenir).
 */
export type Rol = 'sahip' | 'personel' | 'danisman';
export type ApiRol = 'owner' | 'staff' | 'consultant';

export const ROL_API: Record<Rol, ApiRol> = { sahip: 'owner', personel: 'staff', danisman: 'consultant' };
export const API_ROL: Record<ApiRol, Rol> = { owner: 'sahip', staff: 'personel', consultant: 'danisman' };

export type Eylem =
  | 'budget.read' | 'budget.edit' | 'budget.approve'
  | 'reports.financial'
  | 'reservations.read' | 'reservations.write' | 'folio.write'
  | 'members.read' | 'members.manage';

const MATRIS: Record<Eylem, Rol[]> = {
  'budget.read': ['sahip', 'danisman'],
  'budget.edit': ['sahip', 'danisman'],
  'budget.approve': ['sahip'],
  'reports.financial': ['sahip', 'danisman'],
  'reservations.read': ['sahip', 'danisman', 'personel'],
  'reservations.write': ['sahip', 'danisman', 'personel'],
  'folio.write': ['sahip', 'danisman', 'personel'],
  'members.read': ['sahip', 'danisman'],
  'members.manage': ['sahip', 'danisman'],
};

export function izinli(rol: Rol | undefined, eylem: Eylem): boolean {
  return rol != null && MATRIS[eylem].includes(rol);
}

/** Kim hangi rolü atayabilir: sahip ve danışman personel ekler; sahibi ve danışmanı yalnızca sahip ya da yönetici ekler. */
export function rolAtayabilir(atayan: { rol?: Rol; yonetici: boolean }, verilecek: Rol): boolean {
  if (atayan.yonetici) return true;
  if (atayan.rol === 'sahip') return true;
  if (atayan.rol === 'danisman') return verilecek === 'personel';
  return false;
}

export function yetkiTablosu() {
  return Object.fromEntries(Object.entries(MATRIS).map(([e, r]) => [e, r.map((x) => ROL_API[x])]));
}
