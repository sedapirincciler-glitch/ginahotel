-- 004 · Kimlik, 2FA (doğrulama uygulaması / TOTP), roller ve RLS'in gerçekten uygulanması
-- ADR-006. API İngilizce, tablolar Türkçe.

-- 1) RLS artık çalışma anında da geçerli: tx() her işlemde bu role geçer (SET LOCAL ROLE).
--    Tablo sahibi ve süper kullanıcı RLS'i atlar; gina_app atlayamaz.
do $$ begin create role gina_app nologin; exception when duplicate_object then null; end $$;
grant usage on schema public to gina_app;
grant select, insert, update, delete on all tables in schema public to gina_app;
grant usage, select on all sequences in schema public to gina_app;
alter default privileges in schema public grant select, insert, update, delete on tables to gina_app;
alter default privileges in schema public grant usage, select on sequences to gina_app;
do $$ begin execute format('grant gina_app to %I', current_user); exception when others then null; end $$;

-- otel tablosu: kullanıcı yalnızca üyesi olduğu otelleri görür
alter table otel enable row level security;
create policy kiraci on otel using (id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]));

-- 2) Kullanıcılar. Otele bağlı değildir; erişim üyelikle gelir. Bu tablolara yalnızca kimlik modülü erişir
--    (RLS yok; uygulama bunları tx() dışında, sahip rolüyle okur).
create table kullanici (
  id uuid primary key default gen_random_uuid(),
  e_posta text not null,
  ad text not null,
  sifre_ozeti text,                                   -- scrypt; davet kabul edilene kadar boş
  gina_yonetici boolean not null default false,       -- GinaHotel ekibi: otel açar, üye ekler, 2FA sıfırlar
  durum text not null default 'aktif' check (durum in ('aktif', 'pasif')),
  totp_sirri_sifreli text,                            -- AES-256-GCM (sifreleme.ts)
  totp_aktif boolean not null default false,
  totp_son_adim bigint,                               -- aynı kod iki kez kullanılamaz
  basarisiz_deneme int not null default 0,
  kilit_bitis timestamptz,
  son_giris timestamptz,
  olusturuldu timestamptz not null default now()
);
create unique index kullanici_e_posta on kullanici (lower(e_posta));

create table uyelik (
  kullanici_id uuid not null references kullanici(id) on delete cascade,
  otel_id uuid not null references otel(id) on delete cascade,
  rol text not null check (rol in ('sahip', 'personel', 'danisman')),
  ekleyen uuid references kullanici(id),
  olusturuldu timestamptz not null default now(),
  primary key (kullanici_id, otel_id)
);

-- Oturum: belirtecin kendisi saklanmaz, SHA-256 özeti saklanır. Çıkışta ve şifre değişince silinir.
create table oturum (
  id uuid primary key default gen_random_uuid(),
  kullanici_id uuid not null references kullanici(id) on delete cascade,
  belirtec_ozeti text not null unique,
  asama text not null check (asama in ('iki_adim_bekliyor', 'iki_adim_kurulum', 'tam')),
  bitis timestamptz not null,
  ip text,
  olusturuldu timestamptz not null default now(),
  son_kullanim timestamptz not null default now()
);
create index oturum_kullanici on oturum (kullanici_id);

create table kurtarma_kodu (
  kullanici_id uuid not null references kullanici(id) on delete cascade,
  kod_ozeti text not null,
  kullanildi timestamptz,
  primary key (kullanici_id, kod_ozeti)
);

create table davet (
  belirtec_ozeti text primary key,
  kullanici_id uuid not null references kullanici(id) on delete cascade,
  bitis timestamptz not null,
  kullanildi timestamptz
);

-- 3) Bütçe kayıtlarında kim yaptı: artık oturumdaki kullanıcı (serbest metin alanları geriye uyum için kalır)
alter table butce_versiyonu add column olusturan_id uuid references kullanici(id), add column onaylayan_id uuid references kullanici(id);

grant select, insert, update, delete on kullanici, uyelik, oturum, kurtarma_kodu, davet to gina_app;
