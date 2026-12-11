/** ADR-010: every hotel has a data region; it is the region of the deployment that created it. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createHotel } from '../src/modules/budget/repository.js';
import { dataRegion } from '../src/config.js';
import { tempDb } from './helpers.js';

let db: Db, close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await tempDb('region')); });
afterAll(async () => { delete process.env.DATA_REGION; await close?.(); });

describe('data region', () => {
  it('R-01/R-02: default deployment is the EU region; a hotel takes the region of its deployment', async () => {
    delete process.env.DATA_REGION;
    const eu = await createHotel(db, { name: 'EU hotel', room_count: 5, reporting_currency: 'EUR' });
    process.env.DATA_REGION = 'tr';
    const tr = await createHotel(db, { name: 'TR hotel', room_count: 5, reporting_currency: 'TRY' });
    const rows = (await db.query('select id, data_region from hotel where id = any($1::uuid[])', [[eu, tr]])).rows;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.data_region]))).toEqual({ [eu]: 'eu', [tr]: 'tr' });
  });

  it('only known regions; anything else stops the deployment from starting', async () => {
    process.env.DATA_REGION = 'us';
    expect(() => dataRegion()).toThrow(/DATA_REGION/);
    await expect(db.query(`insert into hotel (name, room_count, reporting_currency, data_region) values ('x', 1, 'EUR', 'us')`)).rejects.toThrow();
    delete process.env.DATA_REGION;
  });
});
