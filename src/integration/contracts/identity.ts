/**
 * Identity document reading and verification contracts (ADR-003; Sistem_Mimarisi.md §6.3).
 *
 * 1) IdentityVerifier — self check-in: the guest's phone takes a document photo + selfie + liveness (candidate Sumsub; backup Regula, in Turkey).
 *    Biometrics are special-category data: no session without explicit consent; images never pass through us and are deleted at the provider.
 *    A result is accepted only from a signed webhook.
 *
 * 2) DocumentScanner — ID/passport scanner at the reception desk. Reads name, surname, document number, nationality,
 *    date of birth into the guest record / KBS. No image is stored.
 *    Note: the panel runs in a browser and cannot reach a USB device directly. Options (TO BE CONFIRMED, depends on the device):
 *      a) the device maker's local service / a small desktop bridge app (via localhost),
 *      b) a scanner with a network or cloud API,
 *      c) MRZ reading with a phone/tablet camera instead of a device (Regula/Sumsub web SDK).
 */
import type { AdapterContext } from '../../modules/channel/types.js';

export interface DocumentData {
  documentType: 'tr_national_id' | 'passport' | 'other';
  givenName: string;
  familyName: string;
  documentNumber: string;       // stored encrypted, never logged
  nationality: string;          // ISO 3166-1 alpha-3
  birthDate: string;
  expiryDate?: string;
  mrzValid?: boolean;           // MRZ checksum ok
  chipVerified?: boolean;       // NFC chip read
}

export interface IdentityVerifier {
  readonly provider: string;    // 'sumsub' | 'regula'
  testConnection(ctx: AdapterContext): Promise<void>;
  /** Short-lived SDK token for the guest; no name sent to the provider, only an opaque reference */
  startSession(ctx: AdapterContext, i: { guestRef: string; locale: string; documentTypes: DocumentData['documentType'][] }):
    Promise<{ sessionRef: string; clientToken: string; expiresAt: Date }>;
  fetchResult(ctx: AdapterContext, sessionRef: string): Promise<{
    decision: 'approved' | 'rejected' | 'needs_review';
    checks: { liveness: 'pass' | 'fail' | 'unknown'; faceMatch: 'high' | 'low' | 'unknown'; documentAuthentic: 'pass' | 'fail' | 'unknown' };
    document?: DocumentData;
    rejectReasons: string[];
  }>;
  deleteMedia(ctx: AdapterContext, sessionRef: string): Promise<{ deletedAt: Date }>;
  parseWebhook(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): Array<{ externalEventId: string; sessionRef: string; type: 'review_completed' | 'session_expired' }>;
}

export interface DocumentScanner {
  readonly provider: string;    // device maker / bridge
  readonly connection: 'local_bridge' | 'network' | 'cloud' | 'camera_sdk';
  testConnection(ctx: AdapterContext): Promise<void>;
  /** "Scan document" at the desk: returns the fields read; no image returned */
  scan(ctx: AdapterContext, i: { stationId: string }): Promise<DocumentData>;
}
