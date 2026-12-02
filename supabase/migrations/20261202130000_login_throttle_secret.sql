-- SETUP (once per environment, not in this file so the secret stays out of git):
--   insert into public.login_throttle_secret (secret) values ('<same value as LOGIN_THROTTLE_SECRET>');
-- Until a row exists the functions ignore every call (the throttle is off).
--
-- Known trade-off: the limit is per account, so someone who types a victim's
-- address wrongly five times locks them out for 15 minutes.
--
-- Review fixes for the login throttle (KO-14).
--
-- 1. The functions were callable by anyone holding the public anon key, so a
--    stranger could lock any account by calling them directly. They now need a
--    shared secret that only the Next.js server knows (LOGIN_THROTTLE_SECRET);
--    a wrong or missing secret is ignored.
-- 2. "Check the lock", "sign in" and "record the failure" were separate steps,
--    so parallel requests could all pass the check. Now one call reserves an
--    attempt atomically *before* the password is checked, and a successful
--    sign-in gives the attempt back.

drop function public.login_lock_remaining(text);
drop function public.login_record_failure(text);

-- Holds at most one row: the secret. No policies and no grants: only the
-- security-definer functions below can read it.
create table public.login_throttle_secret (
  only_row boolean primary key default true check (only_row),
  secret text not null check (length(secret) >= 32)
);
alter table public.login_throttle_secret enable row level security;
revoke all on public.login_throttle_secret from anon, authenticated;

create index login_attempts_window_started_at_idx on public.login_attempts (window_started_at);

create function public.login_secret_ok(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.login_throttle_secret where secret = p_secret);
$$;

-- Reserves one sign-in attempt for the account. Returns 0 when the attempt may
-- go ahead, or the seconds the account is locked for. The sixth attempt within
-- 15 minutes is the first to be refused; the lock then lasts 15 minutes.
create function public.login_begin_attempt(p_key text, p_secret text)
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
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or not public.login_secret_ok(p_secret) then
    return 0;
  end if;

  -- Housekeeping, now and then: forget accounts quiet for a day.
  if random() < 0.02 then
    delete from public.login_attempts
     where window_started_at < now() - interval '1 day'
       and (locked_until is null or locked_until < now());
  end if;

  insert into public.login_attempts as a (key, failures, window_started_at, locked_until)
  values (p_key, 1, now(), null)
  on conflict (key) do update set
    failures = case
      when a.locked_until > now() then a.failures
      when a.window_started_at < now() - window_length then 1
      when a.failures >= max_failures then a.failures
      else a.failures + 1 end,
    window_started_at = case
      when a.locked_until > now() then a.window_started_at
      when a.window_started_at < now() - window_length then now()
      else a.window_started_at end,
    locked_until = case
      when a.locked_until > now() then a.locked_until
      when a.window_started_at < now() - window_length then null
      when a.failures >= max_failures then now() + lock_length
      else null end
  returning * into row_;

  return coalesce(ceil(extract(epoch from (row_.locked_until - now())))::integer, 0);
end;
$$;

-- A successful sign-in clears the account's counter.
create function public.login_record_success(p_key text, p_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or not public.login_secret_ok(p_secret) then
    return;
  end if;
  delete from public.login_attempts where key = p_key;
end;
$$;

revoke all on function public.login_secret_ok(text) from public, anon, authenticated;
revoke all on function public.login_begin_attempt(text, text) from public;
revoke all on function public.login_record_success(text, text) from public;
grant execute on function public.login_begin_attempt(text, text) to anon, authenticated;
grant execute on function public.login_record_success(text, text) to anon, authenticated;
