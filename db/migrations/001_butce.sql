-- 001 · Faz 1 bütçe çekirdeği
-- Mimari §4.1 (çok kiracılık: otel_id + RLS), §4.2 (ER), spec §A4.7 (VER-01..04).
-- Tablo adları Türkçe (iç model), API İngilizce.

create extension if not exists pgcrypto;

create table hesap (
  id uuid primary key default gen_random_uuid(),
  ad text not null,
  olusturuldu timestamptz not null default now()
);

create table otel (
  id uuid primary key default gen_random_uuid(),
  hesap_id uuid references hesap(id),
  ad text not null check (length(ad) > 0),
  oda_sayisi int not null check (oda_sayisi > 0),
  raporlama_pb text not null check (raporlama_pb in ('EUR', 'TRY')),        -- PB-01
  saat_dilimi text not null default 'Europe/Istanbul',
  olusturuldu timestamptz not null default now()
);

create table butce (
  id uuid primary key default gen_random_uuid(),
  otel_id uuid not null references otel(id),
  yil int not null check (yil between 2000 and 2100),
  olusturuldu timestamptz not null default now(),
  unique (otel_id, yil)                                                    -- VER-01: otel × yıl için tek bütçe
);

create table butce_versiyonu (
  id uuid primary key default gen_random_uuid(),
  butce_id uuid not null references butce(id),
  otel_id uuid not null references otel(id),
  no int not null check (no >= 1),
  durum text not null check (durum in ('taslak', 'onayli', 'arsiv')),      -- VER-02
  anahtar_surumu int not null,
  raporlama_pb text not null check (raporlama_pb in ('EUR', 'TRY')),
  girdi jsonb not null,                                                    -- API isteği (İngilizce gövde)
  sonuc jsonb not null,                                                    -- hesap sonucu (açıklanabilirlik)
  uyarilar jsonb not null default '[]',
  olusturan text,
  revizyon_nedeni text,                                                    -- VER-03
  revizyon_talep_eden text,
  onaylayan text,
  onay_zamani timestamptz,
  olusturuldu timestamptz not null default now(),
  guncellendi timestamptz not null default now(),
  unique (butce_id, no),
  check ((durum = 'onayli') = (onay_zamani is not null) or durum = 'arsiv')
);
-- Bir bütçede aynı anda en fazla bir aktif (taslak ya da onaylı) versiyon
create unique index butce_versiyonu_tek_aktif on butce_versiyonu (butce_id) where durum in ('taslak', 'onayli');

-- Uzun biçim: bütçe Excel'inin "Aktarım" sayfasıyla aynı (is-kurallari §8), anahtarlar src/moduller/butce/anahtarlar.ts
create table butce_kalemi (
  versiyon_id uuid not null references butce_versiyonu(id) on delete cascade,
  otel_id uuid not null references otel(id),
  ay int not null check (ay between 1 and 12),
  kalem_kodu text not null,
  kalem_adi text not null,
  tur text not null,
  tutar numeric(18, 4),
  para_birimi text,
  hedef_doluluk numeric(9, 6),                                             -- yalnızca R01
  hedef_adr numeric(18, 4),                                                -- yalnızca R01
  primary key (versiyon_id, kalem_kodu, ay)
);

-- Çok kiracılık (mimari §4.1): istek başında SET LOCAL app.otel_ids = '{uuid,...}'
-- Not: tablo sahibi (gina) RLS'i atlar; uygulama ileride sahibi olmayan bir rolle bağlanacak.
alter table butce enable row level security;
alter table butce_versiyonu enable row level security;
alter table butce_kalemi enable row level security;
create policy kiraci on butce using (otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]));
create policy kiraci on butce_versiyonu using (otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]));
create policy kiraci on butce_kalemi using (otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]));
