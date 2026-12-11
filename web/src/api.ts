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

export function makeApiWith401(transport: Transport, onUnauthorized: () => void): Api {
  const api = makeApi(transport);
  return async (m, p, b) => {
    try { return await api(m, p, b); } catch (e) { if (e instanceof ApiError && e.status === 401 && !p.startsWith('/v1/auth/')) onUnauthorized(); throw e; }
  };
}

export function httpTransport(base: string, token: () => string | null): Transport {
  return async (method, path, body) => {
    // a booking guest token goes in a header, never in the address (addresses end up in logs)
    const m = /[?&]guest_token=([^&]+)/.exec(path);
    const guest: string | null = m ? decodeURIComponent(m[1]) : null;
    if (m) path = path.replace(m[0], '');
    try {
      const r = await fetch(base + path, {
        method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token() ? { authorization: `Bearer ${token()}` } : {}), ...(guest ? { 'x-guest-token': guest } : {}) },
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
      // Our API returns snake_case codes; framework errors (schema 400, rate limit 429) return HTTP texts
      const own = typeof r.body?.error === 'string' && /^[a-z_]+$/.test(r.body.error) ? r.body.error : null;
      const byStatus: Record<number, string> = { 0: 'network', 400: 'invalid_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 429: 'rate_limited' };
      throw new ApiError(r.status, r.status === 429 ? 'rate_limited' : own ?? byStatus[r.status] ?? 'internal', r.body?.params ?? {});
    }
    return r.body;
  };
}
