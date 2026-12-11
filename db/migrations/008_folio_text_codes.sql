-- 008 · Folio lines written by the system carry a text code + parameters; screens show them in the user's language (ADR-007).
-- description stays: the English fallback, and the text a person typed for manual lines.
alter table folio_line
  add column text_code text check (text_code in ('accommodation', 'online_payment', 'online_refund', 'reversal')),
  add column text_params jsonb not null default '{}';
