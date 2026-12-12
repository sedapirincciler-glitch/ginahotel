# ADR-026 · Kendi kendine kayıt (self sign-up)

*Durum: Uygulandı (12 Aralık 2026) · İlgili: ADR-006 (giriş ve 2FA), ADR-012 (e-posta), ADR-017 (kurulum sihirbazı), K-20 (değişti), K-51 (açık)*

## Bağlam

K-20'de pilot otellerin hesabını GinaHotel ekibinin açması kararlaştırılmıştı. Ekip küçük; kurulum için ayrı bir kişi ayrılamaz. Rakiplerin çoğu ya kendi kendine kaydı (Beds24, Little Hotelier'in çevrim içi yolu, Lodgify) ya da satış görüşmesinden sonra gönderilen kayıt bağlantısını (Amenitiz) kullanıyor. Koçluk ağırlıklı yol (Cloudbeds, RoomRaccoon, Mews) personel gerektiriyor.

## Karar

1. **Giriş: `app.ginahotel.com`.** Giriş ekranında "Hesabınız yok mu? Yeni hesap oluşturun". Tanıtım sitesindeki "Ücretsiz deneyin" düğmesi doğrudan `app.ginahotel.com/#signup` adresine gider.
2. **Kısa form:** ad soyad, e-posta, şifre, otel adı, oda sayısı, raporlama para birimi, koşulları kabul. Gerisini kurulum sihirbazı sorar.
3. **E-posta kodu (6 hane):** Kod girilmeden kullanıcı da otel de oluşmaz. Bu sahte kayıtları ve başkasının adresiyle açılan hesapları önler.
4. **2FA hemen:** Herkeste olduğu gibi (ADR-006, A-01) iki adımlı doğrulama kurulmadan tam oturum açılmaz.
5. **Sonra sihirbaz:** Yeni otelin sahibi ilk girişte kurulum sihirbazına düşer (ADR-017, O-01). Yardım isteyen "sizi arayalım" formunu kullanır (K-21); ekip yalnızca isteyene döner.
6. **Deneme süresi:** Kendi kaydolan otelin `hotel.trial_ends_at` alanı dolar (şimdilik 30 gün, kart istenmez). Süre ve sonrası (ödeme, kısıtlama) K-51 kararıdır; ödeme altyapısı henüz yok.

## Kurallar

| Kod | Kural |
|---|---|
| S-01 | Kayıt formu hiçbir kalıcı hesap ya da otel oluşturmaz; yalnızca `signup_request` satırı ve e-postaya giden kod. |
| S-02 | Aynı adrese saatte en fazla 5 kayıt; uç IP başına da sınırlı (giriş ile aynı sınır). |
| S-03 | Kod 30 dakika geçerli, tek kullanımlık; yalnızca özeti saklanır (kod + belirteç birlikte). Şifre scrypt ile saklanır. |
| S-04 | 5 yanlış kod → kayıt kapanır, baştan başlanır. |
| S-05 | Form, adresin kayıtlı olup olmadığını söylemez (A-03). "Bu e-postayla hesap var" bilgisi ancak kod doğru girildikten sonra, yani adres sahibine verilir. |
| S-06 | Doğru kod kullanıcıyı, oteli (veri bölgesi: kurulumun bölgesi, ADR-010 R-02) ve sahiplik kaydını tek SQL ifadesiyle birlikte oluşturur; yarım hesap kalmaz. |
| S-07 | E-posta sağlayıcısı yoksa kod cevapta döner (yalnızca geliştirme ve demo). Canlıda (`NODE_ENV=production`) e-posta yoksa kayıt kapalıdır (`signup_unavailable`). |

## API

- `POST /v1/auth/signup` → `{status: 'code_sent', signup_token, email}`
- `POST /v1/auth/signup/verify` `{signup_token, code}` → `{status: 'mfa_setup_required', setup_token}`; sonrası mevcut 2FA adımları.

## Açık konular

- **K-51:** Deneme süresi ve bitince ne olacağı; ödeme sağlayıcısı (iyzico, ADR-008).
- **W-03:** Kullanım koşulları ve KVKK aydınlatma metni yazılınca kayıt formuna bağlantıları eklenecek.
- Rakiplerden alınabilecekler (sonraki adım): Booking.com'dan oda tiplerini içe aktarma (Amenitiz), kurulum kontrol listesi ve "canlıya hazır" denetimi (Cloudbeds), ilk girişte kısa tanıtım.
- Kod gelmezse "yeniden gönder" düğmesi şimdilik yok: kişi bilgilerini düzeltip yeniden gönderiyor.
