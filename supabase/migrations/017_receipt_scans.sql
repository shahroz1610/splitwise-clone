-- Limits for reading receipts with an AI service.
--
-- Requires 016. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it.

begin;

-- How many photos each account had an AI service read today, in UTC. Each costs money, and anyone can sign up. Days that are over are deleted.
create table scans (
  day date not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  count int not null check (count > 0),
  primary key (day, user_id)
);

create index scans_user_idx on scans (user_id);

alter table scans enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table scans from anon, authenticated;
grant select, insert, update, delete on table scans to service_role;

-- Count a photo before it's sent, if the account and everyone together have some left today. Returns 'ok', or which of the two limits is reached:
-- 'account' or 'total'. The app says what they are.
create or replace function claim_scan(p_user_id uuid, p_per_account int, p_in_total int)
returns text
language plpgsql
as $$
declare
  v_today date := (now() at time zone 'UTC')::date;
begin
  -- One at a time, so that several at once can't all take the last one.
  perform pg_advisory_xact_lock(hashtextextended('scans', 0));
  if (select count from scans where day = v_today and user_id = p_user_id) >= p_per_account then return 'account'; end if;
  if (select sum(count) from scans where day = v_today) >= p_in_total then return 'total'; end if;
  delete from scans where day < v_today;
  insert into scans as s (day, user_id, count) values (v_today, p_user_id, 1)
  on conflict (day, user_id) do update set count = s.count + 1;
  return 'ok';
end;
$$;

-- Only the server (service role) may call this.
revoke execute on function claim_scan(uuid, int, int) from public, anon, authenticated;
grant execute on function claim_scan(uuid, int, int) to service_role;

commit;
