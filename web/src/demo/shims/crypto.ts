// Browser stand-in for the parts of node:crypto the PMS modules use in the demo (hashes, HMAC, random tokens).
import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha256';
import { hmac } from '@noble/hashes/hmac';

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
export function timingSafeEqual(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) throw new RangeError('length');
  let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
const unavailable = (name: string) => () => { throw new Error(`demo: ${name} is not available in the browser demo`); };
export const scrypt = unavailable('scrypt');
export const createCipheriv = unavailable('createCipheriv');
export const createDecipheriv = unavailable('createDecipheriv');
export default { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual, scrypt, createCipheriv, createDecipheriv };
