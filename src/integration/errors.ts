/** Shared error classes (ADR-003). Adapters translate external errors into these. */
export type ErrorKind = 'transient' | 'rate_limited' | 'auth' | 'permanent' | 'not_supported';

export class IntegrationError extends Error {
  constructor(public kind: ErrorKind, message: string, public retryAfterSec?: number) { super(message); }
}

/** The channel layer uses this name */
export { IntegrationError as AdapterError };

export const isRetryable = (k: ErrorKind) => k === 'transient' || k === 'rate_limited';

/** Classifies an unknown error: treated as transient (tried once more), never silently permanent */
export function classify(e: unknown): IntegrationError {
  if (e instanceof IntegrationError) return e;
  return new IntegrationError('transient', (e as Error)?.message ?? String(e));
}
