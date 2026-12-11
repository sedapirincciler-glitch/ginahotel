-- 005 · Otel ayrımını sıkılaştırma (11 Aralık 2026 denetimi)
--
-- 1) Entegrasyon tablolarında otel_id boş olan (platform düzeyi) kayıtlar her otelin işleminde görünüyordu
--    (kural: "otel_id is null or ..."). Platform kaydı başka otellerin verisini taşıyabilir (ör. ortak bir
--    kanal yöneticisi hesabından gelen olaylar). Artık otel işlemi yalnızca kendi otelinin satırlarını görür;
--    platform kayıtlarına yalnızca sistem (worker, sahip rolü) erişir.
do $$
declare t text;
begin
  foreach t in array array['entegrasyon_baglantisi', 'entegrasyon_cagri_kaydi', 'entegrasyon_gelen_kutusu', 'entegrasyon_isi'] loop
    execute format('drop policy if exists kiraci on %I', t);
    execute format($p$create policy kiraci on %I using (otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]))$p$, t);
  end loop;
end $$;

-- 2) Üyelik tablosu da otel verisidir: bir otelin işleminde başka otelin üyeleri görünmez.
alter table uyelik enable row level security;
create policy kiraci on uyelik using (otel_id = any (coalesce(nullif(current_setting('app.otel_ids', true), ''), '{}')::uuid[]));
