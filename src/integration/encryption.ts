/**
 * Encryption of credentials and 2FA secrets (ADR-003, ADR-006, NFR-02). AES-256-GCM.
 * Format: "v<version>:<iv b64>:<tag b64>:<ciphertext b64>". The key version allows key rotation.
 * Keys: ENCRYPTION_KEY_V1 (base64, 32 bytes). Environment variable → later the hosting provider's KMS.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ACTIVE_VERSION = Number(process.env.ENCRYPTION_KEY_VERSION ?? 1);

function key(version: number): Buffer {
  const v = process.env[`ENCRYPTION_KEY_V${version}`];
  if (!v) {
    if (process.env.NODE_ENV === 'production') throw new Error(`ENCRYPTION_KEY_V${version} is not set`);
    return Buffer.alloc(32, 7); // development and tests only
  }
  const b = Buffer.from(v, 'base64');
  if (b.length !== 32) throw new Error(`ENCRYPTION_KEY_V${version} must be 32 bytes`);
  return b;
}

export function encrypt(plain: Record<string, string>): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(ACTIVE_VERSION), iv);
  const data = Buffer.concat([c.update(JSON.stringify(plain), 'utf8'), c.final()]);
  return `v${ACTIVE_VERSION}:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}

export function decrypt(text: string): Record<string, string> {
  const [v, iv, tag, data] = text.split(':');
  const d = createDecipheriv('aes-256-gcm', key(Number(v.slice(1))), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8'));
}

/** For display: "sk_l…a91f" */
export function mask(value: string): string {
  return value.length <= 8 ? '••••' : `${value.slice(0, 4)}…${value.slice(-4)}`;
}
