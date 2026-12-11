// Injected into the browser bundle: Buffer and process.env as the server modules expect them
import { Buffer as B } from 'buffer';

// The browser 'buffer' package has no base64url (Node has); random tokens use it
const toStr = B.prototype.toString;
B.prototype.toString = function (enc?: string, ...rest: any[]) {
  if (enc === 'base64url') return toStr.call(this, 'base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return (toStr as any).call(this, enc, ...rest);
} as any;
const from = B.from;
(B as any).from = function (v: any, enc?: any, ...rest: any[]) {
  if (enc === 'base64url' && typeof v === 'string') return from.call(B, v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return (from as any).call(B, v, enc, ...rest);
};

export const Buffer = B;
// Demo: a fresh random key per browser session (the demo database lives only in this tab)
const demoKey = new Uint8Array(32);
crypto.getRandomValues(demoKey);
export const process = { env: { ENCRYPTION_KEY_V1: B.from(demoKey).toString('base64') } as Record<string, string | undefined> };
