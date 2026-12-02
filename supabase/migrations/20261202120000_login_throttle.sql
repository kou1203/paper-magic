-- Per-account limit on failed sign-ins (KO-14).
--
-- Supabase Auth rate-limits by IP, and the sign-in Server Action calls it from
-- the Next.js server, so every visitor shares one IP: a single brute-forcer
-- could lock everyone out. This counts failures per account instead.
--
-- The key is a SHA-256 hex digest of the lower-cased email (computed by the
-- app), so the table holds no addresses. The functions are callable by the
-- anon role, so they only ever *add* failures or *read* the lock; nothing the
-- browser can call clears a counter (failures expire on their own).
--
-- Limits: 5 failures within 15 minutes lock the account for 15 minutes.

create table public.login_attempts (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  failures integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz
);

alter table public.login_attempts enable row level security;
-- No policies: the table is reachable only through the functions below.
revoke all on public.login_attempts from anon, authenticated;

-- Seconds left on the lock; 0 when the account may try.
create function public.login_lock_remaining(p_key text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select ceil(extract(epoch from (locked_until - now())))::integer
       from public.login_attempts
      where key = p_key and locked_until > now()),
    0);
$$;

-- Records one failed sign-in. Returns the seconds the account is now locked for
-- (0 while attempts remain). While locked, further failures are not counted.
create function public.login_record_failure(p_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_failures constant integer := 5;
  window_length constant interval := interval '15 minutes';
  lock_length constant interval := interval '15 minutes';
  row_ public.login_attempts;
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' then
    return 0;
  end if;

  -- Housekeeping: forget accounts that have been quiet for a day.
  delete from public.login_attempts
   where window_started_at < now() - interval '1 day'
     and (locked_until is null or locked_until < now());

  insert into public.login_attempts as a (key, failures, window_started_at, locked_until)
  values (p_key, 1, now(), null)
  on conflict (key) do update set
    failures = case
      when a.locked_until > now() then a.failures
      when a.window_started_at < now() - window_length then 1
      else a.failures + 1 end,
    window_started_at = case
      when a.locked_until > now() then a.window_started_at
      when a.window_started_at < now() - window_length then now()
      else a.window_started_at end,
    locked_until = case
      when a.locked_until > now() then a.locked_until
      when a.window_started_at >= now() - window_length and a.failures + 1 >= max_failures then now() + lock_length
      else null end
  returning * into row_;

  return coalesce(ceil(extract(epoch from (row_.locked_until - now())))::integer, 0);
end;
$$;

revoke all on function public.login_lock_remaining(text) from public;
revoke all on function public.login_record_failure(text) from public;
grant execute on function public.login_lock_remaining(text) to anon, authenticated;
grant execute on function public.login_record_failure(text) to anon, authenticated;
