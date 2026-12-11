# ADR-009 · PMS kurulumu ve resepsiyon işlemleri

*Durum: Kabul edildi (11 Aralık 2026) · İlgili: ADR-002 (kanal yöneticisi), ADR-006 (roller), ADR-007 (dil), ADR-008 (rezervasyon motoru, folyo)*

## Bağlam

Ekranlar (21 Aralık'tan itibaren) bir API üzerine kurulacak. Light PMS'in iki yüzü var:
- **Kurulum:** oda tipi, oda, fiyat planı, fiyat ve kısıtlar. Sahibin ya da Cenk'in işi.
- **Günlük resepsiyon işleri:** takvim, rezervasyon listesi, telefonla ya da kapıdan gelen rezervasyon, oda atama, check-in/out, iptal, arızalı oda.

## Karar

- **Tek giriş noktası:** Kurulum ve resepsiyon işlemleri aynı rezervasyon defterine `writeReservation` üzerinden yazar.
- **Kanallara bildirim:** Satılabilirliği etkileyen her değişiklik tüm kanal bağlantılarına gönderilmek üzere işaretlenir.
- **Yetkiler:**
  - `pms.setup` (oda, fiyat ve kısıt): sahip ve danışman
  - `rooms.close` (arıza ve bakım): personel dahil herkes
  - `reservations.write`: personel dahil herkes
- **Hatalar:** Kod ve parametre olarak döner, ekran çevirir (ADR-007).

## Kurallar

Kurulum (`src/modules/pms/setup.ts`):

| Kod | Kural |
|---|---|
| S-01 | Rezervasyonun bağlı olabileceği kayıt (oda tipi, oda, fiyat planı) silinmez, pasif yapılır |
| S-02 | Satılabilirliği etkileyen her değişiklik (oda, kapatma, fiyat, kısıt) tüm kanal bağlantılarına gönderilmek üzere işaretlenir |
| S-03 | Fiyatlar vergi hariç ve fiyat planının para biriminde. Bir güncelleme en fazla 400 gün kapsar ve yalnızca verilen alanları değiştirir. Haftanın belirli günleri seçilebilir |
| S-04 | Misafir atanmış bir oda o gecelerde kapatılamaz. Pasif yapılamaz, tipi de değiştirilemez |

Fiyat planının para birimi ve oda tipi sonradan değişmez; gerekiyorsa yeni plan açılır.

Resepsiyon (`src/modules/pms/operations.ts`):

| Kod | Kural |
|---|---|
| O-01 | Elle girilen rezervasyon, rezervasyon motoruyla aynı fiyat kuralını kullanır. Resepsiyon gecelik fiyat verebilir (indirim, anlaşmalı fiyat). Fazla satış asla yapılmaz |
| O-02 | Kanal yöneticisinden gelen rezervasyon kanalında iptal edilir ya da değiştirilir, burada değil |
| O-03 | İptal odayı boşaltır, geceleri gelirden çıkarır (`counts = false`) ve folyodaki konaklama borçlarını ters kayıtla kapatır. İptal ücreti ve iade, politika belirlenene kadar resepsiyon tarafından folyoya elle girilir **[teyit edilecek]** |
| O-04 | Oda yalnızca rezervasyonun oda tipinden atanabilir. Oda aktif olmalı, kapalı olmamalı ve o gecelerin hiçbirinde başka bir canlı rezervasyona atanmış olmamalı |
| O-05 | Check-in giriş gününden (otelin saat dilimine göre) çıkış gününe kadar yapılabilir. Oda atanmamışsa boş oda otomatik atanır; boş oda yoksa check-in yapılamaz |
| O-06 | Check-out yalnızca check-in yapılmışsa ve folyo bakiyesi 0 ise yapılır. Resepsiyon zorlarsa bakiye kapanana kadar açık bir uyarı kalır (`FOL-CHECKOUT-BALANCE`). Bakiyesi 0 olan folyo kapanır |

Folyo eki (ADR-008'e):

| Kod | Kural |
|---|---|
| F-06 | Yeni folyo, rezervasyonun konaklama borçlarıyla açılır: oda ve gece başına bir satır, gece gelirinden (raporlarla aynı rakam). Kaynak fark etmez: motor, kanal yöneticisi ya da elle giriş |
| F-07 | Rezervasyon sonradan değişirse folyo yeniden yazılmaz; resepsiyona uyarı gider (`FOL-RES-CHANGED`) |

Kanal yöneticisinden yeni sürüm gelince oda ataması, oda tipi aynı kaldığı sürece korunur.

## Dil (ADR-007)

- `app_user.locale` alanı `tr` ya da `en` alır, varsayılan `tr`.
- `GET /v1/me` dili döner; `PATCH /v1/me` ile değiştirilir.
- Uyarılarda `rule_code` + `reason` (parametreler) çeviri anahtarıdır. `message` yalnızca İngilizce yedek metindir.

## Açık sorular

1. İptal politikası: ücretsiz iptal süresi ve iade edilmeyen planda ceza. **→ Cenk**
2. Erken ayrılış: kalan geceler gelirden çıkar mı? Şu an çıkmıyor. **→ Cenk / Analist**
3. No-show kuralı ve ne zaman işaretleneceği. **→ Analist**
