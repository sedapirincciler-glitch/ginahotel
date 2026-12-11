-- 007 · Data region of each hotel (ADR-010). One deployment = one region; a hotel's data never leaves its region.
alter table hotel add column data_region text not null default 'eu' check (data_region in ('eu', 'tr'));
