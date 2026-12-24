-- Multiple groups: every member, expense, payment and activity row now belongs to a group.
-- Existing data is kept. It all moves into one group built from the old `settings` row.
--
-- Requires 002 (003 is replaced by this file, but run it first if you haven't). Runs in one
-- transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The previous app version can't save anything new after this, so deploy the new one right away.

begin;

-- Keep the old app from writing while rows are being moved.
lock table settings, members, expenses, expense_splits, payments, activity in access exclusive mode;

create extension if not exists pgcrypto;

create table groups (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Our Group' check (char_length(name) between 1 and 80),
  currency text not null default 'USD',
  simplify_debts boolean not null default true,
  -- Whoever has this can join the group at /join/<invite_code>. 128 random bits.
  invite_code text not null unique default encode(gen_random_bytes(16), 'hex'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table groups enable row level security;

-- One group from the old settings. A database nobody has used yet starts with no groups instead,
-- because a group without members could never be opened.
insert into groups (name, currency, simplify_debts)
select coalesce(nullif(left(s.group_name, 80), ''), 'Our Group'), coalesce(s.currency, 'USD'), coalesce(s.simplify_debts, true)
  from (select 1) as one
  left join settings s on s.id = 1
 where exists (select 1 from members) or exists (select 1 from activity);

comment on table settings is 'Unused since 004_multi_group.sql: name, currency and simplify_debts live in groups. Kept as a backup.';

alter table members add column group_id uuid references groups (id);
alter table expenses add column group_id uuid references groups (id);
alter table payments add column group_id uuid references groups (id);
alter table activity add column group_id uuid references groups (id);

update members set group_id = (select id from groups);
update expenses set group_id = (select id from groups);
update payments set group_id = (select id from groups);
update activity set group_id = (select id from groups);

alter table members alter column group_id set not null;
alter table expenses alter column group_id set not null;
alter table payments alter column group_id set not null;
alter table activity alter column group_id set not null;

-- An account can now be a member of several groups, once in each.
alter table members drop constraint members_auth_user_id_key;
alter table members add constraint members_group_id_auth_user_id_key unique (group_id, auth_user_id);
-- Target for the composite foreign keys below.
alter table members add constraint members_group_id_id_key unique (group_id, id);

-- The payer and both sides of a payment must be members of the record's own group.
alter table expenses drop constraint expenses_paid_by_fkey;
alter table expenses add constraint expenses_payer_fkey foreign key (group_id, paid_by) references members (group_id, id);
alter table payments drop constraint payments_from_member_fkey;
alter table payments add constraint payments_from_fkey foreign key (group_id, from_member) references members (group_id, id);
alter table payments drop constraint payments_to_member_fkey;
alter table payments add constraint payments_to_fkey foreign key (group_id, to_member) references members (group_id, id);

drop index if exists expenses_date_idx;
drop index if exists activity_created_idx;
create index members_auth_user_idx on members (auth_user_id);
create index expenses_group_idx on expenses (group_id, id);
create index expenses_payer_idx on expenses (group_id, paid_by);
create index expense_splits_member_idx on expense_splits (member_id);
create index payments_group_idx on payments (group_id, id);
create index payments_from_idx on payments (group_id, from_member);
create index payments_to_idx on payments (group_id, to_member);
create index activity_group_idx on activity (group_id, created_at desc, id desc);

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table settings, groups, members, expenses, expense_splits, payments, activity from anon, authenticated;
revoke all on sequence activity_id_seq from anon, authenticated;
grant select, insert, update, delete on table settings, groups, members, expenses, expense_splits, payments, activity to service_role;
grant usage, select on sequence activity_id_seq to service_role;

-- Older versions of save_expense (001 and 003) know nothing about groups.
drop function if exists save_expense(uuid, text, bigint, uuid, text, text, date, text, jsonb);
drop function if exists save_expense(uuid, text, bigint, uuid, text, text, date, text, jsonb, text, text, text, bigint);

-- Create or update an expense together with its splits (and its activity entry) in one transaction.
-- Everything is scoped to p_group_id: an expense in another group is "not found", and splits may only
-- name members of the same group (the payer is covered by the composite foreign key).
create or replace function save_expense(
  p_group_id uuid,
  p_id uuid,
  p_description text,
  p_amount_cents bigint,
  p_paid_by uuid,
  p_category text,
  p_split_type text,
  p_expense_date date,
  p_notes text,
  p_splits jsonb,
  p_activity_kind text default null,
  p_activity_message text default null,
  p_actor_name text default null,
  p_activity_amount_cents bigint default null
) returns uuid
language plpgsql
as $$
declare
  v_id uuid;
  v_total bigint;
begin
  if p_id is null then
    insert into expenses (group_id, description, amount_cents, paid_by, category, split_type, expense_date, notes)
    values (p_group_id, p_description, p_amount_cents, p_paid_by, p_category, p_split_type, p_expense_date, p_notes)
    returning id into v_id;
  else
    update expenses
       set description = p_description,
           amount_cents = p_amount_cents,
           paid_by = p_paid_by,
           category = p_category,
           split_type = p_split_type,
           expense_date = p_expense_date,
           notes = p_notes,
           updated_at = now()
     where id = p_id
       and group_id = p_group_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Expense % not found', p_id;
    end if;
    delete from expense_splits where expense_id = v_id;
  end if;

  insert into expense_splits (expense_id, member_id, share_cents, input_value)
  select v_id,
         (s ->> 'member_id')::uuid,
         (s ->> 'share_cents')::bigint,
         nullif(s ->> 'input_value', '')::numeric
    from jsonb_array_elements(p_splits) as s;

  if exists (
    select 1
      from expense_splits s
     where s.expense_id = v_id
       and not exists (select 1 from members m where m.id = s.member_id and m.group_id = p_group_id)
  ) then
    raise exception 'Splits include someone from outside the group';
  end if;

  select coalesce(sum(share_cents), 0) into v_total from expense_splits where expense_id = v_id;
  if v_total <> p_amount_cents then
    raise exception 'Splits (%) do not add up to the total (%)', v_total, p_amount_cents;
  end if;

  if p_activity_kind is not null then
    insert into activity (group_id, kind, message, actor_name, amount_cents)
    values (p_group_id, p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents);
  end if;

  return v_id;
end;
$$;

-- Create a group with its first member and activity entry, so a group can never exist with nobody in it.
create or replace function create_group(
  p_name text,
  p_currency text,
  p_member_name text,
  p_member_color text,
  p_auth_user_id uuid,
  p_email text,
  p_avatar_url text,
  p_activity_message text
) returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into groups (name, currency) values (p_name, p_currency) returning id into v_id;
  insert into members (group_id, name, color, auth_user_id, email, avatar_url)
  values (v_id, p_member_name, p_member_color, p_auth_user_id, p_email, p_avatar_url);
  insert into activity (group_id, kind, message, actor_name)
  values (v_id, 'group_created', p_activity_message, p_member_name);
  return v_id;
end;
$$;

-- Groups an account is an active member of, with that member's net balance in each
-- (paid - shares + payments sent - payments received; positive means they get money back).
create or replace function my_groups(p_auth_user_id uuid)
returns table (id uuid, name text, currency text, member_count bigint, net_cents bigint)
language sql
stable
as $$
  select g.id,
         g.name,
         g.currency,
         (select count(*) from members o where o.group_id = g.id and not o.archived),
         ( (select coalesce(sum(e.amount_cents), 0) from expenses e where e.group_id = g.id and e.paid_by = m.id)
         - (select coalesce(sum(s.share_cents), 0) from expense_splits s where s.member_id = m.id)
         + (select coalesce(sum(p.amount_cents), 0) from payments p where p.group_id = g.id and p.from_member = m.id)
         - (select coalesce(sum(p.amount_cents), 0) from payments p where p.group_id = g.id and p.to_member = m.id)
         )::bigint
    from members m
    join groups g on g.id = m.group_id
   where m.auth_user_id = p_auth_user_id
     and not m.archived
   order by lower(g.name), g.id;
$$;

-- Look up a group by invite code. A function rather than a table filter so the code travels in the
-- request body and never shows up in API request logs.
create or replace function group_by_invite(p_invite_code text)
returns table (id uuid, name text)
language sql
stable
as $$
  select g.id, g.name from groups g where g.invite_code = p_invite_code;
$$;

-- Replace a group's invite code with a fresh one from the column default; the old link stops working.
create or replace function regenerate_invite(p_group_id uuid, p_actor_name text)
returns text
language plpgsql
as $$
declare
  v_code text;
begin
  update groups set invite_code = default, updated_at = now() where id = p_group_id returning invite_code into v_code;
  if v_code is null then
    raise exception 'Group % not found', p_group_id;
  end if;
  insert into activity (group_id, kind, message, actor_name)
  values (p_group_id, 'settings_updated', 'Regenerated the invite link', p_actor_name);
  return v_code;
end;
$$;

-- Only the server (service role) may call these.
revoke execute on function save_expense(uuid, uuid, text, bigint, uuid, text, text, date, text, jsonb, text, text, text, bigint) from public, anon, authenticated;
revoke execute on function create_group(text, text, text, text, uuid, text, text, text) from public, anon, authenticated;
revoke execute on function my_groups(uuid) from public, anon, authenticated;
revoke execute on function group_by_invite(text) from public, anon, authenticated;
revoke execute on function regenerate_invite(uuid, text) from public, anon, authenticated;
grant execute on function save_expense(uuid, uuid, text, bigint, uuid, text, text, date, text, jsonb, text, text, text, bigint) to service_role;
grant execute on function create_group(text, text, text, text, uuid, text, text, text) to service_role;
grant execute on function my_groups(uuid) to service_role;
grant execute on function group_by_invite(text) to service_role;
grant execute on function regenerate_invite(uuid, text) to service_role;

commit;
