/**
 * Fake channel manager for tests and demos. Behaves like a real provider: records pushed ARI, produces signed
 * webhook bodies, returns bookings on pull, and fails on demand. Real adapters must pass the same contract tests.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AdapterError, type AdapterContext, type AriUpdate, type BookingEvent, type Capabilities, type ChannelManagerAdapter, type VerifiedEvent } from '../types.js';

export interface FakeState {
  roomTypes: { id: string; name: string }[];
  ratePlans: { id: string; name: string; roomTypeId: string }[];
  pushes: AriUpdate[][];
  queue: VerifiedEvent[];
  acked: string[];
  failNext?: AdapterError;
}

export const FAKE_SECRET = 'fake-webhook-secret';

export function fakeAdapter(state: FakeState, cap: Partial<Capabilities> = {}): ChannelManagerAdapter {
  const capabilities: Capabilities = {
    availability: true, rates: true, occupancyPricing: false,
    restrictions: ['minStay', 'closedToArrival', 'closedToDeparture', 'stopSell'],
    bookingWebhook: true, bookingPull: true, bookingAck: true,
    maxDaysPerUpdate: 31, maxUpdatesPerCall: 50, ratesTaxIncluded: false, ...cap,
  };
  const maybeFail = () => { const e = state.failNext; state.failNext = undefined; if (e) throw e; };
  return {
    provider: 'fake',
    capabilities,
    async testConnection() { maybeFail(); },
    async listRemote() { return { roomTypes: state.roomTypes, ratePlans: state.ratePlans }; },
    async pushAri(_ctx: AdapterContext, updates: AriUpdate[]) {
      maybeFail();
      if (updates.length > capabilities.maxUpdatesPerCall) throw new AdapterError('permanent', 'too many updates');
      state.pushes.push(structuredClone(updates));
    },
    parseWebhook(_ctx, rawBody, headers) {
      const expected = createHmac('sha256', FAKE_SECRET).update(rawBody).digest();
      const given = Buffer.from(headers['x-signature'] ?? '', 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new AdapterError('permanent', 'invalid signature');
      const j = JSON.parse(rawBody.toString('utf8'));
      return [{ externalEventId: j.eventId, booking: j.booking as BookingEvent }];
    },
    async pullBookings() { maybeFail(); const events = state.queue.splice(0); return { events }; },
    async acknowledge(_ctx, ids) { state.acked.push(...ids); },
  };
}

/** Test helper: a signed webhook as the fake channel manager would send it */
export function fakeWebhook(eventId: string, booking: BookingEvent) {
  const body = Buffer.from(JSON.stringify({ eventId, booking }));
  return { body, headers: { 'x-signature': createHmac('sha256', FAKE_SECRET).update(body).digest('hex') } };
}
