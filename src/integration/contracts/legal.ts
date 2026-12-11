/**
 * Legal reporting contracts (ADR-003 inventory #4 KBS, #5 TGA). Source: Sistem_Mimarisi.md §6.6, §5.8.
 *
 * KBS (Kimlik Bildirim Sistemi) — guest arrival and departure reports to the police / gendarmerie, via an integrator.
 *  - Trigger: check-in at the desk, or the first door unlock in self check-in (decision 24 Nov). Departure report at check-out.
 *  - Each guest is reported SEPARATELY, as a separate job; one failure does not block the others.
 *  - Idempotency key: `kbs:check_in:{guestId}` / `kbs:check_out:{guestId}` (no double reports).
 *  - When retries run out: urgent alert (panel + WhatsApp); the hotel reports by hand and marks "reported manually".
 *  - With an external PMS: if the external PMS reports to KBS, we do not (no double reports) — a hotel setting.
 *  - Reporting deadline and responsible party to be asked to the lawyer (architecture C2). Required fields to be confirmed with the integrator.
 *
 * TGA (Turkey Tourism Promotion and Development Agency) daily accommodation statistics — mandatory since 16 June 2026.
 *  - Trigger: nightly batch after the previous day closes. Idempotency key: `tga:{hotelId}:{day}`.
 *  - Aggregate numbers only; no personal data.
 *  - Submission path via a software platform and the field list are TO BE CONFIRMED (architecture App. A3). Fields below are [PLACEHOLDER].
 *  - With an external PMS, the external PMS submits TGA; we do not.
 */
import type { AdapterContext } from '../../modules/channel/types.js';

// ---------------------------------------------------------------- KBS

export interface KbsCapabilities {
  checkIn: boolean;
  checkOut: boolean;
  /** Immediate accept/reject, or a status query */
  asyncStatus: boolean;
  /** Police area, gendarmerie area */
  regions: Array<'police' | 'gendarmerie'>;
  /** Whether the provider itself prevents duplicate reports */
  idempotent: boolean;
}

/** Field list TO BE CONFIRMED with the integrator; minimum: given name, family name, ID number, arrival-departure (architecture §6.6). */
export interface KbsGuest {
  givenName: string;
  familyName: string;
  documentType: 'tr_national_id' | 'passport';
  documentNumber: string;      // stored encrypted; never logged
  nationality: string;         // ISO 3166-1 alpha-3
  birthDate?: string;          // [PLACEHOLDER] required?
}

export interface KbsReporter {
  readonly provider: string;   // 'bulutkbs' | 'kimlikbildirim' | ...
  readonly capabilities: KbsCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  reportCheckIn(ctx: AdapterContext, p: { guest: KbsGuest; checkInAt: Date; roomNo: string; expectedCheckOut: string }):
    Promise<{ submissionRef: string; status: 'accepted' | 'pending' }>;
  reportCheckOut(ctx: AdapterContext, p: { submissionRef?: string; guest: KbsGuest; checkOutAt: Date }):
    Promise<{ status: 'accepted' | 'pending' }>;
  getStatus?(ctx: AdapterContext, submissionRef: string): Promise<{ status: 'accepted' | 'pending' | 'rejected'; reason?: string }>;
}

// ---------------------------------------------------------------- TGA

export interface TgaCapabilities {
  dailyReport: boolean;
  /** Whether a correction for a past day can be submitted */
  corrections: boolean;
}

/** Daily accommodation statistics. Fields TO BE CONFIRMED with TGA; aggregate numbers only, no personal data. */
export interface TgaDailyReport {
  date: string;                          // YYYY-MM-DD
  roomsAvailable: number;
  roomsSold: number;
  arrivals: number;
  departures: number;
  guestNights: number;
  byNationality: Array<{ nationality: string; guests: number; nights: number }>;   // [PLACEHOLDER] required breakdown
  facilityRef?: string;                  // [PLACEHOLDER] facility / licence number
}

export interface TgaReporter {
  readonly provider: string;
  readonly capabilities: TgaCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  submitDailyReport(ctx: AdapterContext, report: TgaDailyReport): Promise<{ submissionRef: string; status: 'accepted' | 'pending' }>;
  submitCorrection?(ctx: AdapterContext, report: TgaDailyReport): Promise<{ submissionRef: string; status: 'accepted' | 'pending' }>;
}
