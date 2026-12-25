-- UPI IDs, for paying each other in groups in Indian rupees.
--
-- Requires 018. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it.

begin;

-- Where an account wants to be paid. It belongs to the account and not to a person in a group, so that nobody else can set it. Kept out of `members`, which
-- is loaded with everything in a group: this is only looked up when someone is about to pay.
create table upi_ids (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- The same rule as in src/lib/upi.ts. Nothing in it can have a meaning in a link.
  upi_id text not null check (upi_id ~ '^[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9]+$' and char_length(upi_id) <= 100),
  -- When it became this one. Whoever pays is told if that isn't long ago.
  changed_at timestamptz not null default now()
);

-- When the account became this person. Null if none has, or if it was before this was kept track of.
alter table members add column linked_at timestamptz;

alter table upi_ids enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table upi_ids from anon, authenticated;
grant select, insert, update, delete on table upi_ids to service_role;

-- Keep track of when an account became a person, whichever version of the app does it. It only runs for changes of the account.
create or replace function note_link()
returns trigger
language plpgsql
as $$
begin
  new.linked_at := case when new.auth_user_id is not null then now() end;
  return new;
end;
$$;

create trigger note_new_link before insert on members
  for each row when (new.auth_user_id is not null) execute function note_link();

create trigger note_changed_link before update of auth_user_id on members
  for each row when (new.auth_user_id is distinct from old.auth_user_id) execute function note_link();

-- Set an account's UPI ID, or remove it with null. Returns false and changes nothing if the sign-in it's done with has ended, or can't be seen on this project,
-- see is_live_session. Removing always works, because it can't send anyone's money elsewhere. Saving the same one again doesn't count as a change.
create or replace function save_upi_id(p_user_id uuid, p_session_id uuid, p_upi_id text)
returns boolean
language plpgsql
as $$
begin
  if p_upi_id is null then
    delete from upi_ids where user_id = p_user_id;
    return true;
  end if;
  if is_live_session(p_user_id, p_session_id) is not true then
    return false;
  end if;
  insert into upi_ids as u (user_id, upi_id) values (p_user_id, p_upi_id)
  on conflict (user_id) do update set upi_id = excluded.upi_id, changed_at = now() where u.upi_id <> excluded.upi_id;
  return true;
end;
$$;

-- The UPI ID of someone in a group, for the others in it. `claimed` is whether an account became this person in the last 7 days, and `recent` whether that or the
-- ID is from then: what's owed to the person may have been meant for someone else. Null if they have none, aren't in the group any more, or it uses another
-- currency. Whether whoever asks is in the group is up to the caller.
create or replace function member_upi_id(p_group_id uuid, p_member_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object('upi_id', u.upi_id, 'recent', c.claimed or u.changed_at > now() - interval '7 days', 'claimed', c.claimed)
    from members m join groups g on g.id = m.group_id join upi_ids u on u.user_id = m.auth_user_id,
         lateral (select coalesce(m.linked_at > now() - interval '7 days', false) as claimed) c
   where m.group_id = p_group_id and m.id = p_member_id and not m.archived and g.currency = 'INR';
$$;

-- Only the server (service role) may call these.
revoke execute on function note_link() from public, anon, authenticated;
revoke execute on function save_upi_id(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function member_upi_id(uuid, uuid) from public, anon, authenticated;
grant execute on function note_link() to service_role;
grant execute on function save_upi_id(uuid, uuid, text) to service_role;
grant execute on function member_upi_id(uuid, uuid) to service_role;

commit;
