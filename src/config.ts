/**
 * Deployment settings (ADR-010). Each deployment (application + database) serves one data region.
 * DATA_REGION: 'eu' (default, Frankfurt) or 'tr' (when a Türkiye region is opened).
 */
export const REGIONS = ['eu', 'tr'] as const;
export type Region = typeof REGIONS[number];

export function dataRegion(): Region {
  const r = (process.env.DATA_REGION ?? 'eu') as Region;
  if (!REGIONS.includes(r)) throw new Error(`DATA_REGION must be one of ${REGIONS.join(', ')}`);
  return r;
}
