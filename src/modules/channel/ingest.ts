/**
 * Bookings coming from a channel manager (ADR-002 rules 1, 2, 3, 6).
 *  1) The raw event is first written to the inbox (unique) → never lost.
 *  2) Processing: mapping, revision check, write to the book, overbooking check.
 */
import { tx, type Db, type Tx } from '../../db.js';
import { negativeAvailability, openAlert, writeReservation, type ReservationStatus } from '../pms/reservations.js';
import type { AdapterContext, BookingEvent, ChannelManagerAdapter, VerifiedEvent } from './types.js';

export interface Connection { id: string; hotel_id: string; domain?: string; provider: string; settings: Record<string, unknown>; last_cursor: string | null }

export async function getChannelConnection(db: Db, id: string): Promise<Connection> {
  const r = await db.query(`select id, hotel_id, domain, provider, settings, last_cursor from integration_connection where id = $1 and domain in ('channel_manager', 'pms')`, [id]);
  if (!r.rowCount) throw new Error('Channel connection not found');
  return r.rows[0];
}

export function adapterContext(c: Connection, idempotencyKey: string): AdapterContext {
  return { connectionId: c.id, hotelId: c.hotel_id, settings: c.settings, idempotencyKey };
}

export async function saveToInbox(db: Db, conn: Connection, events: VerifiedEvent[]): Promise<number> {
  return tx(db, [conn.hotel_id], async (c) => {
    let added = 0;
    for (const e of events) {
      const r = await c.query(
        `insert into integration_inbox (connection_id, hotel_id, external_event_id, payload, event_type) values ($1,$2,$3,$4,'booking') on conflict do nothing`,
        [conn.id, conn.hotel_id, e.externalEventId, e.booking]);
      added += r.rowCount ?? 0;
    }
    return added;
  });
}

/** Webhook: the adapter verifies the signature, the event goes to the inbox. Processing happens separately (worker). */
export async function receiveWebhook(db: Db, adapter: ChannelManagerAdapter, conn: Connection, rawBody: Buffer, headers: Record<string, string>) {
  if (!adapter.parseWebhook) throw new Error(`${adapter.provider} does not support webhooks`);
  const events = adapter.parseWebhook(adapterContext(conn, `webhook:${Date.now()}`), rawBody, headers);
  return saveToInbox(db, conn, events);
}

const STATUS: Record<BookingEvent['status'], ReservationStatus> = { new: 'confirmed', modified: 'confirmed', cancelled: 'cancelled' };

async function mapId(c: Tx, connectionId: string, kind: 'room_type' | 'rate_plan', externalId?: string): Promise<string | null> {
  if (!externalId) return null;
  const r = await c.query('select internal_id from channel_mapping where connection_id = $1 and kind = $2 and external_id = $3', [connectionId, kind, externalId]);
  return r.rows[0]?.internal_id ?? null;
}

async function processEvent(c: Tx, conn: Connection, bk: BookingEvent): Promise<'processed' | 'ignored'> {
  const previous = (await c.query('select id, external_version from reservation where connection_id = $1 and external_id = $2', [conn.id, bk.externalId])).rows[0];
  if (previous && previous.external_version != null && Number(previous.external_version) >= bk.revision) return 'ignored'; // old or repeated

  const rooms = [];
  let unmapped = false;
  for (const r of bk.rooms) {
    const roomTypeId = await mapId(c, conn.id, 'room_type', r.remoteRoomTypeId);
    const ratePlanId = await mapId(c, conn.id, 'rate_plan', r.remoteRatePlanId);
    if (!roomTypeId) unmapped = true;
    rooms.push({ roomTypeId, ratePlanId, externalRoomType: r.remoteRoomTypeId, externalRatePlan: r.remoteRatePlanId, adults: r.adults, children: r.children,
      nightly: r.nightly?.map((n) => ({ day: n.date, amount: n.amount })), amount: r.amount });
  }
  const result = await writeReservation(c, {
    hotelId: conn.hotel_id, source: 'channel_manager', connectionId: conn.id, externalId: bk.externalId, externalVersion: bk.revision, channel: bk.channel,
    status: STATUS[bk.status], checkIn: bk.arrival, checkOut: bk.departure, currency: bk.currency, total: bk.total, taxIncluded: bk.taxIncluded,
    commission: bk.commission, guest: { name: bk.guest?.name, email: bk.guest?.email, phone: bk.guest?.phone },
    paymentStatus: bk.payment ? (bk.payment.collectedBy === 'ota' ? 'ota_collected' : 'hotel_to_collect') : undefined,
    paymentRef: bk.payment?.token, unmapped, bookedAt: bk.bookedAt, cancelledAt: bk.cancelledAt, rooms,
  });

  if (unmapped) {
    await openAlert(c, { hotelId: conn.hotel_id, rule: 'CHN-UNMAPPED', priority: 'high', key: `unmapped:${result.id}`,
      message: `${bk.channel} booking ${bk.externalId}: room type not mapped. The booking is saved; assign the room type and complete the mapping.`,
      reason: { externalRoomTypes: bk.rooms.map((r) => r.remoteRoomTypeId) } });
  }
  if (STATUS[bk.status] === 'confirmed') {
    const negative = await negativeAvailability(c, result.affectedRoomTypes, result.affectedDays);
    if (negative.length) {
      await c.query('update reservation set overbooked = true where id = $1', [result.id]);
      await openAlert(c, { hotelId: conn.hotel_id, rule: 'CHN-OVERBOOKING', priority: 'high', key: `overbooking:${result.id}`,
        message: `Overbooking: ${bk.channel} booking ${bk.externalId} arrived with no room available (${negative.map((e) => e.day).join(', ')}). Sending 0 to all channels.`,
        reason: negative });
    }
  }
  return 'processed';
}

/** Processes pending inbox events in order. Each event in its own transaction: if one fails, the others continue. */
export async function processInbox(db: Db, conn: Connection, adapter?: ChannelManagerAdapter) {
  const pending = (await db.query(`select id, external_event_id, payload from integration_inbox where connection_id = $1 and status = 'received' order by id`, [conn.id])).rows;
  const result = { processed: 0, ignored: 0, error: 0 };
  const received: string[] = [];
  for (const e of pending) {
    try {
      const status = await tx(db, [conn.hotel_id], async (c) => {
        const s = await processEvent(c, conn, e.payload);
        await c.query(`update integration_inbox set status = $2, processed_at = now(), error = null where id = $1`, [e.id, s]);
        return s;
      });
      result[status]++;
      received.push(e.external_event_id);
    } catch (err) {
      result.error++;
      await db.query(`update integration_inbox set status = 'error', error = $2 where id = $1`, [e.id, (err as Error).message]);
      await tx(db, [conn.hotel_id], (c) => openAlert(c, { hotelId: conn.hotel_id, rule: 'CHN-INGEST-ERROR', priority: 'high', key: `ingest_error:${e.id}`,
        message: `A channel booking could not be processed (${e.external_event_id}): ${(err as Error).message}`, reason: { inboxId: e.id } }));
    }
  }
  if (adapter?.acknowledge && adapter.capabilities.bookingAck && received.length) await adapter.acknowledge(adapterContext(conn, `ack:${received[0]}`), received);
  return result;
}

/** Reconciliation: a regular pull catches what a missed webhook dropped (ADR-002 rule 8). */
export async function pullAndProcess(db: Db, adapter: ChannelManagerAdapter, conn: Connection) {
  if (!adapter.pullBookings) return { processed: 0, ignored: 0, error: 0 };
  const { events, nextCursor } = await adapter.pullBookings(adapterContext(conn, `pull:${Date.now()}`), conn.last_cursor ?? undefined);
  await saveToInbox(db, conn, events);
  await db.query('update integration_connection set last_pull_at = now(), last_cursor = coalesce($2, last_cursor) where id = $1', [conn.id, nextCursor ?? null]);
  return processInbox(db, conn, adapter);
}
