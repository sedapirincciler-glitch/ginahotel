/**
 * Shared registry (ADR-003): domain + provider → adapter factory.
 * Each domain's adapter type is its own contract (src/integration/contracts, for channels src/modules/channel/types.ts).
 */
export type Domain =
  | 'channel_manager' | 'pms' | 'payment' | 'einvoice' | 'kbs' | 'tga' | 'messaging' | 'email' | 'fx_rate' | 'accounting'
  | 'identity_verification' | 'lock' | 'llm' | 'voice' | 'competitor_rates' | 'events' | 'reviews' | 'wifi';

export interface ProviderInfo {
  domain: Domain;
  provider: string;
  name: string;
  /** Credential fields asked for when connecting (e.g. apiKey, secretKey) */
  credentialFields: string[];
  hasSandbox: boolean;
  /** Where the data is processed — KVKK cross-border transfer inventory */
  dataLocation: 'TR' | 'abroad' | 'unknown';
}

interface Entry<T> { info: ProviderInfo; create: () => T }

const BANNED = new Set(['hotelrunner']); // decision, 25 Nov 2026 — in every domain
const entries = new Map<string, Entry<unknown>>();
const key = (domain: Domain, provider: string) => `${domain}:${provider.toLowerCase()}`;

export function register<T>(info: ProviderInfo, create: () => T) {
  if (BANNED.has(info.provider.toLowerCase())) throw new Error(`No ${info.provider} integration is written (decision, 25 Nov 2026)`);
  entries.set(key(info.domain, info.provider), { info, create });
}

export function get<T>(domain: Domain, provider: string): T {
  const e = entries.get(key(domain, provider));
  if (!e) throw new Error(`No adapter registered: ${domain}/${provider}`);
  return e.create() as T;
}

export function info(domain: Domain, provider: string): ProviderInfo | undefined {
  return entries.get(key(domain, provider))?.info;
}

export function catalog(): ProviderInfo[] {
  return [...entries.values()].map((e) => e.info);
}
