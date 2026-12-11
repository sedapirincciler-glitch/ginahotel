/**
 * Creates the first GinaHotel platform admin (ADR-006). The password comes from an environment variable,
 * not the command line (so it does not end up in shell history):
 *
 *   ADMIN_PASSWORD='...' npm run admin:create -- cenk@ginahotel.com "Cenk"
 *
 * 2FA setup is required at the first login.
 */
import { createDb, migrate } from '../src/db.js';
import { createUser } from '../src/modules/auth/repository.js';

const [email, name] = process.argv.slice(2);
const password = process.env.ADMIN_PASSWORD;
if (!email || !name || !password) {
  console.error('Usage: ADMIN_PASSWORD=... npm run admin:create -- <email> "<name>"');
  process.exit(1);
}
const db = createDb();
await migrate(db);
const id = await createUser(db, { email, name, password, isPlatformAdmin: true });
console.log(`Platform admin created: ${email} (${id}). 2FA setup will be required at the first login.`);
await db.end();
