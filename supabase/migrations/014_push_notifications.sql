-- Notifications and reminders.
--
-- Requires 013. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it.

begin;

alter table members
  -- Whether this person's devices are told about changes in the group.
  add column notifications boolean not null default true;

-- Browsers that get notifications, each with the account that turned them on there.
create table push_subscriptions (
  -- Where the browser's push service takes messages for it. Whoever knows it can only reach the browser with our key as well.
  endpoint text primary key check (char_length(endpoint) between 1 and 2000),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- The sign-in it belongs to. It gets nothing once that has ended, see is_live_session. No foreign key: hosted projects may not allow one.
  session_id uuid not null,
  -- What messages are encrypted with, so that the push service can't read them.
  p256dh text not null,
  auth text not null,
  -- Say only that something changed, for a phone that shows notifications while it's locked.
  hide_details boolean not null default false,
  created_at timestamptz not null default now()
);

-- When someone last reminded someone else that they owe money.
create table reminders (
  group_id uuid not null,
  from_member uuid not null,
  to_member uuid not null,
  sent_at timestamptz not null default now(),
  primary key (group_id, from_member, to_member),
  check (from_member <> to_member),
  constraint reminders_from_fkey foreign key (group_id, from_member) references members (group_id, id) on delete cascade,
  constraint reminders_to_fkey foreign key (group_id, to_member) references members (group_id, id) on delete cascade
);

create index push_subscriptions_user_idx on push_subscriptions (user_id, created_at);
create index reminders_to_idx on reminders (group_id, to_member);

alter table push_subscriptions enable row level security;
alter table reminders enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table push_subscriptions, reminders from anon, authenticated;
grant select, insert, update, delete on table push_subscriptions, reminders to service_role;

-- Whether a sign-in of this account is still going: not signed out, here or on another device, and not ended by a new password. An access
-- token stays valid for a while after that. It runs as its owner because the server may not read this table itself.
create or replace function is_live_session(p_user_id uuid, p_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.sessions s where s.id = p_session_id and s.user_id = p_user_id and (s.not_after is null or s.not_after > now()));
$$;

-- Turn on notifications for a browser, or change them. If another account had them there, they're this one's now. p_replaces is the
-- endpoint the browser had before, if its push service gave it a new one. An account can have ten: ones whose sign-in has ended go first,
-- then the oldest. Those are forgotten after 60 days, and until then go on when the same account signs in there again.
create or replace function save_push_subscription(p_user_id uuid, p_session_id uuid, p_endpoint text, p_p256dh text, p_auth text, p_hide_details boolean, p_replaces text)
returns void
language plpgsql
as $$
begin
  -- One at a time for each account, so that they're counted right.
  perform pg_advisory_xact_lock(hashtextextended('push ' || p_user_id, 0));
  delete from push_subscriptions where endpoint = p_replaces and endpoint <> p_endpoint and user_id = p_user_id;
  insert into push_subscriptions (endpoint, user_id, session_id, p256dh, auth, hide_details)
  values (p_endpoint, p_user_id, p_session_id, p_p256dh, p_auth, p_hide_details)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth, hide_details = excluded.hide_details, created_at = clock_timestamp();
  delete from push_subscriptions
   where endpoint in (select endpoint from push_subscriptions where user_id = p_user_id
                       order by is_live_session(user_id, session_id) desc, created_at desc, endpoint offset 10)
      or user_id = p_user_id and created_at < now() - interval '60 days' and not is_live_session(user_id, session_id);
end;
$$;

-- The browsers to notify for some people in a group: only active ones with an account who haven't turned the group off, and only where
-- they're still signed in.
create or replace function push_targets(p_group_id uuid, p_members uuid[])
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object('member_id', m.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'hide_details', s.hide_details)), '[]')
    from members m
    join push_subscriptions s on s.user_id = m.auth_user_id and is_live_session(s.user_id, s.session_id)
   where m.group_id = p_group_id and m.id = any (p_members) and not m.archived and m.notifications;
$$;

-- Whether someone may remind someone else now, which is once in 24 hours. If so that's noted at once, so of several calls at the same
-- time only one gets a yes.
create or replace function claim_reminder(p_group_id uuid, p_from uuid, p_to uuid)
returns boolean
language plpgsql
as $$
begin
  insert into reminders as r (group_id, from_member, to_member)
  values (p_group_id, p_from, p_to)
  on conflict (group_id, from_member, to_member) do update set sent_at = now() where r.sent_at <= now() - interval '24 hours';
  return found;
end;
$$;

-- Only the server (service role) may call these.
revoke execute on function is_live_session(uuid, uuid) from public, anon, authenticated;
revoke execute on function save_push_subscription(uuid, uuid, text, text, text, boolean, text) from public, anon, authenticated;
revoke execute on function push_targets(uuid, uuid[]) from public, anon, authenticated;
revoke execute on function claim_reminder(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function is_live_session(uuid, uuid) to service_role;
grant execute on function save_push_subscription(uuid, uuid, text, text, text, boolean, text) to service_role;
grant execute on function push_targets(uuid, uuid[]) to service_role;
grant execute on function claim_reminder(uuid, uuid, uuid) to service_role;

commit;
