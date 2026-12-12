// The real migration files, bundled as text (esbuild loader .sql → text; in Node they are read from disk)
import m1 from '../../../db/migrations/001_foundation.sql';
import m2 from '../../../db/migrations/002_budget.sql';
import m3 from '../../../db/migrations/003_integration.sql';
import m4 from '../../../db/migrations/004_pms_channel.sql';
import m5 from '../../../db/migrations/005_folio_booking.sql';
import m6 from '../../../db/migrations/006_pms_operations.sql';
import m7 from '../../../db/migrations/007_data_region.sql';
import m8 from '../../../db/migrations/008_folio_text_codes.sql';
import m9 from '../../../db/migrations/009_self_checkin.sql';
import m10 from '../../../db/migrations/010_modules.sql';
import m11 from '../../../db/migrations/011_tasks.sql';
import m12 from '../../../db/migrations/012_property.sql';
import m13 from '../../../db/migrations/013_onboarding.sql';
import m14 from '../../../db/migrations/014_room_moves.sql';
import m15 from '../../../db/migrations/015_website.sql';
import m16 from '../../../db/migrations/016_finance.sql';
import m17 from '../../../db/migrations/017_revenue.sql';
export const MIGRATIONS: [string, string][] = [['001', m1], ['002', m2], ['003', m3], ['004', m4], ['005', m5], ['006', m6], ['007', m7], ['008', m8], ['009', m9], ['010', m10], ['011', m11], ['012', m12], ['013', m13], ['014', m14], ['015', m15], ['016', m16], ['017', m17]];
