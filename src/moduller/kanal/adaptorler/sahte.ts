/**
 * Sahte kanal yöneticisi: testler ve demo için. Gerçek bir sağlayıcı gibi davranır:
 * gönderilen ARI'yi kaydeder, imzalı webhook gövdesi üretir, sorguyla rezervasyon verir,
 * istenirse hata döndürür. Gerçek adaptörler aynı sözleşme testlerini geçmek zorundadır.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AdapterError, type AdapterContext, type AriUpdate, type BookingEvent, type Capabilities, type ChannelManagerAdapter, type VerifiedEvent } from '../tipler.js';

export interface SahteDurum {
  roomTypes: { id: string; name: string }[];
  ratePlans: { id: string; name: string; roomTypeId: string }[];
  pushes: AriUpdate[][];
  queue: VerifiedEvent[];
  acked: string[];
  failNext?: AdapterError;
}

export const SAHTE_SIR = 'sahte-webhook-sirri';

export function sahteAdaptor(durum: SahteDurum, cap: Partial<Capabilities> = {}): ChannelManagerAdapter {
  const capabilities: Capabilities = {
    availability: true, rates: true, occupancyPricing: false,
    restrictions: ['minStay', 'closedToArrival', 'closedToDeparture', 'stopSell'],
    bookingWebhook: true, bookingPull: true, bookingAck: true,
    maxDaysPerUpdate: 31, maxUpdatesPerCall: 50, ratesTaxIncluded: false, ...cap,
  };
  const hata = () => { const e = durum.failNext; durum.failNext = undefined; if (e) throw e; };
  return {
    provider: 'sahte',
    capabilities,
    async testConnection() { hata(); },
    async listRemote() { return { roomTypes: durum.roomTypes, ratePlans: durum.ratePlans }; },
    async pushAri(_ctx: AdapterContext, updates: AriUpdate[]) {
      hata();
      if (updates.length > capabilities.maxUpdatesPerCall) throw new AdapterError('permanent', 'çok fazla güncelleme');
      durum.pushes.push(structuredClone(updates));
    },
    parseWebhook(_ctx, rawBody, headers) {
      const beklenen = createHmac('sha256', SAHTE_SIR).update(rawBody).digest();
      const gelen = Buffer.from(headers['x-signature'] ?? '', 'hex');
      if (gelen.length !== beklenen.length || !timingSafeEqual(gelen, beklenen)) throw new AdapterError('permanent', 'imza geçersiz');
      const j = JSON.parse(rawBody.toString('utf8'));
      return [{ externalEventId: j.eventId, booking: j.booking as BookingEvent }];
    },
    async pullBookings() { hata(); const events = durum.queue.splice(0); return { events }; },
    async acknowledge(_ctx, ids) { durum.acked.push(...ids); },
  };
}

/** Test yardımcısı: sahte kanal yöneticisinin göndereceği imzalı webhook */
export function sahteWebhook(eventId: string, booking: BookingEvent) {
  const body = Buffer.from(JSON.stringify({ eventId, booking }));
  return { body, headers: { 'x-signature': createHmac('sha256', SAHTE_SIR).update(body).digest('hex') } };
}
