/** Ortak hata sınıfları (ADR-003). Adaptörler dış hataları bu sınıflara çevirir. */
export type ErrorKind = 'transient' | 'rate_limited' | 'auth' | 'permanent' | 'not_supported';

export class IntegrationError extends Error {
  constructor(public kind: ErrorKind, message: string, public retryAfterSec?: number) { super(message); }
}

/** Geriye uyumluluk: kanal katmanı bu adı kullanıyor */
export { IntegrationError as AdapterError };

export const yenidenDenenir = (k: ErrorKind) => k === 'transient' || k === 'rate_limited';

/** Bilinmeyen hatayı sınıflar: ağ hataları geçici, gerisi kalıcı sayılmaz (bir kez daha denenir) */
export function siniflandir(e: unknown): IntegrationError {
  if (e instanceof IntegrationError) return e;
  return new IntegrationError('transient', (e as Error)?.message ?? String(e));
}
