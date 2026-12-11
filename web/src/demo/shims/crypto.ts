// Browser stand-in for the parts of node:crypto the PMS modules use in the demo (hashes, HMAC, random tokens).
import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha256';
import { hmac } from '@noble/hashes/hmac';
import { gcm } from '@noble/ciphers/aes';

const bytes = (x: string | Uint8Array) => (typeof x === 'string' ? new TextEncoder().encode(x) : x);
const out = (b: Uint8Array, enc?: string) => (enc ? Buffer.from(b).toString(enc as BufferEncoding) : Buffer.from(b));

export function createHash(alg: string) {
  if (alg !== 'sha256') throw new Error(`demo: ${alg} not available`);
  const parts: Uint8Array[] = [];
  const h = { update(x: string | Uint8Array) { parts.push(bytes(x)); return h; }, digest: (enc?: string) => out(sha256(Buffer.concat(parts)), enc) };
  return h;
}
export function createHmac(alg: string, key: string | Uint8Array) {
  if (alg !== 'sha256') throw new Error(`demo: ${alg} not available`);
  const parts: Uint8Array[] = [];
  const h = { update(x: string | Uint8Array) { parts.push(bytes(x)); return h; }, digest: (enc?: string) => out(hmac(sha256, bytes(key), Buffer.concat(parts)), enc) };
  return h;
}
export const randomBytes = (n: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(n)));
export const randomUUID = () => crypto.randomUUID();
export function randomInt(min: number, max: number) { const span = max - min; const a = new Uint32Array(1); crypto.getRandomValues(a); return min + (a[0] % span); }
export function timingSafeEqual(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) throw new RangeError('length');
  let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
const unavailable = (name: string) => () => { throw new Error(`demo: ${name} is not available in the browser demo`); };
export const scrypt = unavailable('scrypt');
/** AES-256-GCM only (field encryption of door codes and identity data in the demo) */
export function createCipheriv(alg: string, key: Uint8Array, iv: Uint8Array) {
  if (alg !== 'aes-256-gcm') throw new Error(`demo: ${alg} not available`);
  const parts: Uint8Array[] = []; let tag = new Uint8Array(0);
  return {
    update(x: string | Uint8Array) { parts.push(bytes(x)); return Buffer.alloc(0); },
    final() { const ct = gcm(new Uint8Array(key), new Uint8Array(iv)).encrypt(Buffer.concat(parts)); tag = ct.slice(-16); return Buffer.from(ct.slice(0, -16)); },
    getAuthTag: () => Buffer.from(tag),
  };
}
export function createDecipheriv(alg: string, key: Uint8Array, iv: Uint8Array) {
  if (alg !== 'aes-256-gcm') throw new Error(`demo: ${alg} not available`);
  const parts: Uint8Array[] = []; let tag = new Uint8Array(0);
  return {
    setAuthTag(t: Uint8Array) { tag = new Uint8Array(t); },
    update(x: Uint8Array) { parts.push(new Uint8Array(x)); return Buffer.alloc(0); },
    final() { return Buffer.from(gcm(new Uint8Array(key), new Uint8Array(iv)).decrypt(Buffer.concat([...parts, tag]))); },
  };
}
export default { createHash, createHmac, randomBytes, randomUUID, randomInt, timingSafeEqual, scrypt, createCipheriv, createDecipheriv };
