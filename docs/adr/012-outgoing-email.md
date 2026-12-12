# ADR-012 · Giden e-posta

*Durum: Kabul. Sağlayıcı: Resend (K-05, 12 Aralık 2026). Tarih: 11 Aralık 2026.*

## Bağlam

Davet bağlantısı bugün davet edene gösteriliyor, o da kişiye kendisi iletiyor. Sağlayıcı (Postmark ya da Resend) henüz seçilmedi (K-05). Sağlayıcıdan bağımsız kısım şimdi yazılabilir; seçim yapılınca yalnızca adaptör eklenir.

## Karar

- Sözleşme: `src/integration/contracts/email.ts` (`EmailProvider.send`). Sahte adaptör: `src/integration/adapters/fake-email.ts`.
- Modül: `src/modules/notify/email.ts`. E-posta iş kuyruğundan gider (ADR-003): değişiklikle aynı anda kuyruğa girer, worker gönderir, geçici hatada yeniden dener, kalıcı hatada otel için yüksek öncelikli uyarı (`INT-JOB-FAILED`) açılır.
- Sağlayıcı platform düzeyindedir (GinaHotel tek gönderici), otel başına değil. Ayarlar ortam değişkeninden: `EMAIL_PROVIDER`, `EMAIL_FROM`, `APP_URL`; sağlayıcı anahtarı platform panelinde girilir.
- İlk şablon: davet (TR/EN). Ekip ekranı e-postayla gönderildiğini bildirir.

## Kurallar

- **E-01** `EMAIL_PROVIDER` yoksa e-posta kapalıdır; davet bağlantısı eskisi gibi davet edene bir kez gösterilir. Varsa `EMAIL_FROM` ve `APP_URL` zorunludur; canlıda `APP_URL` https olmalıdır, sahte sağlayıcı reddedilir. Eksik ayarla uygulama başlamaz.
- **E-02** Mesajdaki gizli bilgi (davet bağlantısı) işte şifreli (`ENCRYPTION_KEY`) saklanır, düz metin olarak hiçbir tabloda durmaz. API cevabında da yer almaz.
- **E-03** Her şablon Türkçe ve İngilizce vardır; dil alıcınınki, bilinmiyorsa gönderenin. HTML'e giren her değer kaçışlanır.
- **E-04** Aynı mesaj iki kez gönderilmez (iş tekillik anahtarı, sağlayıcıya da iletilir).
- **E-05** Sağlayıcıya en az veri: adres, ad, konu, metin. Sağlayıcı yurt dışındaysa KVKK yurt dışı aktarım envanterine girer.

## Sağlayıcı: Resend (K-05)

Adaptör: `src/integration/adapters/resend-email.ts`. `POST https://api.resend.com/emails`, `Idempotency-Key` başlığıyla.

| Resend cevabı | Hata sınıfı |
|---|---|
| 429 (hız ya da kota), 403 `email_above_quota` | `rate_limited` (Retry-After varsa o kadar; kota için 1 saat) |
| 409 `concurrent_idempotent_requests`, 5xx, ağ hatası | `transient` |
| 401, diğer 403 (anahtar yanlış, kısıtlı, askıda; alan adı doğrulanmamış) | `auth` |
| 400, 404, 405, diğer 409, 422 | `permanent` |

Canlıya almak için (barındırma kararından sonra):
1. Resend hesabı şirket adına açılır (Seda ya da Cenk).
2. Gönderen alan adı eklenir: Resend'in verdiği SPF/DKIM (ve isteğe bağlı DMARC) kayıtları GoDaddy'ye girilir. `@`, `www`, MX ve mevcut Google SPF/DKIM/DMARC kayıtlarına dokunulmaz; Resend kayıtları kendi alt adlarına (ör. `send.ginahotel.com`, `resend._domainkey`) eklenir.
3. Panelde gönderme yetkili bir API anahtarı üretilir, barındırma panelinde `RESEND_API_KEY` olarak girilir (sohbete ya da koda yazılmaz).
4. `EMAIL_PROVIDER=resend`, `EMAIL_FROM=GinaHotel <no-reply@ginahotel.com>`, `APP_URL=https://app.ginahotel.com`.
5. KVKK: Resend hesap verisi ve kayıtları ABD'de tutuyor → yurt dışı aktarım envanterine eklenir; aktarılan veri yalnızca alıcı adresi, adı ve mesaj.

Testler: `tests/email.test.ts` istek biçimini ve hata eşlemesini sahte `fetch` ile doğrular. Gerçek hesapla bir deneme gönderimi canlıya almadan önce yapılır.

## Added 12 Dec 2026
- E-05: guest and team messages are queued only when email is on.
- E-06: a guest's language is Turkish for a +90 phone or a .tr address, else English.
- Templates: `booking_confirmation` (booking engine, pay at hotel or after payment), `checkin_link` (the self check-in
  link also by email; the link is stored encrypted), `consulting_request` (to `TEAM_EMAIL`).
