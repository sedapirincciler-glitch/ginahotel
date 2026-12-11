# ADR-006 · Giriş, 2FA ve roller

| | |
|---|---|
| Durum | Kabul edildi, 11 Aralık 2026 |
| Karar veren | Ürün yöneticisi: 2FA doğrulama uygulamasıyla (SMS sonra, yedek olarak) |
| İlgili | Sistem_Mimarisi.md §4.1 (çok kiracılık), spec VER-02 (bütçeyi yalnızca sahip onaylar), `db/migrations/001_foundation.sql` |

## Karar

1. **Giriş iki adımlı ve 2FA herkese zorunlu.** E-posta + şifre, ardından doğrulama uygulamasındaki (Google Authenticator, Microsoft Authenticator vb.) 6 haneli kod. İlk girişte 2FA kurulmadan tam oturum açılmaz. SMS kullanılmaz: ücretli ve daha zayıf; ileride yedek olarak eklenebilir.
2. **Kurtarma kodları:** 2FA kurulunca 10 tek kullanımlık kod bir kez gösterilir. Telefon ve kodlar kaybolursa GinaHotel yöneticisi 2FA'yı sıfırlar.
3. **Roller otel bazında:** aynı kişi bir otelde sahip, başka otelde danışman olabilir.

| Yetki | Sahip (`owner`) | Danışman (`consultant`) | Personel (`staff`) |
|---|---|---|---|
| Bütçe görme / hazırlama | ✓ | ✓ | — |
| **Bütçe onayı** | ✓ | — | — |
| Finansal raporlar | ✓ | ✓ | — |
| Rezervasyon, folyo | ✓ | ✓ | ✓ |
| Üyeleri görme / ekleme | ✓ | ✓ (yalnızca personel ekler) | — |

GinaHotel yöneticisi (Cenk) otel açar (açtığı otele danışman olarak eklenir), her rolü atar, 2FA sıfırlar.

4. **Davet:** yeni üyeye 72 saat geçerli davet belirteci üretilir; kişi şifresini belirler ve 2FA'yı kurar. E-posta gönderimi gelene kadar belirteç API cevabında döner; e-posta gelince cevaptan kalkar.
5. **Oturum:** rastgele belirteç, veritabanında yalnızca SHA-256 özeti. Tam oturum 12 saat; 2FA ara adımı 10 dakika. Çıkış, şifre değişimi ve 2FA sıfırlama oturumları kapatır.
6. **Saldırılara karşı:** şifreler scrypt ile; 5 hatalı deneme (şifre ya da kod) → 15 dk kilit; giriş uçlarında IP başına dakikada 10, genel olarak dakikada 300 istek; aynı 2FA kodu ikinci kez kullanılamaz; hata mesajı e-postanın kayıtlı olup olmadığını belli etmez.
7. **Otel ayrımı iki katmanda:** (a) API her istekte üyeliği kontrol eder; üye olmadığın otelin kaydı 404 döner (varlığı sızmaz), rol yetmiyorsa 403. (b) Veritabanı: her işlem `gina_app` rolüne geçer, RLS çalışma anında uygulanır. *(Önceden bağlantı süper kullanıcıyla yapıldığı için RLS yalnızca testte doğrulanıyordu; 11 Aralık'ta düzeltildi.)* (c) Alt tablolar üst kayda `(id, hotel_id)` ile bağlanır: bir kayıt başka otelin kaydına veritabanı düzeyinde de bağlanamaz. `tests/tenancy.test.ts` bütün tabloları her çalıştırmada denetler.

## Alternatifler

| Alternatif | Neden seçilmedi |
|---|---|
| Hazır kimlik servisi (Auth0, Clerk vb.) | Yurt dışı veri aktarımı ve aylık ücret; ihtiyacımız küçük ve standart |
| JWT | İptal edilemez (çıkış, şifre değişimi); veritabanı oturumu daha basit ve güvenli |
| SMS ile 2FA | Ücretli, SIM değiştirme saldırısına açık |

## Açık

- Davet ve "şifremi unuttum" e-postaları (e-posta adaptörü gelince).
- Oturum listesi ve "diğer cihazlardan çık" ekranı.
- Denetim kaydı (kim, ne zaman, ne yaptı) — bütçe onayında kullanıcı kimliği şimdiden saklanıyor.
