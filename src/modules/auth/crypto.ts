/**
 * Password hashing (scrypt), TOTP (RFC 6238, authenticator app) and random tokens. No external packages: node:crypto.
 */
import { createHash, createHmac, randomBytes, scrypt as _scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(_scrypt) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>;

// ── Password ─────────────────────────────────────────────────────────────
const N = 16384, R = 8, P = 1, KEY_LEN = 64;
export const PASSWORD_MIN_LENGTH = 10;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(password.normalize('NFKC'), salt, KEY_LEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${h.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  // The same time is spent when the user does not exist (against username probing)
  const parts = (stored ?? `scrypt$${N}$${R}$${P}$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(KEY_LEN).toString('base64')}`).split('$');
  const [, n, r, p, salt, h] = parts;
  const expected = Buffer.from(h, 'base64');
  const actual = await scrypt(password.normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return stored != null && timingSafeEqual(expected, actual);
}

// ── Tokens ───────────────────────────────────────────────────────
export function randomToken(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString('base64url')}`;
}
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

// ── Base32 (RFC 4648) ──────────────────────────────────────────────────
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(b: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const x of b) {
    value = (value << 8) | x; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('Invalid base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// ── TOTP ───────────────────────────────────────────────────────────────
export const TOTP_STEP = 30;
export const TOTP_DIGITS = 6;

export function newTotpSecret(): string {
  return base32(randomBytes(20));
}

export function hotp(key: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', key).update(b).digest();
  const o = h[h.length - 1] & 0xf;
  const code = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}

export function totp(secretBase32: string, timeMs = Date.now()): string {
  return hotp(base32Decode(secretBase32), Math.floor(timeMs / 1000 / TOTP_STEP));
}

/**
 * Verifies a code; allows ±1 step of clock drift. Returns the step used on success.
 * `lastStep` and earlier are refused: the same code (or an older one) cannot be used twice.
 */
export function verifyTotp(secretBase32: string, code: string, lastStep: number | null, timeMs = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secretBase32);
  const now = Math.floor(timeMs / 1000 / TOTP_STEP);
  for (const step of [now - 1, now, now + 1]) {
    if (lastStep != null && step <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(hotp(key, step)), Buffer.from(code))) return step;
  }
  return null;
}

export function otpauthUrl(secretBase32: string, email: string): string {
  const label = encodeURIComponent(`GinaHotel:${email}`);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=GinaHotel&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP}`;
}

// ── Recovery codes ──────────────────────────────────────────────────
/** 10 codes, "xxxxx-xxxxx" (no 0/O, 1/I to avoid confusion) */
export function recoveryCodes(count = 10): string[] {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: count }, () => {
    const b = randomBytes(10);
    const s = [...b].map((x) => a[x % a.length]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
export function normalizeRecoveryCode(k: string): string {
  return k.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}
