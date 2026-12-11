/**
 * Voice assistant (phone / call centre) contract — ADR-005, ADR-003 inventory #18. Phase 2.
 *
 * Shape:
 *   The guest calls the hotel number → the hotel forwards the number → a BTK-licensed operator in Turkey (SIP trunk)
 *   → a voice AI platform (speech-to-text, language model, text-to-speech, transfer)
 *   → the platform calls our "tool" endpoints (availability, price, hold, payment link, transfer)
 *   → a call it cannot resolve is transferred to a real person chosen by the hotel.
 *
 * We write no code against the phone operator: the number and SIP trunk are configuration. The only external system we
 * talk to is the voice AI platform; changing platforms only changes this adapter.
 *
 * Rules (same numbers as ADR-005 S-01..S-12):
 *  S-01 The assistant says at the start of the call that it is an AI and (if on) that the call is recorded.
 *  S-02 Card number, expiry and CVV are NEVER asked by phone; if spoken they are not transcribed (masking).
 *       Payment only by link: the guest enters the card on the provider's 3D Secure page.
 *  S-03 Before giving details of an existing booking: verification by booking number + caller number or surname.
 *  S-04 Write actions (hold, payment link, message) carry an idempotency key: `voice:<callId>:<toolCallId>`.
 *  S-05 A hold is the same as a self-booking hold: it reduces availability and is pushed to channels; it drops when it expires.
 *  S-08 Transfer-to-human conditions and the callback task when the transfer fails: ADR-005 §4.
 *  S-10 Call recording is OFF by default; we keep the call summary and outcome. Transcript retention with the lawyer.
 */
import type { AdapterContext } from '../../modules/channel/types.js';

export interface VoiceCapabilities {
  inbound: boolean;
  outbound: boolean;             // not used in the first release (ADR-005 §7)
  coldTransfer: boolean;         // hand the call to a number
  warmTransfer: boolean;         // brief the agent first, then connect
  sipTrunk: boolean;             // bring our own operator's number (BYOC)
  customLlm: boolean;            // can use the Claude API as the language model
  toolWebhooks: boolean;         // calls our endpoints during the conversation
  recordingOptional: boolean;    // recording can be turned off
  languages: string[];           // e.g. ['tr', 'en', 'de', 'ru'] — Turkish quality to be tested
  dataRegion: string;            // for the KVKK cross-border transfer inventory
}

/** Per-hotel assistant settings. Texts come from the hotel; the assistant never makes things up and transfers what it does not know. */
export interface VoiceAgentConfig {
  hotelId: string;
  greeting: string;              // includes the S-01 announcement
  languages: string[];
  /** The hotel's knowledge base: address, check-in/out times, breakfast, parking, pets, cancellation policy … */
  knowledge: { topic: string; answer: string }[];
  transferTargets: TransferTarget[];
  /** Hold duration by phone (minutes). Self-booking is 15; phone default 30 — analyst to confirm */
  holdMinutes: number;
  recording: boolean;            // S-10, default false
  toolEndpoint: string;          // https://<api>/v1/voice/tools/<connectionId> (signed)
}

export interface TransferTarget {
  name: string;                  // "Reception", "On duty", "GinaHotel centre"
  phone: string;                 // E.164
  /** Day of week (1=Mon) and time range, in the hotel's time zone */
  hours: { days: number[]; from: string; to: string }[];
  /** Seconds before moving to the next target if unanswered */
  ringSeconds: number;
}

/** Tools the assistant may call. Names are part of the API contract and do not change. */
export type VoiceToolName =
  | 'hotel_info'            // answer from the knowledge base
  | 'check_availability'    // dates, guests, room type → available?
  | 'quote_price'           // rate plan, total, cancellation terms
  | 'hold_booking'          // S-05: create a hold (name, phone, optional email)
  | 'send_payment_link'     // payment page link for the hold: whatsapp | sms | email
  | 'get_payment_status'    // has the payment arrived while the guest is on the line
  | 'find_booking'          // existing booking, with S-03 verification
  | 'take_message'          // callback / note task
  | 'transfer_to_human';    // §4 conditions; transfer with a summary

export interface VoiceToolCall {
  callId: string;
  toolCallId: string;
  tool: VoiceToolName;
  args: Record<string, unknown>;
  callerNumber?: string;         // E.164; only for verification and messages
}

export interface VoiceToolResult {
  ok: boolean;
  /** Short, verified information the assistant tells the guest */
  say?: string;
  data?: Record<string, unknown>;
  /** If a tool fails, the assistant transfers to a human (§4 K-7) */
  errorClass?: 'not_found' | 'not_available' | 'verification_failed' | 'temporary' | 'not_supported';
}

export type CallOutcome = 'resolved_by_ai' | 'booking_held' | 'paid' | 'transferred' | 'transfer_failed_callback' | 'abandoned';

export interface VoiceCallEvent {
  externalEventId: string;       // unique; written to the inbox with this key
  callId: string;
  type: 'started' | 'transferred' | 'transfer_failed' | 'ended';
  at: Date;
  /** On `ended`: the platform's summary and duration; transcript only if the retention rule allows */
  summary?: string;
  durationSeconds?: number;
  transferredTo?: string;
}

export interface VoiceAgentProvider {
  readonly provider: string;
  readonly capabilities: VoiceCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  /** Creates or updates the hotel's assistant (knowledge base, transfer list, tool endpoint) */
  upsertAgent(ctx: AdapterContext, config: VoiceAgentConfig): Promise<{ agentId: string }>;
  /** Attaches the phone number (SIP trunk) to the assistant */
  assignNumber(ctx: AdapterContext, agentId: string, phoneNumber: string): Promise<void>;
  /** Verifies the signature of a tool call / event from the platform and converts it to the canonical model */
  parseToolCall(ctx: AdapterContext, headers: Record<string, string>, rawBody: Buffer): VoiceToolCall;
  parseEvent(ctx: AdapterContext, headers: Record<string, string>, rawBody: Buffer): VoiceCallEvent;
  /** Reconciliation: re-reads the call state from the platform for a missed event */
  getCall(ctx: AdapterContext, callId: string): Promise<VoiceCallEvent>;
}
