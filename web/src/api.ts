/**
 * API client. Two transports, one interface:
 *  - http: the real API (src/api), bearer token from login
 *  - demo: the in-browser demo server (same paths, same error codes)
 */
export class ApiError extends Error {
  constructor(public status: number, public code: string, public params: Record<string, unknown> = {}) { super(code); }
}
export type Transport = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;
export type Api = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;

export function httpTransport(base: string, token: () => string | null): Transport {
  return async (method, path, body) => {
    try {
      const r = await fetch(base + path, {
        method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token() ? { authorization: `Bearer ${token()}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    } catch {
      return { status: 0, body: { error: 'network' } };
    }
  };
}

export function makeApi(transport: Transport): Api {
  return async (method, path, body) => {
    const r = await transport(method, path, body);
    if (r.status >= 400 || r.status === 0) {
      const code = r.body?.error ?? (r.status === 400 ? 'invalid_request' : 'internal');
      throw new ApiError(r.status, code === 'Bad Request' ? 'invalid_request' : code, r.body?.params ?? {});
    }
    return r.body;
  };
}
