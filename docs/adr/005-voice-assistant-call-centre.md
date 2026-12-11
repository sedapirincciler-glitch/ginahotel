# ADR-005 · Sesli asistan ve çağrı merkezi entegrasyonu

| | |
|---|---|
| Durum | Taslak, 11 Aralık 2026 |
| Faz | 2 (Nisan 2027 sonrası). Self rezervasyon, tutma ve ödeme (Faz 1) hazır olmadan başlamaz |
| İlgili | ADR-002 (tutma, fazla satış), ADR-003 (entegrasyon katmanı; envanter #18), `src/integration/contracts/voice.ts`, `odeme.ts` |

İşaretler: *Kaynak* · **Öneri** · **[YER TUTUCU]** · *teyit edilecek*.

## 1. Bağlam

Kullanıcı isteği (11 Aralık): otelin telefonunu yapay zekâ mümkün olduğunca kendisi cevaplasın; cevaplayamadığı çağrıyı gerçek bir kişiye bağlasın. Görüşme sırasında misafire WhatsApp'tan ödeme linki gönderilebilsin, ya da görüşmeden sonra link gönderilsin.

## 2. Karar

**Öneri.** Telefonu biz kurmayız; üç hazır parçayı birleştiririz:

```
Misafir arar
  → otelin mevcut numarası (yönlendirme; numara taşıma gerekmez)
  → Türkiye'de BTK lisanslı operatör, SIP hattı (aday: Verimor, Netgsm)        [yapılandırma, kod yok]
  → sesli AI platformu: konuşmayı anlama, dil modeli, Türkçe ses, aktarma         [adaptör: VoiceAgentProvider]
  → araç çağrıları → bizim API'miz (/v1/voice/tools/…) → PMS, self rezervasyon, ödeme, mesaj
  → çözemezse: SIP aktarma → otelin resepsiyonu / nöbetçisi / (ileride) GinaHotel merkezi
```

- Dış dünyaya tek bağlantımız sesli AI platformudur; ADR-003 kurallarıyla (şifreli bağlantı, gelen kutusu, imza doğrulama, çağrı kaydı, sağlık) yönetilir. Yeni alan: `voice`.
- Asistanın beyni bizim modüllerimizdir: müsaitlik, fiyat, tutma, ödeme hep aynı kod yolundan geçer; telefon ayrı bir rezervasyon kanalı değil, self rezervasyonun sesli kapısıdır.
- Dil modeli olarak platform izin veriyorsa Claude API kullanılır (*teyit edilecek*: platformun kendi modeli dışında model bağlanabilmesi).

### Platform adayları (karar PoC'den sonra)

| Aday | Fiyat (kaynak) | Not |
|---|---|---|
| ElevenLabs Agents | *teyit edilecek* | SIP hattı bağlanabiliyor; insana aktarma `transfer_to_number` aracıyla |
| Retell AI | dakikada $0,07'den başlar | Ses altyapısı fiyata dahil; sıcak aktarma, SIP |
| Vapi | dakikada $0,05 barındırma + bileşenler | Geliştirici odaklı; toplam fiyat seçilen bileşenlere bağlı |
| Telnyx | dakikada ~$0,05–0,06 (paket) | Telefon ve ses AI aynı yerde |

Seçim ölçütleri, sırayla: (1) **Türkçe anlama ve ses kalitesi** gerçek otel çağrılarıyla test (en kritik), (2) Türk operatörün SIP hattını bağlayabilme, (3) sıcak aktarma, (4) bizim araç uç noktalarımızı çağırabilme, (5) Claude bağlanabilmesi, (6) veri bölgesi ve kayıt kapatma, (7) fiyat. **Öneri:** iki adayla (ElevenLabs, Retell) 1 haftalık Türkçe PoC.

## 3. Ödeme linki akışı

**Görüşme sırasında**
1. `check_availability` → `quote_price` → misafir kabul eder.
2. `hold_booking`: rezervasyon `hold` durumunda açılır; müsaitlik düşer ve kanallara gider (S-05, ADR-002 fazla satış kuralları aynen).
3. `send_payment_link`: ödeme sözleşmesinin `createCheckout` çağrısı → **kendi alan adımızda kısa link** (misafir web ödeme sayfası → iyzico 3D Secure). iyzico'nun "Hızlı Link" ürünü kullanılmaz: tek kullanımlık ve 750 TL üst sınırlı.
4. Mesaj: WhatsApp şablon mesajı (görüşme sırasında açık WhatsApp oturumu olmadığından şablon gerekir ve ücretlidir); başarısızsa SMS; e-posta isteğe bağlı.
5. Misafir hattayken asistan `get_payment_status` ile bekleyebilir; imzalı ödeme bildirimi gelince rezervasyon `confirmed`, onay mesajı gider.
6. Süre dolarsa tutma `expired`, müsaitlik geri açılır, misafire "linkin süresi doldu" mesajı.

**Görüşmeden sonra**: Aynı akış; asistan çağrıyı "linki gönderdim" diyerek kapatır. Tutma süresi daha uzun olabilir. Resepsiyon görevlisi de aynı işlemi panelden yapabilir ("ödeme linki gönder").

Kural S-02: kart bilgisi telefonda hiçbir koşulda alınmaz; misafir okumaya başlarsa asistan durdurur, dökümde maskelenir.

## 4. İnsana aktarma kuralları

| No | Koşul | Davranış |
|---|---|---|
| K-1 | Misafir insan ister | Hemen aktar |
| K-2 | Asistan iki kez üst üste anlamadı ya da bilgi bankasında cevap yok | Aktar; "bilmiyorum" yerine uydurma yasak |
| K-3 | Şikâyet, acil durum, sağlık, güvenlik, kayıp eşya | Hemen aktar |
| K-4 | İptal ve iade, politika dışı indirim talebi | Aktar (asistan para iadesi sözü veremez) |
| K-5 | Grup / çok odalı talep (> **[YER TUTUCU]** oda) | Aktar |
| K-6 | Kimlik doğrulanamadı (S-03) | Rezervasyon bilgisi verilmez; aktar ya da mesaj al |
| K-7 | Araç hata verdi | Aktar |

**Sıcak aktarma:** görevliye önce kısa özet (misafir adı, istek, yapılanlar) söylenir ya da panelde çağrı kartı açılır; sonra bağlanır.
**Aktarma başarısız** (çalmadı, mesai dışı): asistan mesaj alır (`take_message`), panelde geri arama görevi açılır, otelciye WhatsApp/e-posta uyarısı gider. Misafir "en geç X içinde aranacaksınız" bilgisini alır.

Aktarma hedefleri otel bazında ve saat aralıklı: resepsiyon → nöbetçi cep → (ileride) GinaHotel merkez çağrı ekibi.

## 5. Veri ve KVKK

| Veri | Nerede | Kural |
|---|---|---|
| Ses | Platform (yurt dışı olabilir) | Kayıt varsayılan **kapalı** (S-10); açılırsa çağrı başında duyuru ve aydınlatma (S-01) |
| Döküm | Platform + bizde özet | Saklama süresi hukukçu ile **[YER TUTUCU]**; kart bilgisi maskeli |
| Çağrı özeti, sonuç, süre | Bizde (`voice_call` tablosu, hotel_id + RLS) | Rapor ve kalite için |
| Arayan numara | Bizde | Yalnızca doğrulama, mesaj ve geri arama için |

Platform yurt dışındaysa KVKK yurt dışı aktarım envanterine girer; standart sözleşme gerekir (*hukukçu*). Platforma en az veri: misafir geçmişi gönderilmez, araçlar yalnızca o çağrı için gerekeni döner.

## 6. Alternatifler

| Alternatif | Neden seçilmedi |
|---|---|
| Telefon altyapısını kendimiz kurmak (Asterisk vb.) + ses modelleri | Tek yazılımcı işletemez; gecikme ve ses kalitesi uzmanlık ister |
| Klasik IVR (tuşlama menüsü) | İstenen şey doğal konuşma ve rezervasyon; IVR bunu yapamaz |
| Hazır otel çağrı merkezi firmasına dış kaynak | Bizim verimize ve ödeme akışımıza bağlanamaz; sonra insan ekip katmanı olarak eklenebilir |

## 7. Kapsam dışı (ilk sürüm)

Giden arama kampanyaları, otomatik tahsilat aramaları, telefonda kart alma, sesle kimlik doğrulama.

## 8. Uygulama (→ Developer)

1. ✅ Sözleşme: `src/integration/contracts/voice.ts`; kayıt defterine `voice` alanı.
2. Migration: `voice_call` tablosu (hotel_id, platform çağrı no, başlangıç/bitiş, arayan no şifreli, sonuç, özet, aktarılan kişi, ilişkili rezervasyon), `voice_assistant_settings` (otel bazında ayar, aktarma listesi, bilgi bankası). RLS.
3. Uç noktalar: `POST /v1/voice/tools/:connectionId` (imzalı; araç çağrıları), `POST /v1/voice/events/:connectionId` (gelen kutusu).
4. Araçlar mevcut modül fonksiyonlarını çağırır; yeni iş mantığı yok. Tekil anahtar `ses:<callId>:<toolCallId>` (S-04).
5. Sahte sesli platform adaptörüyle testler: aynı araç çağrısı iki kez → tek tutma; tutma süresi dolar → müsaitlik geri; ödeme bildirimi → onay; başka otelin rezervasyonu `find_booking` ile görülemez (RLS); kart numarası içeren döküm maskelenir.
6. Panel: çağrı listesi, geri arama görevleri, "ödeme linki gönder" düğmesi, otel asistan ayarları (bilgi bankası, aktarma saatleri).
7. Bağımlılık: Faz 1'deki tutma, ödeme ve mesajlaşma (WhatsApp/SMS adaptörü) önce bitmeli.

## 9. Açık sorular

**→ Analist / Cenk**
- A1. Telefonu kim karşılar: yalnızca otel personeli mi, yoksa GinaHotel merkez çağrı ekibi de olacak mı? (Merkez ekip varsa maliyet ve vardiya planı)
- A2. Asistanın cevaplayacağı konular listesi ve her otel için bilgi bankası şablonu.
- A3. Telefonla tutma süresi (görüşme içi ödeme / görüşme sonrası link) ve ön ödeme oranı (tam / depozito).
- A4. Diller: Türkçe ve İngilizce zorunlu mu; Almanca, Rusça?
- A5. Grup eşiği (K-5), mesai saatleri ve geri arama süresi sözü.
- A6. Ses kaydı açılsın mı (kalite için) yoksa yalnızca özet mi?

**→ Hukukçu**
- H7. Sesli asistan duyurusu ve aydınlatma metni; döküm ve kayıt saklama süresi; yurt dışı platform için standart sözleşme.

**→ Tedarikçi**
- T7. Verimor / Netgsm: SIP hattını yurt dışındaki ses platformuna bağlama, aktarma (SIP REFER) desteği, dakika ücretleri.
- T8. ElevenLabs / Retell: Türkçe kalite, Claude bağlama, AB veri bölgesi, kayıt kapatma, fiyat.
- T9. Meta: Türkiye için WhatsApp şablon mesaj ücreti (ödeme linki mesajı "utility" kategorisinde).

## 10. Maliyet (tahmin, Faz 2)

Dakika başı: ses platformu ~$0,07–0,15 + Türk operatör dakikası + dil modeli. Örnek: 10 otel × ayda 300 dakika = 3.000 dk × ~$0,12 ≈ **$360/ay** (*varsayım*). Otel başına değişken maliyettir; paket fiyatına "dakika dahil / aşım" olarak yansıtılması **Öneri**.
