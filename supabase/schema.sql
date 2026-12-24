-- Splitwise clone schema (multiple groups).
-- Run this once in the Supabase SQL editor (new projects). Existing projects: run migrations/ instead.
-- All money is stored as integer cents to avoid floating point drift.
-- RLS is enabled with no policies: the anon key cannot read or write anything.
-- The Next.js server talks to Supabase with the service role key, which bypasses RLS.

create extension if not exists pgcrypto;

-- Unused, and empty on new installs. Projects upgraded from the single-group version keep their old row here.
create table if not exists settings (
  id int primary key default 1 check (id = 1),
  group_name text not null default 'Our Group',
  currency text not null default 'USD',
  simplify_debts boolean not null default true,
  updated_at timestamptz not null default now()
);
comment on table settings is 'Unused since 004_multi_group.sql: name, currency and simplify_debts live in groups. Kept as a backup.';

create table if not exists groups (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Our Group' check (char_length(name) between 1 and 80),
  currency text not null default 'USD',
  simplify_debts boolean not null default true,
  -- Whoever has this can join the group at /join/<invite_code>. 128 random bits.
  invite_code text not null unique default encode(gen_random_bytes(16), 'hex'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- How new expenses start out: {"split_type": "percent", "entries": [{"member_id": "…", "value": 60}, …]}. The app checks
  -- the people and values when it's saved, and ignores it while someone in it isn't active.
  default_split jsonb constraint groups_default_split_check check (
    default_split is null
    or coalesce(default_split ->> 'split_type' in ('equal', 'percent', 'shares') and jsonb_typeof(default_split -> 'entries') = 'array', false)
  )
);

-- A person is a separate row in each group they belong to.
create table if not exists members (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  color text not null default '#6366f1',
  archived boolean not null default false,
  -- The account (Supabase Auth user) that has claimed this member, if any.
  auth_user_id uuid references auth.users (id) on delete set null,
  email text,
  avatar_url text,
  created_at timestamptz not null default now(),
  group_id uuid not null references groups (id),
  unique (group_id, auth_user_id),
  -- Target for the composite foreign keys that keep payers and payments inside one group.
  unique (group_id, id)
);

-- What expenses can be filed under. Each group has its own list.
create table if not exists categories (
  group_id uuid not null references groups (id),
  -- The ones every group starts with have fixed ids, like 'food'.
  id text not null default gen_random_uuid()::text,
  label text not null check (char_length(label) between 1 and 40),
  -- A key of CATEGORY_ICONS in src/lib/categories.ts.
  icon text not null,
  color text not null,
  position int not null,
  primary key (group_id, id)
);

create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  description text not null check (char_length(description) between 1 and 120),
  amount_cents bigint not null check (amount_cents > 0),
  category text not null default 'general',
  split_type text not null check (split_type in ('equal', 'exact', 'percent', 'shares')),
  expense_date date not null default current_date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  group_id uuid not null references groups (id),
  -- 'income' is money that came back, such as a refund: its payers are who received it, and the splits say whose it is.
  -- Amounts are positive either way; expense_sign says which way they count.
  kind text not null default 'expense' check (kind in ('expense', 'income')),
  -- Set while it's deleted. It can be restored, so it's kept with everything that belongs to it, but counts nowhere.
  deleted_at timestamptz,
  constraint expenses_category_fkey foreign key (group_id, category) references categories (group_id, id),
  -- Target for the composite foreign keys that keep what belongs to an expense inside its group.
  unique (group_id, id)
);

-- Who paid for an expense (or received an income), and how much each. save_expense checks that it adds up to the total.
create table if not exists expense_payers (
  -- The expense's group, here so that both foreign keys can include it: a payer has to be in the same one.
  group_id uuid not null,
  expense_id uuid not null,
  member_id uuid not null,
  paid_cents bigint not null check (paid_cents > 0),
  primary key (expense_id, member_id),
  constraint expense_payers_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade,
  constraint expense_payers_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);

create table if not exists expense_splits (
  expense_id uuid not null references expenses (id) on delete cascade,
  member_id uuid not null references members (id),
  share_cents bigint not null check (share_cents >= 0),
  -- What the user typed (exact amount, percent or share count) so the form can be re-opened for editing.
  input_value numeric,
  primary key (expense_id, member_id)
);

-- What people say about an expense. Kept while it's deleted, and back when it's restored.
create table if not exists comments (
  id uuid primary key default gen_random_uuid(),
  -- The expense's group, here so that both foreign keys can include it: the author has to be in the same one.
  group_id uuid not null,
  expense_id uuid not null,
  -- Who wrote it.
  member_id uuid not null,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now(),
  constraint comments_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade,
  constraint comments_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);

-- Photos of receipts. The files are in Storage; a file without a row here isn't used, and gets cleaned up. Kept while the expense is
-- deleted, and back when it's restored.
create table if not exists receipt_photos (
  -- Chosen by whoever adds it, so that sending it again after a lost answer doesn't add it twice. Only means something within its expense.
  id uuid not null,
  -- The expense's group, here so that the foreign key can include it.
  group_id uuid not null,
  expense_id uuid not null,
  -- Only there to limit an expense to five photos, whatever happens at the same time.
  slot smallint not null check (slot between 1 and 5),
  -- Chosen by the server, a new one each time, so that nothing is ever overwritten. The file is <group>/<expense>/<this> in the bucket "receipts".
  file uuid not null unique,
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  created_at timestamptz not null default now(),
  primary key (expense_id, id),
  unique (expense_id, slot),
  constraint receipt_photos_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade
);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  from_member uuid not null,
  to_member uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  payment_date date not null default current_date,
  note text,
  created_at timestamptz not null default now(),
  group_id uuid not null references groups (id),
  -- As for expenses.
  deleted_at timestamptz,
  check (from_member <> to_member),
  constraint payments_from_fkey foreign key (group_id, from_member) references members (group_id, id),
  constraint payments_to_fkey foreign key (group_id, to_member) references members (group_id, id),
  unique (group_id, id)
);

create table if not exists activity (
  id bigserial primary key,
  kind text not null,
  message text not null,
  actor_name text,
  amount_cents bigint,
  created_at timestamptz not null default now(),
  group_id uuid not null references groups (id),
  -- The expense or payment it's about, if any. Not known for entries from before 009_restore_deleted.sql.
  expense_id uuid,
  payment_id uuid,
  constraint activity_one_item_check check (expense_id is null or payment_id is null),
  constraint activity_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id),
  constraint activity_payment_fkey foreign key (group_id, payment_id) references payments (group_id, id)
);

create index if not exists members_auth_user_idx on members (auth_user_id);
create unique index if not exists categories_label_idx on categories (group_id, lower(label));
create index if not exists expenses_category_idx on expenses (group_id, category);
create index if not exists expense_payers_member_idx on expense_payers (group_id, member_id);
create index if not exists expense_splits_member_idx on expense_splits (member_id);
create index if not exists comments_expense_idx on comments (group_id, expense_id);
create index if not exists comments_member_idx on comments (group_id, member_id);
create index if not exists receipt_photos_expense_idx on receipt_photos (group_id, expense_id);
create index if not exists payments_from_idx on payments (group_id, from_member);
create index if not exists payments_to_idx on payments (group_id, to_member);
create index if not exists activity_group_idx on activity (group_id, created_at desc, id desc);

alter table settings enable row level security;
alter table groups enable row level security;
alter table members enable row level security;
alter table categories enable row level security;
alter table expenses enable row level security;
alter table expense_payers enable row level security;
alter table expense_splits enable row level security;
alter table comments enable row level security;
alter table receipt_photos enable row level security;
alter table payments enable row level security;
alter table activity enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table settings, groups, members, categories, expenses, expense_payers, expense_splits, comments, receipt_photos, payments, activity from anon, authenticated;
revoke all on sequence activity_id_seq from anon, authenticated;
grant select, insert, update, delete on table settings, groups, members, categories, expenses, expense_payers, expense_splits, comments, receipt_photos, payments, activity to service_role;
grant usage, select on sequence activity_id_seq to service_role;

-- Where the files are. Private and without policies, so only the server (service role) can get at them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 4194304, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Which way the amounts of an expense count in balances. The only place in the database that decides it.
create or replace function expense_sign(p_kind text)
returns int
language sql
immutable
as $$
  select case p_kind when 'income' then -1 else 1 end;
$$;

-- Create or update an expense together with its payers and splits (and its activity entry) in one transaction.
-- Everything is scoped to p_group_id: an expense that's deleted or in another group is "not found", and splits may only
-- name members of the same group (payers are covered by the composite foreign key).
create or replace function save_expense(
  p_group_id uuid,
  p_id uuid,
  p_kind text,
  p_description text,
  p_amount_cents bigint,
  p_payers jsonb,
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
  -- The category may have been removed while someone was filling in the form. Its other expenses went to 'general', so this
  -- one does too. The lock keeps it from being removed before this is saved.
  perform 1 from categories where group_id = p_group_id and id = p_category for key share;
  if not found then
    p_category := 'general';
  end if;

  if p_id is null then
    insert into expenses (group_id, kind, description, amount_cents, category, split_type, expense_date, notes)
    values (p_group_id, p_kind, p_description, p_amount_cents, p_category, p_split_type, p_expense_date, p_notes)
    returning id into v_id;
  else
    update expenses
       set kind = p_kind,
           description = p_description,
           amount_cents = p_amount_cents,
           category = p_category,
           split_type = p_split_type,
           expense_date = p_expense_date,
           notes = p_notes,
           updated_at = now()
     where id = p_id
       and group_id = p_group_id
       and deleted_at is null
    returning id into v_id;
    if v_id is null then
      raise exception 'Expense % not found', p_id;
    end if;
    delete from expense_payers where expense_id = v_id;
    delete from expense_splits where expense_id = v_id;
  end if;

  insert into expense_payers (group_id, expense_id, member_id, paid_cents)
  select p_group_id, v_id, (p ->> 'member_id')::uuid, (p ->> 'paid_cents')::bigint
    from jsonb_array_elements(p_payers) as p;

  select coalesce(sum(paid_cents), 0) into v_total from expense_payers where expense_id = v_id;
  if v_total <> p_amount_cents then
    raise exception 'Payers (%) do not add up to the total (%)', v_total, p_amount_cents;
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
    insert into activity (group_id, kind, message, actor_name, amount_cents, expense_id)
    values (p_group_id, p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents, v_id);
  end if;

  return v_id;
end;
$$;

-- What every group starts with. 'general' has to exist: it's where expenses go when their category is removed.
create or replace function add_default_categories(p_group_id uuid)
returns void
language sql
as $$
  insert into categories (group_id, id, label, icon, color, position)
  values (p_group_id, 'general', 'General', 'receipt', '#71717a', 1),
         (p_group_id, 'food', 'Food & drink', 'utensils', '#f59e0b', 2),
         (p_group_id, 'groceries', 'Groceries', 'shopping-cart', '#84cc16', 3),
         (p_group_id, 'rent', 'Rent & home', 'home', '#6366f1', 4),
         (p_group_id, 'utilities', 'Utilities', 'lightbulb', '#eab308', 5),
         (p_group_id, 'transport', 'Transport', 'car', '#0ea5e9', 6),
         (p_group_id, 'travel', 'Travel', 'plane', '#14b8a6', 7),
         (p_group_id, 'entertainment', 'Entertainment', 'film', '#ec4899', 8),
         (p_group_id, 'shopping', 'Shopping', 'shopping-bag', '#a855f7', 9),
         (p_group_id, 'health', 'Health', 'heart-pulse', '#ef4444', 10),
         (p_group_id, 'gifts', 'Gifts', 'gift', '#f97316', 11);
$$;

-- Create a group with its first member, categories and activity entry, so a group can never exist with nobody in it.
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
  perform add_default_categories(v_id);
  insert into activity (group_id, kind, message, actor_name)
  values (v_id, 'group_created', p_activity_message, p_member_name);
  return v_id;
end;
$$;

-- Groups an account is an active member of, with that member's net balance in each
-- (paid - shares, the other way round for income, + payments sent - payments received; positive means they get money back).
-- Deleted expenses and payments don't count.
create or replace function my_groups(p_auth_user_id uuid)
returns table (id uuid, name text, currency text, member_count bigint, net_cents bigint)
language sql
stable
as $$
  select g.id,
         g.name,
         g.currency,
         (select count(*) from members o where o.group_id = g.id and not o.archived),
         ( (select coalesce(sum(expense_sign(e.kind) * p.paid_cents), 0) from expense_payers p join expenses e on e.id = p.expense_id where p.group_id = g.id and p.member_id = m.id and e.deleted_at is null)
         - (select coalesce(sum(expense_sign(e.kind) * s.share_cents), 0) from expense_splits s join expenses e on e.id = s.expense_id where s.member_id = m.id and e.deleted_at is null)
         + (select coalesce(sum(p.amount_cents), 0) from payments p where p.group_id = g.id and p.from_member = m.id and p.deleted_at is null)
         - (select coalesce(sum(p.amount_cents), 0) from payments p where p.group_id = g.id and p.to_member = m.id and p.deleted_at is null)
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

-- Remove a category and move its expenses to 'general', in one transaction. Deleted ones move too, so that they can still be
-- restored. Returns how many moved, not counting those.
create or replace function remove_category(p_group_id uuid, p_id text, p_actor_name text)
returns int
language plpgsql
as $$
declare
  v_label text;
  v_moved int;
begin
  if p_id = 'general' then
    raise exception 'The general category can''t be removed';
  end if;
  -- Waits for expenses being saved with this category, and makes later ones wait for this.
  select label into v_label from categories where group_id = p_group_id and id = p_id for update;
  if v_label is null then
    raise exception 'Category % not found', p_id;
  end if;
  with moved as (
    update expenses set category = 'general' where group_id = p_group_id and category = p_id returning deleted_at
  )
  select count(*) filter (where deleted_at is null) into v_moved from moved;
  delete from categories where group_id = p_group_id and id = p_id;
  insert into activity (group_id, kind, message, actor_name)
  select p_group_id,
         'category_deleted',
         'Removed the category “' || v_label || '”'
           || case v_moved when 0 then '' when 1 then ' and moved 1 expense to “' || g.label || '”'
                           else ' and moved ' || v_moved || ' expenses to “' || g.label || '”' end,
         p_actor_name
    from categories g
   where g.group_id = p_group_id and g.id = 'general';
  return v_moved;
end;
$$;

-- Delete or restore one expense or payment, together with its activity entry, which is what it can be restored from. Returns false,
-- and logs nothing, if there's nothing to do: it isn't in the group, or it's already deleted or restored, maybe by someone else just now.
-- p_seen is what the message says about it. If that's no longer true, nothing happens either, and the answer is null.
-- With p_deleted_at, only that deletion is undone, not a later one. It's also when the activity entry about the deletion was
-- created, because both are the time the transaction started.
create or replace function set_deleted(
  p_group_id uuid,
  p_expense_id uuid,
  p_payment_id uuid,
  p_deleted boolean,
  p_actor_name text,
  p_activity_message text,
  p_seen jsonb default '{}',
  p_deleted_at timestamptz default null
) returns boolean
language plpgsql
as $$
declare
  v_item jsonb;
  v_deleted_at timestamptz;
begin
  -- Locked first, so that it can't change between here and the activity entry.
  if p_expense_id is not null then
    select to_jsonb(e), e.deleted_at into v_item, v_deleted_at from expenses e
     where e.group_id = p_group_id and e.id = p_expense_id for no key update;
  else
    select to_jsonb(p), p.deleted_at into v_item, v_deleted_at from payments p
     where p.group_id = p_group_id and p.id = p_payment_id for no key update;
  end if;
  if v_item is null or (v_deleted_at is null) <> p_deleted or v_deleted_at <> p_deleted_at then
    return false;
  end if;
  if not v_item @> p_seen then
    return null;
  end if;
  if p_expense_id is not null then
    update expenses set deleted_at = case when p_deleted then now() end where id = p_expense_id;
  else
    update payments set deleted_at = case when p_deleted then now() end where id = p_payment_id;
  end if;
  insert into activity (group_id, kind, message, actor_name, amount_cents, expense_id, payment_id)
  values (p_group_id,
          case when p_expense_id is not null then 'expense' else 'payment' end || case when p_deleted then '_deleted' else '_restored' end,
          p_activity_message, p_actor_name, (v_item ->> 'amount_cents')::bigint, p_expense_id, p_payment_id);
  return true;
end;
$$;

-- Add a comment to an expense, together with its activity entry, which doesn't quote it. Returns null if the group doesn't have the
-- expense, or it's deleted.
create or replace function add_comment(p_group_id uuid, p_expense_id uuid, p_member_id uuid, p_body text, p_actor_name text)
returns uuid
language plpgsql
as $$
declare
  v_description text;
  v_id uuid;
begin
  -- The lock keeps it from being deleted or renamed before this is saved.
  select description into v_description from expenses where group_id = p_group_id and id = p_expense_id and deleted_at is null for share;
  if v_description is null then
    return null;
  end if;
  insert into comments (group_id, expense_id, member_id, body) values (p_group_id, p_expense_id, p_member_id, p_body) returning id into v_id;
  insert into activity (group_id, kind, message, actor_name, expense_id)
  values (p_group_id, 'comment_added', 'Commented on “' || v_description || '”', p_actor_name, p_expense_id);
  return v_id;
end;
$$;

-- How many comments each expense in a group has, by expense id. One value rather than rows, which the API only returns 1000 of.
create or replace function comment_counts(p_group_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_object_agg(expense_id, n), '{}')
    from (select expense_id, count(*) as n from comments where group_id = p_group_id group by expense_id) as counted;
$$;

-- Add a photo, whose file is already stored, to an expense, together with its activity entry. Returns 'added', 'repeated' if the expense
-- has this photo already with another file, 'full' if it has five others, or null if the group doesn't have the expense or it's deleted. Unless it's
-- 'added', the file isn't used.
create or replace function add_receipt_photo(p_group_id uuid, p_expense_id uuid, p_id uuid, p_file uuid, p_content_type text, p_actor_name text)
returns text
language plpgsql
as $$
declare
  v_description text;
  v_file uuid;
  v_slot int;
begin
  -- Locked, so that photos added at the same time get a slot one after the other.
  select description into v_description from expenses
   where group_id = p_group_id and id = p_expense_id and deleted_at is null for no key update;
  if v_description is null then
    return null;
  end if;
  select file into v_file from receipt_photos where expense_id = p_expense_id and id = p_id;
  if v_file is not null then
    -- With the same file, it's this very call that got here twice. Then the file is in use.
    return case when v_file = p_file then 'added' else 'repeated' end;
  end if;
  select min(n) into v_slot from generate_series(1, 5) n
   where not exists (select 1 from receipt_photos where expense_id = p_expense_id and slot = n);
  if v_slot is null then
    return 'full';
  end if;
  insert into receipt_photos (id, group_id, expense_id, slot, file, content_type)
  values (p_id, p_group_id, p_expense_id, v_slot, p_file, p_content_type);
  insert into activity (group_id, kind, message, actor_name, expense_id)
  values (p_group_id, 'photo_added', 'Added a photo to “' || v_description || '”', p_actor_name, p_expense_id);
  return 'added';
end;
$$;

-- Remove a photo from an expense, together with its activity entry. Returns its file, which has to be deleted after this, or null if
-- there's no such photo, or the expense is deleted.
create or replace function remove_receipt_photo(p_group_id uuid, p_expense_id uuid, p_id uuid, p_actor_name text)
returns uuid
language plpgsql
as $$
declare
  v_description text;
  v_file uuid;
begin
  select description into v_description from expenses
   where group_id = p_group_id and id = p_expense_id and deleted_at is null for no key update;
  delete from receipt_photos where group_id = p_group_id and expense_id = p_expense_id and id = p_id and v_description is not null
  returning file into v_file;
  if v_file is null then
    return null;
  end if;
  insert into activity (group_id, kind, message, actor_name, expense_id)
  values (p_group_id, 'photo_removed', 'Removed a photo from “' || v_description || '”', p_actor_name, p_expense_id);
  return v_file;
end;
$$;

-- The photos of each expense in a group, by expense id, oldest first. One value, as for comment_counts.
create or replace function receipt_photo_ids(p_group_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_object_agg(expense_id, ids), '{}')
    from (select expense_id, jsonb_agg(id order by created_at, id) as ids from receipt_photos where group_id = p_group_id group by expense_id) as listed;
$$;

-- Files that no photo refers to, because something failed halfway. Not the ones from the last hour, which may still be getting their row.
-- Storage tells upper and lower case apart, and ids don't. Losing a photo is worse than keeping a file, so here neither counts.
create or replace function unused_receipt_files()
returns text[]
language sql
stable
as $$
  select coalesce(array_agg(name), '{}')
    from (select o.name from storage.objects o
           where o.bucket_id = 'receipts'
             and o.created_at < now() - interval '1 hour'
             and not exists (select 1 from receipt_photos p where p.group_id || '/' || p.expense_id || '/' || p.file = lower(o.name))
           limit 100) as unused;
$$;

-- What can be restored: the activity entry about the deletion of each deleted expense and payment in a group, the latest first. At most
-- p_limit of them, starting after p_before, the last id already seen.
create or replace function deleted_items(p_group_id uuid, p_before bigint, p_limit int)
returns table (id bigint, kind text, message text, actor_name text, amount_cents bigint, created_at timestamptz)
language sql
stable
as $$
  select a.id, a.kind, a.message, a.actor_name, a.amount_cents, a.created_at
    from (select e.id as expense_id, null::uuid as payment_id, e.deleted_at from expenses e where e.group_id = p_group_id and e.deleted_at is not null
          union all
          select null, p.id, p.deleted_at from payments p where p.group_id = p_group_id and p.deleted_at is not null) as d
    -- Both are the time of the same transaction, see set_deleted.
    join activity a on a.group_id = p_group_id and a.created_at = d.deleted_at
                   and a.kind in ('expense_deleted', 'payment_deleted') and (a.expense_id = d.expense_id or a.payment_id = d.payment_id)
   where p_before is null or a.id < p_before
   order by a.id desc
   limit p_limit;
$$;

-- Everyone in a group who is on an expense or payment, or has commented on one. Deleted ones count: restoring them needs the people on them.
create or replace function members_with_history(p_group_id uuid)
returns uuid[]
language sql
stable
as $$
  select coalesce(array_agg(member_id), '{}')
    from (select member_id from expense_payers where group_id = p_group_id
          union select s.member_id from expense_splits s join expenses e on e.id = s.expense_id where e.group_id = p_group_id
          union select from_member from payments where group_id = p_group_id
          union select to_member from payments where group_id = p_group_id
          union select member_id from comments where group_id = p_group_id) as involved;
$$;

-- Only the server (service role) may call these.
revoke execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint) from public, anon, authenticated;
revoke execute on function expense_sign(text) from public, anon, authenticated;
revoke execute on function create_group(text, text, text, text, uuid, text, text, text) from public, anon, authenticated;
revoke execute on function my_groups(uuid) from public, anon, authenticated;
revoke execute on function group_by_invite(text) from public, anon, authenticated;
revoke execute on function regenerate_invite(uuid, text) from public, anon, authenticated;
grant execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint) to service_role;
grant execute on function expense_sign(text) to service_role;
grant execute on function create_group(text, text, text, text, uuid, text, text, text) to service_role;
grant execute on function my_groups(uuid) to service_role;
grant execute on function group_by_invite(text) to service_role;
grant execute on function regenerate_invite(uuid, text) to service_role;
revoke execute on function add_default_categories(uuid) from public, anon, authenticated;
revoke execute on function remove_category(uuid, text, text) from public, anon, authenticated;
grant execute on function add_default_categories(uuid) to service_role;
grant execute on function remove_category(uuid, text, text) to service_role;
revoke execute on function set_deleted(uuid, uuid, uuid, boolean, text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function members_with_history(uuid) from public, anon, authenticated;
revoke execute on function deleted_items(uuid, bigint, int) from public, anon, authenticated;
grant execute on function set_deleted(uuid, uuid, uuid, boolean, text, text, jsonb, timestamptz) to service_role;
grant execute on function members_with_history(uuid) to service_role;
grant execute on function deleted_items(uuid, bigint, int) to service_role;
revoke execute on function add_comment(uuid, uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function comment_counts(uuid) from public, anon, authenticated;
grant execute on function add_comment(uuid, uuid, uuid, text, text) to service_role;
grant execute on function comment_counts(uuid) to service_role;
revoke execute on function add_receipt_photo(uuid, uuid, uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function remove_receipt_photo(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function receipt_photo_ids(uuid) from public, anon, authenticated;
revoke execute on function unused_receipt_files() from public, anon, authenticated;
grant execute on function add_receipt_photo(uuid, uuid, uuid, uuid, text, text) to service_role;
grant execute on function remove_receipt_photo(uuid, uuid, uuid, text) to service_role;
grant execute on function receipt_photo_ids(uuid) to service_role;
grant execute on function unused_receipt_files() to service_role;
