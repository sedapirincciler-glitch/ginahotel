/**
 * External PMS contract (ADR-003): for hotels that do not use the GinaHotel PMS but use the other modules
 * (budget, P&L, KPI, revenue management, self check-in, guest messaging).
 *
 * Rules:
 *  - The hotel has `booking_source = 'external_pms'`. Reservations are a read-only MIRROR here (source 'external_pms').
 *  - The mirror uses the same write path as the channel layer (writeReservation): unique, revision-ordered, revenue split per night.
 *  - We never push availability/rates to a channel manager; distribution is the external PMS's job.
 *  - Write capabilities (create reservation, post to folio, room status) vary by PMS; a feature is off where unsupported.
 *  - No HotelRunner adapter is written (the registry and the database refuse it).
 */
import type { AdapterContext, BookingEvent, RemoteItem, VerifiedEvent } from '../../modules/channel/types.js';

export interface PmsCapabilities {
  reservationsRead: boolean;
  /** Pushes changes as they happen; otherwise regular polling */
  webhooks: boolean;
  /** Past years' reservations (last-year comparison, pace) */
  history: boolean;
  /** Room inventory and closed/maintenance rooms (KPI denominator) */
  roomsRead: boolean;
  /** Write a reservation from our own booking engine into the external PMS */
  reservationsWrite: boolean;
  /** Post check-in extras and payments to the folio */
  folioPost: boolean;
  /** Housekeeping: read/write room status */
  roomStatusRead: boolean;
  roomStatusWrite: boolean;
  /** Write rates (phase 2 revenue management recommendation, with owner approval) */
  ratesWrite: boolean;
}

export interface PmsRoom { remoteId: string; number: string; remoteRoomTypeId: string; active: boolean }
export interface PmsClosure { remoteRoomId: string; from: string; to: string; reason?: string }

export interface PmsAdapter {
  readonly provider: string;
  readonly capabilities: PmsCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  listRoomTypes(ctx: AdapterContext): Promise<RemoteItem[]>;
  listRooms?(ctx: AdapterContext): Promise<{ rooms: PmsRoom[]; closures: PmsClosure[] }>;

  /** Incremental: changed reservations (BookingEvent, the same canonical model as the channel layer) */
  pullReservations(ctx: AdapterContext, cursor?: string): Promise<{ events: VerifiedEvent[]; nextCursor?: string }>;
  /** History import by stay date range */
  pullHistory?(ctx: AdapterContext, from: string, to: string, cursor?: string): Promise<{ events: VerifiedEvent[]; nextCursor?: string }>;
  parseWebhook?(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): VerifiedEvent[];

  createReservation?(ctx: AdapterContext, booking: BookingEvent): Promise<{ remoteId: string }>;
  postFolioItem?(ctx: AdapterContext, item: { remoteReservationId: string; description: string; amount: string; currency: string; kind: 'charge' | 'payment' }): Promise<void>;
  setRoomStatus?(ctx: AdapterContext, remoteRoomId: string, status: 'dirty' | 'clean' | 'inspected'): Promise<void>;
}
