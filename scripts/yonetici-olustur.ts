/**
 * İlk GinaHotel yöneticisini oluşturur (ADR-006). Şifre komut satırında değil, ortam değişkeninde verilir
 * (kabuk geçmişine düşmesin):
 *
 *   YONETICI_SIFRE='...' npm run admin:create -- cenk@ginahotel.com "Cenk"
 *
 * İlk girişte 2FA kurulumu istenir.
 */
import { createDb, migrate } from '../src/db.js';
import { kullaniciOlustur } from '../src/moduller/kimlik/depo.js';

const [ePosta, ad] = process.argv.slice(2);
const sifre = process.env.YONETICI_SIFRE;
if (!ePosta || !ad || !sifre) {
  console.error('Kullanım: YONETICI_SIFRE=... npm run admin:create -- <e-posta> "<ad>"');
  process.exit(1);
}
const db = createDb();
await migrate(db);
const id = await kullaniciOlustur(db, { ePosta, ad, sifre, yonetici: true });
console.log(`Yönetici oluşturuldu: ${ePosta} (${id}). İlk girişte 2FA kurulumu istenecek.`);
await db.end();
