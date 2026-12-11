import type { ChannelManagerAdapter } from './types.js';

/** Adapter registry. A new channel manager = a new adapter + one line here. */
const adapters = new Map<string, () => ChannelManagerAdapter>();

const BANNED = new Set(['hotelrunner']); // decision, 25 Nov 2026: no HotelRunner integration

export function registerAdapter(provider: string, create: () => ChannelManagerAdapter) {
  const p = provider.toLowerCase();
  if (BANNED.has(p)) throw new Error(`No ${provider} adapter is written (decision, 25 Nov 2026)`);
  adapters.set(p, create);
}

export function getAdapter(provider: string): ChannelManagerAdapter {
  const create = adapters.get(provider.toLowerCase());
  if (!create) throw new Error(`No channel manager adapter registered: ${provider}`);
  return create();
}

export function registeredProviders(): string[] {
  return [...adapters.keys()];
}
