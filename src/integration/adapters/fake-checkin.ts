/**
 * Fake providers for self check-in (tests and the browser demo). They behave like the real services:
 *  - identity (like Sumsub): a session per guest, the result is decided on the provider's side, a SIGNED webhook says
 *    "review completed", and the result is read back with fetchResult; media can be deleted.
 *  - lock (like Seam): devices, time-bound codes, offline devices refuse codes, unlock events by signed webhook.
 *  - KBS (like Bulut KBS): check-in / check-out reports, can fail on demand.
 *  - messaging (like Twilio WhatsApp / Netgsm): keeps the messages so the demo can show the guest's phone.
 * Real adapters must pass the same tests (tests/checkin.test.ts).
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { IntegrationError } from '../errors.js';
import type { DocumentData, IdentityVerifier } from '../contracts/identity.js';
import type { AccessControl, AccessEvent, DeviceInfo } from '../contracts/access.js';
import type { KbsReporter, KbsGuest } from '../contracts/legal.js';
import type { MessagingProvider, OutgoingMessage } from '../contracts/messaging.js';

export const FAKE_WEBHOOK_SECRET = 'fake-checkin-webhook-secret';
const sign = (body: string) => createHmac('sha256', FAKE_WEBHOOK_SECRET).update(body).digest('hex');
function verify(raw: Buffer, headers: Record<string, string>) {
  const got = Buffer.from(String(headers['x-signature'] ?? ''), 'utf8'), want = Buffer.from(sign(raw.toString('utf8')), 'utf8');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new IntegrationError('auth', 'Bad webhook signature');
}
const signed = (payload: unknown) => { const body = JSON.stringify(payload); return { body: Buffer.from(body), headers: { 'x-signature': sign(body) } }; };

// ---------------------------------------------------------------- identity
export type IdentityOutcome = 'approved' | 'low_face_match' | 'fake_document' | 'minor' | 'expired_document';
type IdResult = Awaited<ReturnType<IdentityVerifier['fetchResult']>>;
export interface FakeIdentityState { sessions: Map<string, { guestRef: string; result?: IdResult; mediaDeleted?: boolean }> }
export const newFakeIdentityState = (): FakeIdentityState => ({ sessions: new Map() });

export function fakeIdentity(state: FakeIdentityState): IdentityVerifier {
  return {
    provider: 'fake',
    async testConnection() {},
    async startSession(_ctx, i) {
      const sessionRef = `idv_${randomUUID()}`;
      state.sessions.set(sessionRef, { guestRef: i.guestRef });
      return { sessionRef, clientToken: `tok_${randomUUID()}`, expiresAt: new Date(Date.now() + 30 * 60000) };
    },
    async fetchResult(_ctx, ref) {
      const s = state.sessions.get(ref);
      if (!s) throw new IntegrationError('permanent', 'Unknown session');
      if (!s.result) return { decision: 'needs_review', checks: { liveness: 'unknown', faceMatch: 'unknown', documentAuthentic: 'unknown' }, rejectReasons: ['not_finished'] };
      return s.result;
    },
    async deleteMedia(_ctx, ref) { const s = state.sessions.get(ref); if (s) s.mediaDeleted = true; return { deletedAt: new Date() }; },
    parseWebhook(_ctx, raw, headers) { verify(raw, headers); const e = JSON.parse(raw.toString('utf8')); return [{ externalEventId: e.id, sessionRef: e.sessionRef, type: e.type }]; },
  };
}

/** Plays the guest finishing the provider's camera screens; returns the signed webhook the provider would send */
export function completeFakeIdentity(state: FakeIdentityState, sessionRef: string, outcome: IdentityOutcome, person: { givenName: string; familyName: string; documentType?: DocumentData['documentType']; nationality?: string }) {
  const s = state.sessions.get(sessionRef);
  if (!s) throw new Error('unknown session');
  const year = new Date().getUTCFullYear();
  const doc: DocumentData = {
    documentType: person.documentType ?? 'passport', givenName: person.givenName, familyName: person.familyName,
    documentNumber: person.documentType === 'tr_national_id' ? '1' + String(Math.floor(Math.random() * 1e10)).padStart(10, '0') : 'P' + Math.floor(Math.random() * 1e8),
    nationality: person.nationality ?? 'TUR', birthDate: outcome === 'minor' ? `${year - 15}-04-02` : '1988-04-02',
    expiryDate: outcome === 'expired_document' ? `${year - 1}-01-01` : `${year + 6}-01-01`, mrzValid: true,
  };
  const checks = {
    liveness: 'pass' as const,
    faceMatch: outcome === 'low_face_match' ? 'low' as const : 'high' as const,
    documentAuthentic: outcome === 'fake_document' ? 'fail' as const : 'pass' as const,
  };
  s.result = {
    decision: outcome === 'approved' || outcome === 'minor' || outcome === 'expired_document' ? 'approved' : outcome === 'fake_document' ? 'rejected' : 'needs_review',
    checks, document: doc, rejectReasons: outcome === 'fake_document' ? ['document_not_authentic'] : outcome === 'low_face_match' ? ['face_mismatch'] : [],
  };
  return signed({ id: `evt_${randomUUID()}`, sessionRef, type: 'review_completed' });
}

// ---------------------------------------------------------------- lock
export interface FakeLockState {
  devices: Map<string, DeviceInfo>;
  codes: Map<string, { deviceRef: string; code: string; validFrom: Date; validTo: Date; state: 'set' | 'removed' }>;
}
export const newFakeLockState = (): FakeLockState => ({ devices: new Map(), codes: new Map() });

export function fakeLock(state: FakeLockState): AccessControl {
  return {
    provider: 'fake',
    capabilities: { timeBoundCodes: true, offlineCodes: true, unlockEvents: true, batteryReporting: true, mobileKeys: false, rfidCards: false, codeLength: { min: 6, max: 6 } },
    async testConnection() {},
    async listDevices() { return [...state.devices.values()]; },
    async createTimeBoundCode(_ctx, i) {
      const d = state.devices.get(i.deviceRef);
      if (!d) throw new IntegrationError('permanent', 'Unknown device');
      if (!d.online) throw new IntegrationError('transient', 'Device offline');
      const codeRef = `code_${randomUUID()}`;
      state.codes.set(codeRef, { deviceRef: i.deviceRef, code: i.code, validFrom: i.validFrom, validTo: i.validTo, state: 'set' });
      return { codeRef, state: 'set' };
    },
    async updateCodeWindow(_ctx, ref, w) { const c = state.codes.get(ref); if (c) { c.validFrom = w.validFrom; c.validTo = w.validTo; } return { state: 'set' }; },
    async revokeCode(_ctx, ref) { const c = state.codes.get(ref); if (c) c.state = 'removed'; return { state: 'removed' }; },
    async createOfflineBackupCode(_ctx, i) { return { code: String(100000 + Math.floor(Math.random() * 900000)), validFrom: i.validFrom, validTo: i.validTo }; },
    parseWebhook(_ctx, raw, headers) {
      verify(raw, headers);
      const e = JSON.parse(raw.toString('utf8'));
      const event: AccessEvent = e.event.type === 'unlocked' ? { ...e.event, occurredAt: new Date(e.event.occurredAt) } : e.event;
      return [{ externalEventId: e.id, event }];
    },
  };
}

/** Plays someone typing a code on the lock. Wrong or expired codes do not open (and send nothing). */
export function pressFakeLock(state: FakeLockState, deviceRef: string, code: string, at = new Date()) {
  const hit = [...state.codes.entries()].find(([, c]) => c.deviceRef === deviceRef && c.code === code && c.state === 'set' && c.validFrom <= at && at < c.validTo);
  if (!hit) return null;
  return signed({ id: `evt_${randomUUID()}`, event: { type: 'unlocked', deviceRef, codeRef: hit[0], method: 'pin', occurredAt: at.toISOString() } });
}

// ---------------------------------------------------------------- KBS
export interface FakeKbsState { reports: Array<{ kind: 'in' | 'out'; ref: string; guest: KbsGuest; roomNo?: string; at: Date }>; failNext?: IntegrationError }
export const newFakeKbsState = (): FakeKbsState => ({ reports: [] });

export function fakeKbs(state: FakeKbsState): KbsReporter {
  const fail = () => { const e = state.failNext; state.failNext = undefined; if (e) throw e; };
  return {
    provider: 'fake',
    capabilities: { checkIn: true, checkOut: true, asyncStatus: false, regions: ['police', 'gendarmerie'], idempotent: false },
    async testConnection() {},
    async reportCheckIn(_ctx, p) { fail(); const ref = `kbs_${randomUUID()}`; state.reports.push({ kind: 'in', ref, guest: p.guest, roomNo: p.roomNo, at: p.checkInAt }); return { submissionRef: ref, status: 'accepted' }; },
    async reportCheckOut(_ctx, p) { fail(); state.reports.push({ kind: 'out', ref: p.submissionRef ?? '', guest: p.guest, at: p.checkOutAt }); return { status: 'accepted' }; },
  };
}

// ---------------------------------------------------------------- messaging
export interface FakeMessagingState { sent: Array<OutgoingMessage & { ref: string; at: Date }>; failNext?: IntegrationError }
export const newFakeMessagingState = (): FakeMessagingState => ({ sent: [] });
export function fakeMessaging(state: FakeMessagingState): MessagingProvider {
  return {
    provider: 'fake',
    async send(_ctx, m) { const e = state.failNext; state.failNext = undefined; if (e) throw e; const ref = `msg_${randomUUID()}`; state.sent.push({ ...m, ref, at: new Date() }); return { messageRef: ref }; },
  };
}
