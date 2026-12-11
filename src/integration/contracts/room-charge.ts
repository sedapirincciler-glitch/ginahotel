/**
 * "Charge to room" — restaurant/bar POS and cash registers posting charges to the room folio. PHASE 2 (proposal).
 *
 * Approach: instead of an adapter per POS brand, we open endpoints in OUR OWN OPEN API; the POS vendor connects to us.
 *   GET  /v1/posting/rooms/{roomNo}/guests   → guest(s) in the room, credit limit / permission
 *   POST /v1/posting/charges                 → post the charge to the folio (unique POS receipt reference)
 *   POST /v1/posting/charges/{id}/void       → void
 * If needed, a bridge for common PMS interface protocols (e.g. FIAS-like) will be considered — TO BE CONFIRMED.
 *
 * Rules:
 *  - Only an in-house guest's room (checked in, not checked out), and the guest must have allowed charges to the room.
 *  - Idempotency key: `pos:{connectionId}:{posReceiptNo}` — the same receipt is never posted twice.
 *  - The POS gets only the guest's initials / surname (for verification); no contact or ID data.
 *  - Whether the register prints an information receipt and how the charge enters the hotel invoice: TO BE CONFIRMED with the accountant (H5).
 *  - With an external PMS this endpoint is off; the POS connects to the external PMS.
 */
export interface RoomGuestLookup {
  roomNo: string;
  guests: Array<{ guestRef: string; displayName: string; checkOut: string; postingAllowed: boolean; creditLimit?: string }>;
}

export interface PostChargeRequest {
  posReference: string;          // POS receipt number (unique)
  outlet: string;                // "Restaurant", "Bar", "Spa"
  roomNo: string;
  guestRef: string;
  items: Array<{ description: string; quantity: string; unitPrice: string; vatRate: string }>;
  total: string;
  currency: string;
  postedAt: string;
  cashierRef?: string;
}

export interface PostChargeResult {
  chargeId: string;
  status: 'posted' | 'rejected';
  rejectReason?: 'guest_not_in_house' | 'posting_not_allowed' | 'credit_limit' | 'duplicate';
}
