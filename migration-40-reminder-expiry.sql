-- У событий уведомление действительно только до начала.
alter table if exists public.newi_rem add column if not exists expires_at timestamptz;
