-- 002 · Light PMS çekirdeği + kanal yöneticisi ortak katmanı + kendi rezervasyon motorumuz
-- Karar: docs/adr/002-kanal-yoneticisi-entegrasyonu.md

-- Vergi oranları otel ayarıdır; formül (matrah) mali müşavirle teyit edilecek (mimari K3).
alter table otel add column kdv_orani numeric(6,4), add column konaklama_vergisi_orani numeric(6,4);

create table oda_tipi (
  id uuid primary key default gen_random_uuid(),
  otel_id uuid not null references otel(id),
  kod text not null,
  ad text not null,
  yetiskin_kapasite int not null default 2 check (yetiskin_kapasite > 0),
  cocuk_kapasite int not null default 0 check (cocuk_kapasite >= 0),
  aktif boolean not null default true,
  unique (otel_id, kod)
);

create table oda (
  id uuid primary key default gen_random_uuid(),
  otel_id uuid not null references otel(id),
  oda_tipi_id uuid not null references oda_tipi(id),
  no text not null,
  aktif boolean not null default true,
  unique (otel_id, no)
);

-- Kapalı / bakım dönemi. bitis dahil değil (son kapalı gece = bitis - 1).
create table oda_kapanisi (
  id uuid primary key default gen_random_uuid(),
  otel_id uuid not null references otel(id),
  oda_id uuid not null references oda(id),
  baslangic date not null,
  bitis date not null check (bitis > baslangic),
  neden text
);

create table fiyat_plani (
  id uuid primary key default gen_random_uuid(),
  otel_id uuid not null references otel(id),
  oda_tipi_id uuid not null references oda_tipi(id),
  kod text not null,
  ad text not null,
  para_birimi text not null check (para_birimi in ('EUR', 'TRY')),
  iade_edilebilir boolean not null default true,
  on_odeme_orani numeric(5,4) not null default 0 check (on_odeme_orani between 0 and 1),
  aktif boolean not null default true,
  unique (otel_id, kod)
);

-- Gün bazında fiyat ve kısıtlar (vergi hariç; kanala giderken adaptör dönüştürür)
create table gunluk_fiyat (
  otel_id uuid not null references otel(id),
  fiyat_plani_id uuid not null references fiyat_plani(id),
  gun date not null,
  fiyat numeric(18,2) check (fiyat >= 0),
  min_konaklama int check (min_konaklama >= 1),
  max_konaklama int check (max_konaklama >= 1),
  giris_kapali boolean not null default false,   -- CTA
  cikis_kapali boolean not null default false,   -- CTD
  satis_kapali boolean not null default false,   -- stop sell
  primary key (fiyat_plani_id, gun)
);

create table kanal_baglantisi (
  id uuid primary key default gen_random_uuid(),
  otel_id uuid not null references otel(id),
  saglayici text not null check (saglayici <> 'hotelrunner'),   -- 25 Kasım kararı
  ad text not null,
  durum text not null default 'aktif' check (durum in ('aktif', 'durduruldu', 'bozuk')),
  ayarlar jsonb not null default '{}',
  kimlik_bilgisi_sifreli text,                                  -- alan düzeyinde şifreleme (NFR-02)
  son_cekme timestamptz,
  son_imlec text,
  olusturuldu timestamptz not null default now()
);

-- İç oda tipi / fiyat planı ↔ kanal yöneticisindeki kimlik
create table kanal_eslestirme (
  baglanti_id uuid not null references kanal_baglantisi(id) on delete cascade,
  otel_id uuid not null references otel(id),
  tur text not null check (tur in ('oda_tipi', 'fiyat_plani')),
  ic_id uuid not null,
  dis_id text not null,
  primary key (baglanti_id, tur, ic_id),
  unique (baglanti_id, tur, dis_id)
);

create table rezervasyon (
  id uuid primary key default gen_random_uuid(),
  otel_id uuid not null references otel(id),
  kaynak text not null check (kaynak in ('kanal_yoneticisi', 'rezervasyon_motoru', 'elle')),
  baglanti_id uuid references kanal_baglantisi(id),
  dis_kimlik text,
  dis_surum bigint,                      -- kanal yöneticisinin revizyon numarası; eski olay yok sayılır
  kanal text not null,                   -- 'booking.com', 'expedia', 'airbnb', 'direkt', ...
  durum text not null check (durum in ('tutma', 'onayli', 'iptal', 'no_show', 'suresi_doldu')),
  tutma_bitis timestamptz,               -- yalnızca rezervasyon motoru, ödeme bekleniyor
  giris date not null,
  cikis date not null check (cikis > giris),
  para_birimi text not null,
  toplam numeric(18,2) not null,
  vergi_dahil boolean,                   -- kaynak belirtmediyse null
  komisyon numeric(18,2),
  misafir_ad text,                       -- kişisel veri; alan düzeyinde şifreleme check-in modülüyle gelecek
  misafir_eposta text,
  misafir_telefon text,
  odeme_durumu text not null default 'bilinmiyor' check (odeme_durumu in ('bilinmiyor', 'ota_tahsil_etti', 'otel_tahsil_edecek', 'on_provizyon', 'odendi', 'iade')),
  odeme_ref text,                        -- ödeme sağlayıcısı belirteci; kart verisi ASLA saklanmaz
  eslesmemis boolean not null default false,
  fazla_satis boolean not null default false,
  rezervasyon_tarihi timestamptz not null default now(),   -- bookedAt (pace, OTB)
  iptal_tarihi timestamptz,
  guncellendi timestamptz not null default now(),
  unique (baglanti_id, dis_kimlik)
);
create index rezervasyon_tarih on rezervasyon (otel_id, giris, cikis);

create table rezervasyon_odasi (
  id uuid primary key default gen_random_uuid(),
  rezervasyon_id uuid not null references rezervasyon(id) on delete cascade,
  otel_id uuid not null references otel(id),
  oda_tipi_id uuid references oda_tipi(id),         -- null = eşleşmemiş
  fiyat_plani_id uuid references fiyat_plani(id),
  oda_id uuid references oda(id),                   -- oda ataması (takvim)
  dis_oda_tipi text,
  dis_fiyat_plani text,
  yetiskin int not null default 1,
  cocuk int not null default 0
);

-- Mimari §4.4: her konaklama gecesi bir satır; değişiklikte silinip yeniden üretilir
create table gece_geliri (
  id bigserial primary key,
  otel_id uuid not null references otel(id),
  rezervasyon_odasi_id uuid not null references rezervasyon_odasi(id) on delete cascade,
  gece date not null,
  brut_tutar numeric(18,2) not null,
  para_birimi text not null,
  net_tutar numeric(18,2),                          -- vergi hariç; vergi kuralı yoksa null
  bolme_yontemi text not null check (bolme_yontemi in ('kaynak_gecelik', 'esit_bolme')),
  sayilir boolean not null default true             -- iptal / no-show false (silinmez)
);
create index gece_geliri_gece on gece_geliri (otel_id, gece);

create table kanal_gelen_kutusu (
  id bigserial primary key,
  baglanti_id uuid not null references kanal_baglantisi(id),
  otel_id uuid not null references otel(id),
  dis_olay_id text not null,
  yuk jsonb not null,
  durum text not null default 'alindi' check (durum in ('alindi', 'islendi', 'hata', 'yok_sayildi')),
  hata text,
  alindi timestamptz not null default now(),
  islendi timestamptz,
  unique (baglanti_id, dis_olay_id)
);

-- "Kirli" günler. Değer gönderim anında hesaplanır, böylece birden fazla değişiklik tek gönderime iner.
create table kanal_giden_kutusu (
  baglanti_id uuid not null references kanal_baglantisi(id) on delete cascade,
  otel_id uuid not null references otel(id),
  oda_tipi_id uuid not null references oda_tipi(id),
  fiyat_plani_id uuid not null default '00000000-0000-0000-0000-000000000000',  -- sıfır = yalnızca müsaitlik
  gun date not null,
  isaretlendi timestamptz not null default now(),
  deneme int not null default 0,
  son_hata text,
  primary key (baglanti_id, oda_tipi_id, fiyat_plani_id, gun)
);

create table uyari (
  id bigserial primary key,
  otel_id uuid not null references otel(id),
  kural_kodu text not null,
  oncelik text not null check (oncelik in ('yuksek', 'orta', 'dusuk')),
  tekil_anahtar text not null unique,
  durum text not null default 'acik' check (durum in ('acik', 'kapandi')),
  mesaj text not null,
  gerekce jsonb not null default '{}',
  olusturuldu timestamptz not null default now()
);

-- Oda tipi × gün: satışa açık oda − kapalı oda − dolu oda (onaylı + süresi dolmamış tutma)
create or replace function musait_oda(p_oda_tipi uuid, p_gun date) returns int language sql stable as $$
  select
    (select count(*) from oda o where o.oda_tipi_id = p_oda_tipi and o.aktif
       and not exists (select 1 from oda_kapanisi k where k.oda_id = o.id and p_gun >= k.baslangic and p_gun < k.bitis))::int
  - (select count(*) from rezervasyon_odasi ro join rezervasyon r on r.id = ro.rezervasyon_id
       where ro.oda_tipi_id = p_oda_tipi and p_gun >= r.giris and p_gun < r.cikis
         and (r.durum = 'onayli' or (r.durum = 'tutma' and r.tutma_bitis > now())))::int
$$;

do $$
declare t text;
begin
  foreach t in array array['oda_tipi','oda','oda_kapanisi','fiyat_plani','gunluk_fiyat','kanal_baglantisi','kanal_eslestirme',
                           'rezervasyon','rezervasyon_odasi','gece_geliri','kanal_gelen_kutusu','kanal_giden_kutusu','uyari'] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy kiraci on %I using (otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]))$p$, t);
  end loop;
end $$;
