# Entegrasyon · açık sorular (en sonda topluca sorulacak)

Kaynak: ADR-002, ADR-003, mimari sayfası. Son güncelleme: 11 Aralık 2026.
Cevap gelince ilgili ADR ve sözleşme dosyası güncellenir, satır "Cevaplandı" olur.

## Pilot otellere (Cenk üzerinden)

| # | Soru | Neyi bloke ediyor | Durum |
|---|---|---|---|
| P1 | Hangi kanal yöneticisini kullanıyorsunuz? | İlk gerçek kanal adaptörü (Channex mi, başkası mı) | Açık |
| P2 | Hangi PMS'i kullanıyorsunuz, GinaHotel PMS'e geçer misiniz? | Dış PMS adaptör sırası | Açık |
| P3 | Kapıda hangi kilit sistemi var ya da düşünülüyor (akıllı kilit, anahtar kutusu, kartlı sistem: Vingcard, Salto, dormakaba)? | Kilit adaptörü (`sozlesmeler/erisim.ts`) | Açık |
| P4 | Resepsiyonda kimlik/pasaport tarayıcısı var mı, hangi model? Yoksa tablet kamerası yeterli mi? | Tarayıcı bağlantı yolu (`sozlesmeler/kimlik.ts`) | Açık |
| P5 | KBS bildirimini bugün nasıl yapıyorsunuz (hangi entegratör, PMS mi yapıyor)? | KBS adaptörü, dış PMS'te çift bildirim ayarı | Açık |
| P6 | TGA bildirimini bugün kim, nasıl gönderiyor? | TGA adaptörü | Açık |
| P7 | Muhasebe programınız ve e-Fatura entegratörünüz hangisi? | e-Fatura ve gider içe aktarma | Açık |
| P8 | Kanal bazında komisyon oranları | Net oda geliri, bütçe | Açık (S-24) |
| P10 | Rakip fiyatları MVP'de nasıl gelsin: Cenk/otelci haftalık tabloya girer (öneri) mi, veri sağlayıcısı mı? Hangi rakip oteller? | Gelir yönetimi (MVP) | Açık |
| P11 | Pilot otelin geçen yılki rezervasyon verisi (rezervasyon ve iptal tarihiyle) alınabilir mi, hangi formatta? | Gelir yönetimi önerileri, geçen yıl kıyası | Açık |
| P12 | Fiyat tabanı ve tavanı, otopilot eşiği (ör. ±%5 onaysız) | Gelir yönetimi kuralları | Açık |
| P9 | Restoran, bar, spa gibi satış noktası var mı? Hangi POS / yazar kasa kullanılıyor, odaya yazma yapılıyor mu? Resepsiyonda hangi kart POS'u ya da yeni nesil yazar kasa POS'u var (marka, banka)? | "Odaya yolla" (Faz 2), kart POS entegrasyonu ya da SoftPOS | Açık |

## Tedarikçilere

| # | Kime | Soru | Durum |
|---|---|---|---|
| T1 | iyzico | EUR tahsilat mümkün mü, hangi ürünle ve hangi kurla? Provizyon en fazla kaç gün açık kalır? Sandbox hesabı | Açık |
| T2 | Channex | Gece bazlı tutar, vergi bilgisi, rezervasyon/iptal tarihi, geçmiş veri, webhook imzası (mimari §11 K1–K8) | Açık |
| T3 | Seam | Kartlı otel sistemleri desteği, açılış olayında kod bilgisi, çevrimdışı kod, veri konumu | Açık |
| T4 | KBS entegratörü (Bulut KBS vb.) | API veriyor mu, emniyet bölgesi, zorunlu alanlar, test ortamı (K-KBS1–8) | Açık |
| T5 | TGA | Yazılım platformu üzerinden gönderim yolu ve alan listesi | Açık |
| T6 | Sumsub / Regula | Webhook imzası, görüntü silme, veri konumu, sandbox (S1–S9) | Açık |

## Hukuk ve mali müşavir

| # | Soru | Durum |
|---|---|---|
| H1 | Ödemede para otelin hesabına gidiyor, GinaHotel tutmuyor: 6493 sayılı Kanun açısından yeterli mi? | Açık |
| H2 | KBS bildirim süresi ve sorumlu taraf (C2) | Açık |
| H3 | Misafir verisi saklama süreleri (KBS kaydı, kapı açılış kayıtları) | Açık |
| H4 | KDV ve konaklama vergisi ayrıştırma formülü (kanallara vergi dahil fiyat için de gerekli) | Açık |
| H5 | Restoran/bar harcaması odaya yazılınca yazar kasadan bilgi fişi mi çıkar, harcama otel faturasına nasıl girer? | Açık |
| H6 | Yabancı misafire e-Arşiv: zorunlu alanlar (pasaport, uyruk), döviz faturada kur; fatura iptal ve iade süreleri | Açık |

## Bizim kararımız

| # | Soru | Durum |
|---|---|---|
| K1 | Dış PMS'te misafir kişisel verisi saklanmaz, yalnızca anonim özet (gece geliri, oda gecesi) tutulur: onaylıyor muyuz? | Öneri, onay bekliyor |

## Sesli asistan / çağrı merkezi (ADR-005, 11 Aralık)

- **A1** (Cenk) Telefonu kim karşılar: yalnızca otel personeli mi, GinaHotel merkez çağrı ekibi de olacak mı?
- **A2** (Cenk) Asistanın cevaplayacağı konular ve otel bilgi bankası şablonu.
- **A3** (Cenk) Telefonla tutma süresi (görüşme içi / sonrası) ve ön ödeme oranı.
- **A4** (Cenk) Diller: TR + EN zorunlu mu; DE, RU?
- **A5** (Cenk) Grup eşiği, mesai saatleri, geri arama süresi sözü.
- **A6** (Sen + Cenk) Ses kaydı açık mı, yalnızca özet mi?
- **H7** (Hukukçu) Sesli asistan duyurusu, aydınlatma, kayıt/döküm saklama süresi, yurt dışı platform için standart sözleşme.
- **T7** (Verimor / Netgsm) SIP hattını yurt dışı ses platformuna bağlama, aktarma (SIP REFER), dakika ücreti.
- **T8** (ElevenLabs / Retell) Türkçe kalite, Claude bağlama, AB veri bölgesi, kayıt kapatma, fiyat.
- **T9** (Meta) Türkiye WhatsApp şablon (utility) mesaj ücreti.
