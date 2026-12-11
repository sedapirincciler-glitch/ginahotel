/**
 * Contract for the price recommendation engine (ADR-004).
 * In the MVP a simple rule-based provider runs; the engine built in the incubation programme implements the same interface.
 * The engine may be a separate Python worker: it then writes recommendations to a `rate_recommendation` table in the same shape.
 */
export interface RecommendationContext {
  hotelId: string;
  /** Day range to recommend for */
  from: string;
  to: string;
}

export interface RateRecommendation {
  ratePlanId: string;
  day: string;
  currentPrice: string | null;
  /** Direction only (rule-based provider) or an amount (engine) */
  direction: 'increase' | 'decrease' | 'keep';
  recommendedPrice?: string;
  recommendedMinStay?: number;
  /** 0–1 */
  confidence: number;
  /** Reason shown to the owner, e.g. "8% behind budget; at this point last year 5 more rooms were booked" */
  reason: string;
  /** Explainability (NFR-07): inputs used */
  inputs: Record<string, unknown>;
  /** Within the autopilot threshold (may be applied without approval if the owner turned autopilot on) */
  autopilotEligible: boolean;
}

export interface RateRecommender {
  readonly name: string;    // 'rule_based' | 'gina_engine_v1' ...
  readonly version: string;
  recommend(ctx: RecommendationContext): Promise<RateRecommendation[]>;
}
