/**
 * Shared channel manager contract (ADR-002), aligned with OpenTravel concepts:
 *   AriUpdate    ≈ OTA_HotelAvailNotif / OTA_HotelRateAmountNotif
 *   BookingEvent ≈ OTA_HotelResNotif
 * The core knows no provider; it only knows the types in this file.
 */

export { AdapterError, type ErrorKind } from '../../integration/errors.js';

export type Restriction = 'minStay' | 'maxStay' | 'closedToArrival' | 'closedToDeparture' | 'stopSell';

export interface Capabilities {
  availability: boolean;
  rates: boolean;
  /** Price by number of guests */
  occupancyPricing: boolean;
  restrictions: Restriction[];
  bookingWebhook: boolean;
  bookingPull: boolean;
  /** Tell the channel manager that a booking was received */
  bookingAck: boolean;
  /** Maximum day range in one update */
  maxDaysPerUpdate: number;
  /** Maximum updates per call */
  maxUpdatesPerCall: number;
  /** Whether the channel expects tax-included rates */
  ratesTaxIncluded: boolean;
}

export interface AdapterContext {
  connectionId: string;
  hotelId: string;
  settings: Record<string, unknown>;
  /** Decrypted credentials (API key etc.); never logged */
  credentials?: Record<string, string>;
  idempotencyKey: string;
}

/** Availability / rate / restrictions for a range. A missing field is not sent. */
export interface AriUpdate {
  remoteRoomTypeId: string;
  /** Rates and restrictions only */
  remoteRatePlanId?: string;
  dateFrom: string; // YYYY-MM-DD, inclusive
  dateTo: string;   // YYYY-MM-DD, inclusive
  availability?: number;
  /** Decimal string; no floats */
  rate?: string;
  currency?: string;
  minStay?: number | null;
  maxStay?: number | null;
  closedToArrival?: boolean;
  closedToDeparture?: boolean;
  stopSell?: boolean;
}

export interface BookingRoom {
  remoteRoomTypeId: string;
  remoteRatePlanId?: string;
  adults: number;
  children: number;
  /** Per-night amounts if given (source_nightly); otherwise the total is split equally */
  nightly?: Array<{ date: string; amount: string }>;
  amount?: string;
}

export interface BookingEvent {
  externalId: string;
  /** Increasing revision number; otherwise the event time (ms) */
  revision: number;
  status: 'new' | 'modified' | 'cancelled';
  /** 'booking.com', 'expedia', 'airbnb', 'direct', ... */
  channel: string;
  arrival: string;
  departure: string;
  currency: string;
  total: string;
  taxIncluded?: boolean;
  commission?: string;
  bookedAt?: string;
  cancelledAt?: string;
  rooms: BookingRoom[];
  guest?: { name?: string; email?: string; phone?: string };
  /** Card data is never accepted. Only who collects and the payment provider token. */
  payment?: { collectedBy: 'ota' | 'hotel'; token?: string };
}

export interface VerifiedEvent {
  externalEventId: string;
  booking: BookingEvent;
}

export interface RemoteItem { id: string; name: string; roomTypeId?: string }

export interface ChannelManagerAdapter {
  readonly provider: string;
  readonly capabilities: Capabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  /** Room types and rate plans at the channel manager, for the mapping screen */
  listRemote(ctx: AdapterContext): Promise<{ roomTypes: RemoteItem[]; ratePlans: RemoteItem[] }>;
  pushAri(ctx: AdapterContext, updates: AriUpdate[]): Promise<void>;
  /** Verifies the signature over the raw body; AdapterError('permanent') if invalid */
  parseWebhook?(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): VerifiedEvent[];
  pullBookings?(ctx: AdapterContext, cursor?: string): Promise<{ events: VerifiedEvent[]; nextCursor?: string }>;
  acknowledge?(ctx: AdapterContext, externalEventIds: string[]): Promise<void>;
}
