/**
 * Competitor prices from a licensed rate-shopping provider (ADR-021, K-49). No collection from OTAs without their
 * written permission. Provider to be chosen (quotes: Aggregate Intelligence, Lighthouse, Expedia Rapid); the fake
 * provider exists to test the path end to end.
 */
export interface ShopRequest {
  /** The hotel's competitor set, by the provider's id or by name + city when the provider can match */
  competitors: Array<{ id: string; name: string; external_id?: string | null }>;
  from: string;            // first stay date
  days: number;            // how many stay dates
  currency: 'EUR' | 'TRY';
  adults: number;          // the comparison unit: one night, this many adults, the competitor's cheapest standard room
}
export interface ShopResult {
  rates: Array<{ competitor_id: string; day: string; price: number | null; currency: 'EUR' | 'TRY'; channel?: string; sold_out?: boolean }>;
  shopped_at: string;
}
export interface RateShopper {
  shop(req: ShopRequest): Promise<ShopResult>;
}
