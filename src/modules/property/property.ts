/**
 * Property profile, "Tesisim" (ADR-016). Rules:
 *  P-01 The hotel enters its information once; the website, booking engine, guest messages and AI chat read it from here.
 *  P-02 Texts guests read are kept in Turkish and English ({tr, en}); a missing language falls back to the other.
 *  P-03 Amenities come from a fixed list (keys), so channels and the website can map them; anything else goes in the rules text.
 *  P-04 The Wi-Fi password is stored encrypted; staff see it, a guest sees it only once the door code has been sent.
 *  P-05 Completeness: the screen shows what is still missing for the website and guest messages.
 */
import type { Tx } from '../../db.js';
import { decrypt, encrypt } from '../../integration/encryption.js';

export const HOTEL_AMENITIES = ['wifi', 'parking', 'pool', 'breakfast', 'air_conditioning', 'garden', 'terrace', 'bar', 'restaurant', 'spa', 'gym',
  'beach_access', 'sea_view', 'airport_shuttle', 'bike_rental', 'ev_charging', 'laundry', 'elevator', 'accessible', 'family_rooms', 'luggage_storage', 'non_smoking'] as const;
export const ROOM_AMENITIES = ['air_conditioning', 'minibar', 'safe', 'kettle', 'coffee_machine', 'hairdryer', 'tv', 'balcony', 'terrace', 'bathtub',
  'rain_shower', 'desk', 'sea_view', 'garden_view', 'private_pool', 'kitchenette', 'soundproof'] as const;

export class PropertyError extends Error {
  constructor(public code: 'invalid_request' | 'not_found', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

type L = { tr?: string; en?: string };
export interface ProfileInput {
  description?: L; address?: string | null; city?: string | null; latitude?: number | null; longitude?: number | null;
  phone?: string | null; email?: string | null; website?: string | null; directions?: L;
  check_in_from?: string; check_out_until?: string; breakfast_from?: string | null; breakfast_until?: string | null; quiet_from?: string | null; quiet_until?: string | null;
  children_allowed?: boolean; child_min_age?: number | null; pets_allowed?: boolean; smoking_allowed?: boolean; events_allowed?: boolean;
  extra_rules?: L; amenities?: string[]; wifi_name?: string | null; wifi_password?: string | null; house_manual?: L; cancellation_policy?: L;
}

const COLS = ['description', 'address', 'city', 'latitude', 'longitude', 'phone', 'email', 'website', 'directions', 'check_in_from', 'check_out_until',
  'breakfast_from', 'breakfast_until', 'quiet_from', 'quiet_until', 'children_allowed', 'child_min_age', 'pets_allowed', 'smoking_allowed', 'events_allowed',
  'extra_rules', 'amenities', 'wifi_name', 'house_manual', 'cancellation_policy'] as const;

const filled = (l: L | undefined) => !!(l?.tr?.trim() || l?.en?.trim());

async function ensure(c: Tx, hotelId: string) {
  await c.query('insert into property_profile (hotel_id) values ($1) on conflict do nothing', [hotelId]);
}

/** Staff view (P-04: with the Wi-Fi password) and P-05 completeness */
export async function getProfile(c: Tx, hotelId: string) {
  await ensure(c, hotelId);
  const p = (await c.query(`select p.*, to_char(check_in_from, 'HH24:MI') check_in_from, to_char(check_out_until, 'HH24:MI') check_out_until,
      to_char(breakfast_from, 'HH24:MI') breakfast_from, to_char(breakfast_until, 'HH24:MI') breakfast_until, to_char(quiet_from, 'HH24:MI') quiet_from, to_char(quiet_until, 'HH24:MI') quiet_until,
      u.name updated_by_name, h.name hotel_name
    from property_profile p join hotel h on h.id = p.hotel_id left join app_user u on u.id = p.updated_by where p.hotel_id = $1`, [hotelId])).rows[0];
  const roomTypes = (await c.query(`select rt.id, rt.code, rt.name, rt.adult_capacity, rt.child_capacity, rt.size_m2, rt.beds, rt.view, rt.amenities, rt.description,
      (select count(*)::int from room r where r.room_type_id = rt.id and r.active) rooms
    from room_type rt where rt.hotel_id = $1 and rt.active order by rt.code`, [hotelId])).rows;
  const { wifi_password_encrypted, ...rest } = p;
  const profile = { ...rest, latitude: p.latitude == null ? null : Number(p.latitude), longitude: p.longitude == null ? null : Number(p.longitude),
    wifi_password: wifi_password_encrypted ? decrypt(wifi_password_encrypted).v : null };
  const checks: [string, boolean][] = [
    ['description', filled(p.description)], ['address', !!p.address && !!p.city], ['location', p.latitude != null], ['contact', !!p.phone || !!p.email],
    ['directions', filled(p.directions)], ['breakfast', !p.amenities.includes('breakfast') || !!p.breakfast_from], ['amenities', p.amenities.length >= 3],
    ['wifi', !!p.wifi_name && !!wifi_password_encrypted], ['house_manual', filled(p.house_manual)], ['cancellation', filled(p.cancellation_policy)],
    ['room_types', roomTypes.length > 0 && roomTypes.every((r) => r.size_m2 && r.beds && r.amenities.length > 0)],
  ];
  return { profile, room_types: roomTypes, missing: checks.filter(([, ok]) => !ok).map(([k]) => k), score: Math.round((100 * checks.filter(([, ok]) => ok).length) / checks.length),
    amenity_keys: { hotel: HOTEL_AMENITIES, room: ROOM_AMENITIES } };
}

export async function saveProfile(c: Tx, hotelId: string, input: ProfileInput, userId: string | null) {
  if (input.amenities?.some((a) => !(HOTEL_AMENITIES as readonly string[]).includes(a))) throw new PropertyError('invalid_request', 'Unknown amenity', { allowed: HOTEL_AMENITIES });
  if (input.child_min_age != null && input.children_allowed === false) input.child_min_age = null;
  if ((input.latitude == null) !== (input.longitude == null) && ('latitude' in input || 'longitude' in input)) throw new PropertyError('invalid_request', 'Give both latitude and longitude, or neither');
  await ensure(c, hotelId);
  const sets: string[] = [], vals: unknown[] = [hotelId];
  for (const k of COLS) if (k in input) { vals.push((input as any)[k]); sets.push(`${k} = $${vals.length}`); }
  if ('wifi_password' in input) { vals.push(input.wifi_password ? encrypt({ v: input.wifi_password }) : null); sets.push(`wifi_password_encrypted = $${vals.length}`); }
  vals.push(userId); sets.push(`updated_by = $${vals.length}`, 'updated_at = now()');
  await c.query(`update property_profile set ${sets.join(', ')} where hotel_id = $1`, vals);
  return getProfile(c, hotelId);
}

export async function saveRoomTypeFeatures(c: Tx, hotelId: string, roomTypeId: string, f: { size_m2?: number | null; beds?: string | null; view?: string | null; amenities?: string[]; description?: L }) {
  if (f.amenities?.some((a) => !(ROOM_AMENITIES as readonly string[]).includes(a))) throw new PropertyError('invalid_request', 'Unknown room amenity', { allowed: ROOM_AMENITIES });
  const sets: string[] = [], vals: unknown[] = [roomTypeId, hotelId];
  for (const k of ['size_m2', 'beds', 'view', 'amenities', 'description'] as const) if (k in f) { vals.push((f as any)[k]); sets.push(`${k} = $${vals.length}`); }
  if (!sets.length) return getProfile(c, hotelId);
  const r = await c.query(`update room_type set ${sets.join(', ')} where id = $1 and hotel_id = $2`, vals);
  if (!r.rowCount) throw new PropertyError('not_found', 'Room type not found');
  return getProfile(c, hotelId);
}

/** What a guest may read (P-02, P-04). `stay`: the door code has been sent. */
export async function guestInfo(c: Tx, hotelId: string, locale: 'tr' | 'en', stay: boolean) {
  const p = (await c.query(`select *, to_char(check_in_from, 'HH24:MI') cin, to_char(check_out_until, 'HH24:MI') cout,
      to_char(breakfast_from, 'HH24:MI') bf, to_char(breakfast_until, 'HH24:MI') bu, to_char(quiet_from, 'HH24:MI') qf, to_char(quiet_until, 'HH24:MI') qu
    from property_profile where hotel_id = $1`, [hotelId])).rows[0];
  if (!p) return null;
  const pick = (l: L) => (locale === 'en' ? l.en || l.tr : l.tr || l.en) || null;
  return {
    address: p.address, city: p.city, phone: p.phone, directions: pick(p.directions), check_in_from: p.cin, check_out_until: p.cout,
    breakfast: p.bf && p.bu ? `${p.bf}–${p.bu}` : null, quiet: p.qf && p.qu ? `${p.qf}–${p.qu}` : null,
    rules: { children_allowed: p.children_allowed, child_min_age: p.child_min_age, pets_allowed: p.pets_allowed, smoking_allowed: p.smoking_allowed, events_allowed: p.events_allowed, extra: pick(p.extra_rules) },
    amenities: p.amenities,
    ...(stay ? { wifi: p.wifi_name ? { name: p.wifi_name, password: p.wifi_password_encrypted ? decrypt(p.wifi_password_encrypted).v : null } : null, house_manual: pick(p.house_manual) } : {}),
  };
}
