# ADR-012 · Giden e-posta

*Durum: Kabul (katman hazır; sağlayıcı K-05 ile seçilecek). Tarih: 11 Aralık 2026.*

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

## Sağlayıcı seçilince (K-05)

1. `src/integration/adapters/<sağlayıcı>-email.ts`: `EmailProvider`'ı uygular, hataları `IntegrationError` sınıflarına çevirir (429 → `rate_limited`, 5xx → `transient`, 401 → `auth`, geçersiz adres → `permanent`).
2. `emailProvider()` içine kaydı eklenir.
3. `tests/email.test.ts` sahte adaptörün geçtiği testlerin aynısını sağlayıcının test moduna karşı çalıştırır.
4. Gönderen alan adı için SPF/DKIM kayıtları GoDaddy'ye eklenir (mevcut Google e-posta kayıtlarına dokunmadan).
