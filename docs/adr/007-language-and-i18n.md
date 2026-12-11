# ADR-007 · Yazılım dili ve çok dilli arayüz

| | |
|---|---|
| Durum | Kabul edildi, 11 Aralık 2026 |
| Karar veren | Ürün yöneticisi |
| İlgili | ADR-006, README "Dil kuralları" |

## Bağlam

İlk sürümde API İngilizce, ama veritabanı tabloları ve kod içi adlar Türkçeydi. Ürün yöneticisi bunu kabul etmedi: yazılımın dili İngilizce olmalı. Ayrıca bütün ekranlar en az Türkçe ve İngilizce olmalı; diğer diller pilot otellere göre paket olarak eklenecek.

## Karar

1. **Yazılımın dili İngilizce.** Kod, dosya ve klasör adları, tablo ve sütun adları, durum değerleri (`draft`, `confirmed`, `owner`…), API, hata kodları, kural kodları (`CHN-OVERBOOKING`), yorumlar, test adları, ortam değişkenleri. 11 Aralık'ta bütün kod ve şema buna göre yeniden yazıldı (canlıda veri olmadığı için migration'lar baştan yazıldı).
2. **Türkçe kalanlar:** özel adlar ve iş verisi (Excel'deki "Aktarım" sayfası, e-Fatura, e-Arşiv, GİB, KBS, gider kategori etiketleri `nameTr`), proje dokümanları (ADR'ler, mimari sayfa, README).
3. **Arayüz iki dilli (tr, en), diller paketle genişler.**
   - Kullanıcının gördüğü hiçbir metin koda gömülmez; `locales/tr.json`, `locales/en.json` gibi dil dosyalarından gelir. Yeni dil = yeni dosya, kod değişmez.
   - API metin değil **kod** döner (`error: "budget_locked"`, uyarıda `rule_code`). `message` alanı geliştirici için İngilizce açıklamadır; ekran kodu kullanıcının dilinde gösterir.
   - Değişken içeren mesajlar parametreyle çevrilir (ör. `CHN-OVERBOOKING` + `{channel, bookingId, days}`); uyarılara ve bütçe uyarılarına bunun için yapılandırılmış alan eklenecek (Faz 1 ekranlarıyla birlikte).
   - Dil seçimi: personel ve sahip için kullanıcı ayarı (`app_user.locale`, varsayılan `tr`); misafir ekranları tarayıcı dilinden başlar, seçilebilir; desteklenmeyen dilde İngilizceye düşer.
   - Tarih, sayı ve para biçimi seçilen dile göre (`Intl`): `tr` 1.250,00 €; `en` €1,250.00. Saat dilimi otelin ayarından.
   - Misafire giden e-posta, WhatsApp ve SMS şablonları da dil dosyalarında; misafirin diliyle gönderilir.
4. **Kalite:** her yeni metin anahtarı iki dilde birden eklenmeden derleme geçmez (eksik çeviri testi).

## Uygulama (→ Developer)

- Arayüz (21 Aralık'tan itibaren): React + i18n kütüphanesi, `locales/tr.json` ve `locales/en.json`, dil seçici, eksik anahtar testi.
- API: `app_user.locale` sütunu; `GET /v1/me` dili döner; uyarı ve bütçe uyarılarına `code` + `params`.
