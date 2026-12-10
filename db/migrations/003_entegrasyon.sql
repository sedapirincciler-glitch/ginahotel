-- 003 · Ortak entegrasyon katmanı (ADR-003). Kanal yöneticisi bağlantıları ortak tabloya taşınır.

alter table kanal_baglantisi rename to entegrasyon_baglantisi;
alter table entegrasyon_baglantisi
  add column alan text not null default 'kanal_yoneticisi'
    check (alan in ('kanal_yoneticisi', 'pms', 'odeme', 'efatura', 'kbs', 'tga', 'mesaj', 'eposta', 'kur', 'muhasebe',
                    'kimlik_dogrulama', 'kilit', 'llm', 'rakip_fiyat', 'etkinlik', 'yorum', 'wifi')),
  add column sandbox boolean not null default false,
  add column son_basarili timestamptz,
  add column son_hata text,
  add column ardisik_hata int not null default 0;
alter table entegrasyon_baglantisi alter column alan drop default;
-- Kur gibi platform genelindeki bağlantılar otele bağlı değildir
alter table entegrasyon_baglantisi alter column otel_id drop not null;
-- Yasaklı sağlayıcı: tüm alanlarda (25 Kasım kararı)
alter table entegrasyon_baglantisi drop constraint if exists kanal_baglantisi_saglayici_check;
alter table entegrasyon_baglantisi add constraint saglayici_yasak check (lower(saglayici) <> 'hotelrunner');

drop policy kiraci on entegrasyon_baglantisi;
create policy kiraci on entegrasyon_baglantisi
  using (otel_id is null or otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]));

-- Otelin rezervasyon kaynağı: kendi PMS'imiz ya da dış PMS (ayna, salt okunur). Dış PMS'te kanal yöneticisine biz göndermeyiz.
alter table otel add column rezervasyon_kaynagi text not null default 'gina_pms' check (rezervasyon_kaynagi in ('gina_pms', 'dis_pms'));
alter table rezervasyon drop constraint rezervasyon_kaynak_check;
alter table rezervasyon add constraint rezervasyon_kaynak_check check (kaynak in ('kanal_yoneticisi', 'rezervasyon_motoru', 'elle', 'dis_pms'));

-- Webhook gelen kutusu: her alan için ortak
alter table kanal_gelen_kutusu rename to entegrasyon_gelen_kutusu;
alter table entegrasyon_gelen_kutusu add column olay_turu text not null default 'rezervasyon';
alter table entegrasyon_gelen_kutusu alter column olay_turu drop default;
alter table entegrasyon_gelen_kutusu alter column otel_id drop not null;

-- Giden iş kuyruğu (dış çağrılar)
create table entegrasyon_isi (
  id bigserial primary key,
  baglanti_id uuid references entegrasyon_baglantisi(id) on delete cascade,
  otel_id uuid references otel(id),
  tur text not null,                          -- ör. 'kanal.ari_gonder', 'odeme.iade', 'kbs.giris'
  tekil_anahtar text not null unique,         -- aynı iş iki kez yapılmaz
  yuk jsonb not null default '{}',            -- kişisel veri yerine kayıt kimlikleri
  durum text not null default 'bekliyor' check (durum in ('bekliyor', 'calisiyor', 'tamam', 'basarisiz', 'iptal')),
  deneme int not null default 0,
  en_fazla_deneme int not null default 8,
  sonraki_deneme timestamptz not null default now(),
  son_hata text,
  son_hata_turu text,
  olusturuldu timestamptz not null default now(),
  guncellendi timestamptz not null default now()
);
create index entegrasyon_isi_sira on entegrasyon_isi (sonraki_deneme) where durum = 'bekliyor';

-- Dış çağrı kaydı: yük ve kişisel veri YAZILMAZ
create table entegrasyon_cagri_kaydi (
  id bigserial primary key,
  baglanti_id uuid references entegrasyon_baglantisi(id) on delete cascade,
  otel_id uuid references otel(id),
  alan text not null,
  islem text not null,
  basarili boolean not null,
  hata_turu text,
  sure_ms int not null,
  zaman timestamptz not null default now()
);
create index entegrasyon_cagri_zaman on entegrasyon_cagri_kaydi (baglanti_id, zaman desc);

do $$
declare t text;
begin
  foreach t in array array['entegrasyon_isi', 'entegrasyon_cagri_kaydi'] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy kiraci on %I using (otel_id is null or otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]))$p$, t);
  end loop;
end $$;
drop policy kiraci on entegrasyon_gelen_kutusu;
create policy kiraci on entegrasyon_gelen_kutusu
  using (otel_id is null or otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]));
