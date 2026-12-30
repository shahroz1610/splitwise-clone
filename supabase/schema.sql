-- Splitwise clone schema (multiple groups).
-- Run this once in the Supabase SQL editor (new projects). Existing projects: run migrations/ instead.
-- All money is stored as integer cents to avoid floating point drift.
-- RLS is enabled with no policies: the anon key cannot read or write anything. Signed-in browsers can only hear that a group they're in changed, see may_listen.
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
  -- Whether this person's devices are told about changes in the group.
  notifications boolean not null default true,
  -- When the account claimed this person. Null if none has, if they were new when they joined, or if it was before this was kept track of.
  linked_at timestamptz,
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

-- When each occurrence of something that repeats is, counting from 0. Always worked out from the start, so what starts on the 31st is on the
-- last day of shorter months and then on the 31st again, and the same goes for 29 February. The only place that decides it.
create or replace function occurrence_date(p_start date, p_frequency text, p_number int)
returns date
language sql
immutable
as $$
  select (p_start + p_number * case p_frequency when 'weekly' then interval '7 days'
                                                when 'fortnightly' then interval '14 days'
                                                when 'monthly' then interval '1 month'
                                                when 'yearly' then interval '1 year' end)::date;
$$;

-- Expenses that repeat. A schedule has everything an expense has, and create_due_expenses makes one from it on each date.
create table if not exists schedules (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references groups (id),
  kind text not null check (kind in ('expense', 'income')),
  description text not null check (char_length(description) between 1 and 120),
  amount_cents bigint not null check (amount_cents > 0),
  category text not null,
  split_type text not null check (split_type in ('equal', 'exact', 'percent', 'shares')),
  notes text,
  frequency text not null check (frequency in ('weekly', 'fortnightly', 'monthly', 'yearly')),
  start_date date not null,
  -- Which occurrence comes next, and when that is.
  next_number int not null default 0 check (next_number >= 0),
  next_date date not null generated always as (occurrence_date(start_date, frequency, next_number)) stored,
  -- The last day there can be one.
  end_date date,
  -- Of the browser that made it. It says when a day starts.
  time_zone text not null,
  -- Set when someone stops it. It's kept because its expenses refer to it.
  stopped_at timestamptz,
  created_at timestamptz not null default now(),
  -- When someone last changed it, see require_seen. That another one was created from it doesn't count.
  updated_at timestamptz not null default now(),
  constraint schedules_category_fkey foreign key (group_id, category) references categories (group_id, id),
  -- Target for the composite foreign keys.
  unique (group_id, id)
);

-- As for expenses. Gone once the schedule is stopped.
create table if not exists schedule_payers (
  group_id uuid not null,
  schedule_id uuid not null,
  member_id uuid not null,
  paid_cents bigint not null check (paid_cents > 0),
  primary key (schedule_id, member_id),
  constraint schedule_payers_schedule_fkey foreign key (group_id, schedule_id) references schedules (group_id, id) on delete cascade,
  constraint schedule_payers_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);

create table if not exists schedule_splits (
  group_id uuid not null,
  schedule_id uuid not null,
  member_id uuid not null,
  share_cents bigint not null check (share_cents >= 0),
  input_value numeric,
  primary key (schedule_id, member_id),
  constraint schedule_splits_schedule_fkey foreign key (group_id, schedule_id) references schedules (group_id, id) on delete cascade,
  constraint schedule_splits_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);

create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  description text not null check (char_length(description) between 1 and 120),
  amount_cents bigint not null check (amount_cents > 0),
  category text not null default 'general',
  split_type text not null check (split_type in ('equal', 'exact', 'percent', 'shares', 'itemized')),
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
  -- The schedule it was made from, if any, and for which date. That stays the same when someone changes the date of the expense, or
  -- deletes it, so an occurrence is only ever created once.
  schedule_id uuid,
  occurrence_date date,
  -- What a bill that's split by item has besides its items, see expense_items. All of it is in amount_cents.
  tax_cents bigint not null default 0 check (tax_cents >= 0),
  tip_cents bigint not null default 0 check (tip_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  -- What it was paid in, if that isn't the group's currency, and how much, in the smallest unit of that one: see currency_decimals. All other amounts here
  -- are in the group's currency, and nothing that adds up amounts looks at this.
  original_currency text check (original_currency ~ '^[A-Z]{3}$'),
  original_amount bigint check (original_amount > 0),
  -- What one of it was in the group's currency. check_original makes sure that amount_cents is what the two come to. It never changes by itself.
  rate numeric check (rate > 0 and rate <= 1000000 and scale(rate) <= 14),
  -- The day the rate is of, if it was looked up. Null if someone typed it.
  rate_date date,
  -- What tax_cents, tip_cents and discount_cents are on the bill itself.
  original_tax_amount bigint check (original_tax_amount >= 0),
  original_tip_amount bigint check (original_tip_amount >= 0),
  original_discount_amount bigint check (original_discount_amount >= 0),
  -- The id the device gave it before it was sent, so that it's known when it comes again, and a hash of who sent what. Only the server looks at them.
  sent_id uuid,
  sent_contents text,
  constraint expenses_original_check check (
    num_nonnulls(original_currency, original_amount, rate) = case when original_currency is null then 0 else 3 end
    and (rate_date is null or original_currency is not null)
    and num_nonnulls(original_tax_amount, original_tip_amount, original_discount_amount) = case when original_currency is not null and split_type = 'itemized' then 3 else 0 end
  ),
  constraint expenses_sent_check check ((sent_id is null) = (sent_contents is null)),
  constraint expenses_sent_key unique (group_id, sent_id),
  constraint expenses_category_fkey foreign key (group_id, category) references categories (group_id, id),
  constraint expenses_schedule_fkey foreign key (group_id, schedule_id) references schedules (group_id, id),
  constraint expenses_occurrence_check check ((schedule_id is null) = (occurrence_date is null)),
  constraint expenses_occurrence_key unique (schedule_id, occurrence_date),
  constraint expenses_itemized_check check (case when split_type = 'itemized' then kind = 'expense' else tax_cents = 0 and tip_cents = 0 and discount_cents = 0 end),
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
  -- The same in the currency they paid in, if the expense has one of its own.
  original_amount bigint check (original_amount > 0),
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
  -- For an exact split of an expense that has a currency of its own: what was typed in that one.
  original_amount bigint check (original_amount >= 0),
  primary key (expense_id, member_id)
);

-- What's on a bill that's split by item. The shares are in expense_splits, as for any other expense: they're worked out from this by the app, and
-- save_expense checks that the two belong together. Kept while the expense is deleted, and back when it's restored.
create table if not exists expense_items (
  -- Stays the same when the expense is changed.
  id uuid primary key default gen_random_uuid(),
  -- The expense's group, here so that the foreign key can include it.
  group_id uuid not null,
  expense_id uuid not null,
  -- The order they're listed in. Also what limits an expense to 100.
  position smallint not null check (position between 1 and 100),
  name text not null check (char_length(name) between 1 and 100),
  amount_cents bigint not null,
  -- What it says on the bill, if the expense has a currency of its own.
  original_amount bigint check (original_amount > 0),
  -- Something cheap can come to nothing in another currency.
  constraint expense_items_amount_cents_check check (amount_cents > 0 or (amount_cents = 0 and original_amount is not null)),
  constraint expense_items_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade,
  -- Checked once all of them are in their new places. Its index is also the one for the foreign key.
  constraint expense_items_position_key unique (group_id, expense_id, position) deferrable,
  -- Targets for the composite foreign keys below. The longer one keeps picks on items of their own expense.
  unique (group_id, id),
  unique (group_id, expense_id, id)
);

-- Who had each item. Several people share it equally.
create table if not exists expense_item_people (
  group_id uuid not null,
  item_id uuid not null,
  member_id uuid not null,
  primary key (item_id, member_id),
  constraint expense_item_people_item_fkey foreign key (group_id, item_id) references expense_items (group_id, id) on delete cascade,
  constraint expense_item_people_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);

-- A link to a bill that's split by item, for picking who had what without an account. At most one for each expense. It works until it expires, and is gone
-- once it's turned off, its picks are used, or the expense is deleted or split another way: restoring the expense doesn't bring it back.
create table if not exists pick_links (
  group_id uuid not null,
  expense_id uuid not null,
  -- Whoever has this can see the bill and the names of the people in the group, and pick, at /pick#<token>. 128 random bits.
  token text not null unique default encode(gen_random_bytes(16), 'hex'),
  -- Who made it, and is told once that someone has picked.
  made_by uuid,
  told boolean not null default false,
  expires_at timestamptz not null default now() + interval '14 days',
  -- How often something was saved through it since when, to limit that.
  counted_since timestamptz not null default now(),
  saves int not null default 0,
  primary key (group_id, expense_id),
  constraint pick_links_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade,
  constraint pick_links_member_fkey foreign key (group_id, made_by) references members (group_id, id) on delete set null (made_by)
);

-- What people said they had, through such a link. Only a suggestion: no share or balance looks at it. Someone in the group turns it into the people on the
-- items by changing the expense. It goes with the link, the item or the person, so it isn't history that keeps someone from being deleted.
create table if not exists picks (
  group_id uuid not null,
  expense_id uuid not null,
  item_id uuid not null,
  member_id uuid not null,
  primary key (item_id, member_id),
  constraint picks_link_fkey foreign key (group_id, expense_id) references pick_links (group_id, expense_id) on delete cascade,
  constraint picks_item_fkey foreign key (group_id, expense_id, item_id) references expense_items (group_id, expense_id, id) on delete cascade,
  constraint picks_member_fkey foreign key (group_id, member_id) references members (group_id, id) on delete cascade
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
  -- When someone last changed it, see require_seen. That its parts were cut to what's open doesn't count.
  updated_at timestamptz not null default now(),
  check (from_member <> to_member),
  constraint payments_from_fkey foreign key (group_id, from_member) references members (group_id, id),
  constraint payments_to_fkey foreign key (group_id, to_member) references members (group_id, id),
  unique (group_id, id)
);

-- Which expenses a payment is for, and how much of it each. Only says what the money was for: no balance looks at it. What's together in here never comes to
-- more than the payment, nor than what whoever paid owes the other one on the expense, whatever happens at the same time: see check_part and fit_parts.
-- A part of a deleted payment or on a deleted expense counts nowhere, and is kept for when that's restored.
create table if not exists payment_parts (
  -- The payment's group, here so that both foreign keys can include it: the expense has to be in the same one.
  group_id uuid not null,
  payment_id uuid not null,
  expense_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  primary key (group_id, payment_id, expense_id),
  constraint payment_parts_payment_fkey foreign key (group_id, payment_id) references payments (group_id, id) on delete cascade,
  constraint payment_parts_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade
);

-- Every row imported from Splitwise, so that none is imported twice. Deleting an expense doesn't remove its row here, so it stays deleted.
create table if not exists splitwise_rows (
  group_id uuid not null references groups (id),
  -- Of what the row says, and a number for rows that are exactly alike. Not of who its people were matched to.
  row_key text not null check (row_key ~ '^[0-9a-f]{64}$'),
  expense_id uuid,
  payment_id uuid,
  created_at timestamptz not null default now(),
  primary key (group_id, row_key),
  constraint splitwise_rows_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id),
  constraint splitwise_rows_payment_fkey foreign key (group_id, payment_id) references payments (group_id, id),
  check (num_nonnulls(expense_id, payment_id) = 1)
);

-- When someone last reminded someone else that they owe money.
create table if not exists reminders (
  group_id uuid not null,
  from_member uuid not null,
  to_member uuid not null,
  sent_at timestamptz not null default now(),
  primary key (group_id, from_member, to_member),
  check (from_member <> to_member),
  constraint reminders_from_fkey foreign key (group_id, from_member) references members (group_id, id) on delete cascade,
  constraint reminders_to_fkey foreign key (group_id, to_member) references members (group_id, id) on delete cascade
);

-- Browsers that get notifications, each with the account that turned them on there.
create table if not exists push_subscriptions (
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

-- How many photos each account had an AI service read today, in UTC. Each costs money, and anyone can sign up. Days that are over are deleted.
create table if not exists scans (
  day date not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  count int not null check (count > 0),
  primary key (day, user_id)
);

-- How many exchange rates were looked up today for each account, in UTC. The service is free for everybody, so nobody should flood it from here. Days that are
-- over are deleted.
create table if not exists rate_lookups (
  day date not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  count int not null check (count > 0),
  primary key (day, user_id)
);

-- Where an account wants to be paid. It belongs to the account and not to a person in a group, so that nobody else can set it. Kept out of `members`, which
-- is loaded with everything in a group: this is only looked up when someone is about to pay.
create table if not exists upi_ids (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- The same rule as in src/lib/upi.ts. Nothing in it can have a meaning in a link.
  upi_id text not null check (upi_id ~ '^[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9]+$' and char_length(upi_id) <= 100),
  -- When it became this one. Whoever pays is told if that isn't long ago.
  changed_at timestamptz not null default now()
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
create index if not exists schedules_category_idx on schedules (group_id, category);
create index if not exists schedules_next_idx on schedules (next_date) where stopped_at is null;
create index if not exists schedule_payers_member_idx on schedule_payers (group_id, member_id);
create index if not exists schedule_splits_member_idx on schedule_splits (group_id, member_id);
create index if not exists expenses_category_idx on expenses (group_id, category);
create index if not exists expense_payers_member_idx on expense_payers (group_id, member_id);
create index if not exists expense_splits_member_idx on expense_splits (member_id);
create index if not exists expense_item_people_item_idx on expense_item_people (group_id, item_id);
create index if not exists expense_item_people_member_idx on expense_item_people (group_id, member_id);
create index if not exists pick_links_member_idx on pick_links (group_id, made_by);
create index if not exists picks_item_idx on picks (group_id, expense_id, item_id);
create index if not exists picks_member_idx on picks (group_id, member_id);
create index if not exists comments_expense_idx on comments (group_id, expense_id);
create index if not exists comments_member_idx on comments (group_id, member_id);
create index if not exists receipt_photos_expense_idx on receipt_photos (group_id, expense_id);
create index if not exists payments_from_idx on payments (group_id, from_member);
create index if not exists payments_to_idx on payments (group_id, to_member);
create index if not exists payment_parts_expense_idx on payment_parts (group_id, expense_id);
create index if not exists splitwise_rows_expense_idx on splitwise_rows (group_id, expense_id);
create index if not exists splitwise_rows_payment_idx on splitwise_rows (group_id, payment_id);
create index if not exists scans_user_idx on scans (user_id);
create index if not exists rate_lookups_user_idx on rate_lookups (user_id);
create index if not exists push_subscriptions_user_idx on push_subscriptions (user_id, created_at);
create index if not exists reminders_to_idx on reminders (group_id, to_member);
create index if not exists activity_group_idx on activity (group_id, created_at desc, id desc);

alter table settings enable row level security;
alter table groups enable row level security;
alter table members enable row level security;
alter table categories enable row level security;
alter table schedules enable row level security;
alter table schedule_payers enable row level security;
alter table schedule_splits enable row level security;
alter table expenses enable row level security;
alter table expense_payers enable row level security;
alter table expense_splits enable row level security;
alter table expense_items enable row level security;
alter table expense_item_people enable row level security;
alter table pick_links enable row level security;
alter table picks enable row level security;
alter table comments enable row level security;
alter table receipt_photos enable row level security;
alter table payments enable row level security;
alter table payment_parts enable row level security;
alter table splitwise_rows enable row level security;
alter table reminders enable row level security;
alter table push_subscriptions enable row level security;
alter table scans enable row level security;
alter table upi_ids enable row level security;
alter table rate_lookups enable row level security;
alter table activity enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table settings, groups, members, categories, schedules, schedule_payers, schedule_splits, expenses, expense_payers, expense_splits, expense_items, expense_item_people, pick_links, picks, comments, receipt_photos, payments, payment_parts, splitwise_rows, reminders, push_subscriptions, scans, upi_ids, rate_lookups, activity from anon, authenticated;
revoke all on sequence activity_id_seq from anon, authenticated;
grant select, insert, update, delete on table settings, groups, members, categories, schedules, schedule_payers, schedule_splits, expenses, expense_payers, expense_splits, expense_items, expense_item_people, pick_links, picks, comments, receipt_photos, payments, payment_parts, splitwise_rows, reminders, push_subscriptions, scans, upi_ids, rate_lookups, activity to service_role;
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

-- Who owes whom on one expense, and how much. Nothing if it's deleted. The same as expenseDebts in src/lib/balances.ts, to the cent, and a test compares the two:
-- everyone's share is divided between those who paid, in proportion to what they paid, and then only the difference between two people counts.
create or replace function expense_debts(p_expense_id uuid)
returns table (from_member uuid, to_member uuid, amount_cents bigint)
language plpgsql
stable
as $$
declare
  v_sign int;
  v_payers uuid[];
  -- What each payer has yet to be assigned, and all of them together. Numeric, because the products are too large for bigint.
  v_left numeric[];
  v_total numeric;
  v_split record;
  v_share numeric;
  v_room numeric;
  v_part numeric;
  v_from uuid[] := '{}';
  v_to uuid[] := '{}';
  v_parts numeric[] := '{}';
begin
  select expense_sign(e.kind), array_agg(p.member_id order by p.paid_cents desc, p.member_id), array_agg(p.paid_cents order by p.paid_cents desc, p.member_id), sum(p.paid_cents)
    into v_sign, v_payers, v_left, v_total
    from expenses e join expense_payers p on p.expense_id = e.id
   where e.id = p_expense_id and e.deleted_at is null
   group by e.kind;
  for v_split in
    select s.member_id, s.share_cents from expense_splits s join members m on m.id = s.member_id
     where s.expense_id = p_expense_id and v_payers is not null order by m.created_at, m.id
  loop
    v_share := v_split.share_cents;
    v_room := v_total;
    v_total := v_total - v_share;
    for i in 1 .. cardinality(v_payers) loop
      v_part := case when i = cardinality(v_payers) then v_share when v_room = 0 then 0 else div(2 * v_share * v_left[i] + v_room, 2 * v_room) end;
      v_room := v_room - v_left[i];
      v_share := v_share - v_part;
      v_left[i] := v_left[i] - v_part;
      v_from := v_from || v_split.member_id;
      v_to := v_to || v_payers[i];
      v_parts := v_parts || v_sign * v_part;
    end loop;
  end loop;
  return query
    select case when n.owed > 0 then n.a else n.b end, case when n.owed > 0 then n.b else n.a end, abs(n.owed)::bigint
      from (select least(x.f, x.t) as a, greatest(x.f, x.t) as b, sum(case when x.f < x.t then x.c else -x.c end) as owed
              from unnest(v_from, v_to, v_parts) as x (f, t, c) where x.f <> x.t group by 1, 2) as n
     where n.owed <> 0;
end;
$$;

-- How much of a payment can be for an expense at most: what's left of the payment after its other parts, or what's still open between the two people after
-- other payments, whichever is less. 0 if either is deleted.
create or replace function part_room(p_group_id uuid, p_payment_id uuid, p_expense_id uuid)
returns bigint
language sql
stable
as $$
  select coalesce((
    select greatest(0, least(
             p.amount_cents - (select coalesce(sum(o.amount_cents), 0) from payment_parts o join expenses e on e.id = o.expense_id
                                where o.group_id = p_group_id and o.payment_id = p.id and o.expense_id <> p_expense_id and e.deleted_at is null),
             d.amount_cents - (select coalesce(sum(o.amount_cents), 0) from payment_parts o join payments q on q.id = o.payment_id
                                where o.group_id = p_group_id and o.expense_id = p_expense_id and o.payment_id <> p.id and q.deleted_at is null
                                  and q.from_member = p.from_member and q.to_member = p.to_member)))
      from payments p join expense_debts(p_expense_id) d on d.from_member = p.from_member and d.to_member = p.to_member
     where p.group_id = p_group_id and p.id = p_payment_id and p.deleted_at is null), 0)::bigint;
$$;

-- Lock expenses, for anything that needs what's open on them to stay as it is. What changes that has them locked too: saving the expense, deleting or restoring
-- it, and payments for it. All of these take their locks in this order: categories, expenses, people, payments, the parts of payments. The categories are here
-- because removing one goes through many expenses in any order.
create or replace function lock_expenses(p_group_id uuid, p_ids uuid[])
returns void
language plpgsql
as $$
begin
  perform 1 from categories where group_id = p_group_id order by id for key share;
  perform 1 from expenses where group_id = p_group_id and id = any (p_ids) order by id for no key update;
end;
$$;

-- Refuse a part that's more than there's room for, whoever adds it.
create or replace function check_part()
returns trigger
language plpgsql
as $$
declare
  v_room bigint;
begin
  if tg_op = 'UPDATE' then
    if (new.group_id, new.payment_id, new.expense_id) = (old.group_id, old.payment_id, old.expense_id) and new.amount_cents <= old.amount_cents then
      return null;
    end if;
  end if;
  -- save_payment has these already.
  perform 1 from expenses where group_id = new.group_id and id = new.expense_id for no key update;
  perform 1 from payments where group_id = new.group_id and id = new.payment_id for no key update;
  v_room := part_room(new.group_id, new.payment_id, new.expense_id);
  if new.amount_cents > v_room then
    raise exception 'The payment can cover % of expense %, not %', v_room, new.expense_id, new.amount_cents using errcode = 'PAR01';
  end if;
  return null;
end;
$$;

drop trigger if exists check_part on payment_parts;
create trigger check_part after insert or update on payment_parts
  for each row execute function check_part();

-- Lower a part, or remove it with 0, and say so in the activity.
create or replace function cut_part(p_part payment_parts, p_cents bigint, p_actor_name text)
returns void
language plpgsql
as $$
begin
  if p_cents > 0 then
    update payment_parts set amount_cents = p_cents where group_id = p_part.group_id and payment_id = p_part.payment_id and expense_id = p_part.expense_id;
  else
    delete from payment_parts where group_id = p_part.group_id and payment_id = p_part.payment_id and expense_id = p_part.expense_id;
  end if;
  insert into activity (group_id, kind, message, actor_name, payment_id)
  select p_part.group_id, 'payment_covers_less',
         'The payment ' || f.name || ' → ' || t.name || ' of ' || money.paid || case when p_cents > 0 then ' now covers ' || money.now || ' of “' || e.description || '”, not ' || money.before
                                                                                     else ' no longer covers “' || e.description || '” (' || money.before || ')' end,
         p_actor_name, p.id
    from payments p
    join members f on f.id = p.from_member
    join members t on t.id = p.to_member
    join expenses e on e.id = p_part.expense_id
    join groups g on g.id = p.group_id
    cross join lateral (select to_char(p.amount_cents / 100.0, 'FM999,999,999,999,990.00') || ' ' || g.currency as paid,
                               to_char(p_part.amount_cents / 100.0, 'FM999,999,999,999,990.00') || ' ' || g.currency as before,
                               to_char(p_cents / 100.0, 'FM999,999,999,999,990.00') || ' ' || g.currency as now) as money
   where p.group_id = p_part.group_id and p.id = p_part.payment_id;
end;
$$;

-- Lower the parts on an expense, or of a payment, to what there's room for by now. Of several payments for an expense the newest gives way first, and of several
-- expenses of a payment the newest does. For after any change that can leave less room, with what was changed locked: see save_expense and set_deleted.
create or replace function fit_parts(p_group_id uuid, p_expense_id uuid, p_payment_id uuid, p_actor_name text)
returns void
language plpgsql
as $$
declare
  v_part payment_parts;
  v_room bigint;
begin
  perform 1 from payments
    where group_id = p_group_id
      and id in (select payment_id from payment_parts where group_id = p_group_id and (expense_id = p_expense_id or payment_id = p_payment_id))
    order by id for no key update;
  for v_part in
    select x.* from payment_parts x join payments p on p.id = x.payment_id join expenses e on e.id = x.expense_id
     where x.group_id = p_group_id and (x.expense_id = p_expense_id or x.payment_id = p_payment_id) and p.deleted_at is null and e.deleted_at is null
     order by p.payment_date desc, p.created_at desc, p.id desc, e.expense_date desc, e.created_at desc, e.id desc
  loop
    v_room := part_room(p_group_id, v_part.payment_id, v_part.expense_id);
    if v_part.amount_cents > v_room then
      perform cut_part(v_part, v_room, p_actor_name);
    end if;
  end loop;
end;
$$;

-- A payment that's changed without saying what it's for keeps its parts as far as they still fit. App versions that don't know about parts change payments
-- that way. Between other people it's another payment, so then they all go.
create or replace function fit_changed_payment()
returns trigger
language plpgsql
as $$
declare
  v_part payment_parts;
begin
  if new.from_member = old.from_member and new.to_member = old.to_member then
    perform fit_parts(new.group_id, null, new.id, null);
    return null;
  end if;
  for v_part in select * from payment_parts where group_id = new.group_id and payment_id = new.id order by expense_id loop
    perform cut_part(v_part, 0, null);
  end loop;
  return null;
end;
$$;

drop trigger if exists fit_changed_payment on payments;
create trigger fit_changed_payment after update on payments
  for each row when (new.amount_cents < old.amount_cents or new.from_member <> old.from_member or new.to_member <> old.to_member) execute function fit_changed_payment();

-- “A”, “A” and “B”, or “A” and 2 others. Null if there are none.
create or replace function quoted_list(p_names text[])
returns text
language sql
immutable
as $$
  select '“' || p_names[1] || '”' || case cardinality(p_names) when 1 then '' when 2 then ' and “' || p_names[2] || '”' else ' and ' || cardinality(p_names) - 1 || ' others' end;
$$;

-- Fail with SEEN1 if what someone changed isn't the version that's there now, so that nobody's change is replaced by one that was made without seeing it.
-- p_seen is the updated_at of the one they saw, or null for app versions that don't say. p_now is what to tell them, and goes along with the error.
create or replace function require_seen(p_seen timestamptz, p_updated_at timestamptz, p_now jsonb)
returns void
language plpgsql
immutable
as $$
begin
  if p_seen <> p_updated_at then
    raise exception 'It was changed in the meantime' using errcode = 'SEEN1', detail = p_now || jsonb_build_object('updated_at', p_updated_at);
  end if;
end;
$$;

-- Add a payment or change it, with what it's for and its activity entry, which also names what it isn't for any more: that may be something that was restored
-- while the form was open, so that whoever saved it never saw it. p_parts is [{"expense_id": "…", "amount_cents": 1}, …], or null to leave that as it is.
-- Fails with PAR01 if one of them is more than there's room for, see check_part. Parts on deleted expenses aren't in p_parts, and stay for when those are
-- restored. Returns null if the group doesn't have the payment, or it's deleted. For p_seen see require_seen.
create or replace function save_payment(
  p_group_id uuid,
  p_id uuid,
  p_from_member uuid,
  p_to_member uuid,
  p_amount_cents bigint,
  p_payment_date date,
  p_note text,
  p_parts jsonb,
  p_actor_name text,
  p_activity_message text,
  p_seen timestamptz default null
) returns uuid
language plpgsql
as $$
declare
  v_payment payments;
  v_id uuid;
  v_for text[];
  v_off text[];
begin
  if p_parts <> '[]' then
    perform lock_expenses(p_group_id, array(select (x ->> 'expense_id')::uuid from jsonb_array_elements(p_parts) as x));
  end if;
  if p_id is null then
    insert into payments (group_id, from_member, to_member, amount_cents, payment_date, note)
    values (p_group_id, p_from_member, p_to_member, p_amount_cents, p_payment_date, p_note)
    returning id into v_id;
  else
    select * into v_payment from payments where group_id = p_group_id and id = p_id and deleted_at is null for no key update;
    v_id := v_payment.id;
    if v_id is null then
      return null;
    end if;
    perform require_seen(p_seen, v_payment.updated_at,
                         jsonb_build_object('from_member', v_payment.from_member, 'to_member', v_payment.to_member, 'amount_cents', v_payment.amount_cents));
    -- Before the change, so that nothing is said about the ones someone just took off. If one that's in p_parts is deleted by now, check_part refuses it below.
    with named as (
      select (p ->> 'expense_id')::uuid as id from jsonb_array_elements(p_parts) as p
    ), gone as (
      delete from payment_parts x using expenses e
       where p_parts is not null and x.group_id = p_group_id and x.payment_id = v_id and e.id = x.expense_id and (e.deleted_at is null or e.id in (select id from named))
      returning e.id, e.description, e.expense_date, e.created_at
    )
    select array_agg(description order by expense_date, created_at, id) into v_off from gone where id not in (select id from named);
    update payments
       set from_member = p_from_member, to_member = p_to_member, amount_cents = p_amount_cents, payment_date = p_payment_date, note = p_note, updated_at = now()
     where id = v_id;
  end if;
  insert into payment_parts (group_id, payment_id, expense_id, amount_cents)
  select p_group_id, v_id, (x ->> 'expense_id')::uuid, (x ->> 'amount_cents')::bigint from jsonb_array_elements(p_parts) as x;

  select array_agg(e.description order by e.expense_date, e.created_at, e.id) into v_for
    from payment_parts x join expenses e on e.id = x.expense_id
   where x.group_id = p_group_id and x.payment_id = v_id and e.deleted_at is null;
  insert into activity (group_id, kind, message, actor_name, amount_cents, payment_id)
  values (p_group_id, case when p_id is null then 'payment_added' else 'payment_updated' end,
          p_activity_message || coalesce(' for ' || quoted_list(v_for), '') || coalesce(', no longer for ' || quoted_list(v_off), ''),
          p_actor_name, p_amount_cents, v_id);
  return v_id;
end;
$$;

-- How many decimals amounts in a currency have, by ISO 4217. The same as decimalsOf in src/lib/currency.ts. Only for what an expense was paid in: what a group
-- counts in is always in hundredths.
create or replace function currency_decimals(p_currency text)
returns int
language sql
immutable
as $$
  select case
    when p_currency in ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF') then 0
    when p_currency in ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') then 3
    else 2
  end;
$$;

-- What an amount in another currency comes to in the group's, in hundredths. The same rule as `convert` in src/lib/currency.ts: exact, and rounded once, half up,
-- to the smallest unit of the group's currency. For yen that's a whole one.
create or replace function converted_cents(p_amount bigint, p_currency text, p_rate numeric, p_to text)
returns numeric
language sql
immutable
as $$
  select case currency_decimals(p_to) when 0 then round(exact.cents * 0.01) * 100 else round(exact.cents) end
    from (select p_amount * p_rate * case currency_decimals(p_currency) when 0 then 100 when 3 then 0.1 else 1 end as cents) as exact;
$$;

-- Keep a group in its currency until this is saved, for a rate that leads to it. Fails if it has another one by now. Goes before every other lock but the one
-- on the group itself, as in import_splitwise.
create or replace function lock_currency(p_group_id uuid, p_currency text)
returns void
language plpgsql
as $$
begin
  perform 1 from groups where id = p_group_id and currency = p_currency for share;
  if not found then
    raise exception 'The group''s currency is not % any more', p_currency using errcode = 'RATE1';
  end if;
end;
$$;

-- An amount that was converted is what the original one comes to at the rate it was saved with, whatever saves it.
create or replace function check_original()
returns trigger
language plpgsql
as $$
declare
  v_currency text;
begin
  select currency into v_currency from groups where id = new.group_id for share;
  if new.original_currency = v_currency then
    raise exception 'An expense in the group''s currency has nothing to convert';
  end if;
  if new.amount_cents <> converted_cents(new.original_amount, new.original_currency, new.rate, v_currency) then
    raise exception 'The amount (%) is not what the original one (% %) comes to at %', new.amount_cents, new.original_amount, new.original_currency, new.rate;
  end if;
  return new;
end;
$$;

drop trigger if exists check_original on expenses;
create trigger check_original before insert or update of group_id, amount_cents, original_currency, original_amount, rate on expenses
  for each row when (new.original_currency is not null) execute function check_original();

-- Another currency for the group would make the rates of its expenses wrong, also of the deleted ones, which can be restored.
create or replace function keep_currency()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from expenses where group_id = new.id and original_currency is not null) then
    raise exception 'This group has expenses that were paid in another currency, with a rate into %. So its currency can''t be changed.', old.currency
      using errcode = 'RATE2';
  end if;
  return new;
end;
$$;

drop trigger if exists keep_currency on groups;
create trigger keep_currency before update of currency on groups
  for each row when (new.currency <> old.currency) execute function keep_currency();

-- Create or update an expense together with its payers, splits and items (and its activity entry) in one transaction.
-- Everything is scoped to p_group_id: an expense that's deleted or in another group is "not found", and splits may only
-- name members of the same group (payers and the people on items are covered by composite foreign keys).
-- p_original is for one that was paid in another currency: {"currency": "THB", "to": "INR", "amount": 100000, "rate": "2.7261", "rate_date": "2026-12-24"}, where
-- "to" is the group's currency. Then what's in p_payers, p_splits (if it's exact) and the items of p_bill has an "original_amount" too, and p_bill an
-- "original_tax_amount", "original_tip_amount" and "original_discount_amount". Without it nothing of that is kept, even if it was there before. App versions
-- that don't know about it don't send it, so it's never left standing next to amounts they changed.
-- p_bill is for one that's split by item, and has to be there for those: {"items": [{"id": "…", "name": "…", "amount_cents": 1, "member_ids": ["…"]}, …],
-- "tax_cents": 0, "tip_cents": 0, "discount_cents": 0}. Anything else has no items, also if it had some before. App versions that don't know about
-- them don't send it, so what they change never keeps items that no longer match.
-- For p_seen see require_seen.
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
  p_activity_amount_cents bigint default null,
  p_bill jsonb default null,
  p_original jsonb default null,
  p_seen timestamptz default null
) returns uuid
language plpgsql
as $$
declare
  v_expense expenses;
  v_id uuid;
  v_total bigint;
  v_tax bigint := coalesce((p_bill ->> 'tax_cents')::bigint, 0);
  v_tip bigint := coalesce((p_bill ->> 'tip_cents')::bigint, 0);
  v_discount bigint := coalesce((p_bill ->> 'discount_cents')::bigint, 0);
  v_kept uuid[];
  v_original bigint := (p_original ->> 'amount')::bigint;
  v_original_bill jsonb := case when p_original is not null then p_bill end;
begin
  if (p_split_type = 'itemized') <> (p_bill is not null) then
    raise exception 'Items have to come with an expense that''s split by item, and only with one';
  end if;
  if p_original is not null then
    perform lock_currency(p_group_id, p_original ->> 'to');
  end if;

  -- The category may have been removed while someone was filling in the form. Its other expenses went to 'general', so this
  -- one does too. The lock keeps it from being removed before this is saved.
  perform 1 from categories where group_id = p_group_id and id = p_category for key share;
  if not found then
    p_category := 'general';
  end if;

  if p_id is null then
    insert into expenses (group_id, kind, description, amount_cents, category, split_type, expense_date, notes, tax_cents, tip_cents, discount_cents,
                          original_currency, original_amount, rate, rate_date, original_tax_amount, original_tip_amount, original_discount_amount)
    values (p_group_id, p_kind, p_description, p_amount_cents, p_category, p_split_type, p_expense_date, p_notes, v_tax, v_tip, v_discount,
            p_original ->> 'currency', v_original, trim_scale((p_original ->> 'rate')::numeric), (p_original ->> 'rate_date')::date,
            (v_original_bill ->> 'original_tax_amount')::bigint, (v_original_bill ->> 'original_tip_amount')::bigint, (v_original_bill ->> 'original_discount_amount')::bigint)
    returning id into v_id;
  else
    select * into v_expense from expenses where group_id = p_group_id and id = p_id and deleted_at is null for no key update;
    perform require_seen(p_seen, v_expense.updated_at,
                         jsonb_build_object('kind', v_expense.kind, 'description', v_expense.description, 'amount_cents', v_expense.amount_cents));
    update expenses
       set kind = p_kind,
           description = p_description,
           amount_cents = p_amount_cents,
           category = p_category,
           split_type = p_split_type,
           expense_date = p_expense_date,
           notes = p_notes,
           tax_cents = v_tax,
           tip_cents = v_tip,
           discount_cents = v_discount,
           original_currency = p_original ->> 'currency',
           original_amount = v_original,
           rate = trim_scale((p_original ->> 'rate')::numeric),
           rate_date = (p_original ->> 'rate_date')::date,
           original_tax_amount = (v_original_bill ->> 'original_tax_amount')::bigint,
           original_tip_amount = (v_original_bill ->> 'original_tip_amount')::bigint,
           original_discount_amount = (v_original_bill ->> 'original_discount_amount')::bigint,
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
    -- Items that are still on it keep their ids. An id that isn't one of its own counts as a new item, so nothing of another expense can be changed.
    v_kept := array(select i.id from expense_items i, jsonb_array_elements(p_bill -> 'items') as n
                     where i.group_id = p_group_id and i.expense_id = v_id and i.id::text = n ->> 'id');
    delete from expense_items where group_id = p_group_id and expense_id = v_id and id <> all (v_kept);
    delete from expense_item_people where item_id = any (v_kept);
  end if;

  insert into expense_payers (group_id, expense_id, member_id, paid_cents, original_amount)
  select p_group_id, v_id, (p ->> 'member_id')::uuid, (p ->> 'paid_cents')::bigint, case when p_original is not null then (p ->> 'original_amount')::bigint end
    from jsonb_array_elements(p_payers) as p;

  select coalesce(sum(paid_cents), 0) into v_total from expense_payers where expense_id = v_id;
  if v_total <> p_amount_cents then
    raise exception 'Payers (%) do not add up to the total (%)', v_total, p_amount_cents;
  end if;

  insert into expense_splits (expense_id, member_id, share_cents, input_value, original_amount)
  select v_id,
         (s ->> 'member_id')::uuid,
         (s ->> 'share_cents')::bigint,
         nullif(s ->> 'input_value', '')::numeric,
         case when p_original is not null and p_split_type = 'exact' then (s ->> 'original_amount')::bigint end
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

  if p_bill is not null then
    with given as (
      select case when (n ->> 'id')::uuid = any (v_kept) then (n ->> 'id')::uuid else gen_random_uuid() end as id,
             place, n ->> 'name' as name, (n ->> 'amount_cents')::bigint as amount_cents, n -> 'member_ids' as people,
             case when p_original is not null then (n ->> 'original_amount')::bigint end as original_amount
        from jsonb_array_elements(p_bill -> 'items') with ordinality as listed (n, place)
    ), saved as (
      insert into expense_items (id, group_id, expense_id, position, name, amount_cents, original_amount)
      select id, p_group_id, v_id, place, name, amount_cents, original_amount from given
      on conflict (id) do update set position = excluded.position, name = excluded.name, amount_cents = excluded.amount_cents, original_amount = excluded.original_amount
    )
    insert into expense_item_people (group_id, item_id, member_id)
    select p_group_id, given.id, person::uuid from given, jsonb_array_elements_text(given.people) as person;

    select coalesce(sum(amount_cents), 0) + v_tax + v_tip - v_discount into v_total from expense_items where group_id = p_group_id and expense_id = v_id;
    if v_total <> p_amount_cents then
      raise exception 'Items (%) do not add up to the total (%)', v_total, p_amount_cents;
    end if;
    if exists (select 1 from expense_items i where i.group_id = p_group_id and i.expense_id = v_id
                                               and not exists (select 1 from expense_item_people where item_id = i.id)) then
      raise exception 'An item has nobody on it';
    end if;
    -- Whoever is on an item has a share too, if only of 0, and nobody else does. So looking at the shares is enough to know who's on an expense.
    if array(select distinct p.member_id from expense_item_people p join expense_items i on i.id = p.item_id where i.group_id = p_group_id and i.expense_id = v_id order by 1)
       <> array(select member_id from expense_splits where expense_id = v_id order by 1) then
      raise exception 'The splits are not between the people on the items';
    end if;
  end if;

  if p_original is not null and exists (
    -- What was entered in the other currency comes to the original amount, and each part of it was converted like that, give or take the leftover cents.
    with parts as (
      select 'payers' as list, paid_cents as cents, original_amount as original, 1 as sign from expense_payers where expense_id = v_id
      union all select 'splits', share_cents, original_amount, 1 from expense_splits where expense_id = v_id and p_split_type = 'exact'
      union all select 'bill', amount_cents, original_amount, 1 from expense_items where group_id = p_group_id and expense_id = v_id
      union all select 'bill', v_tax, (p_bill ->> 'original_tax_amount')::bigint, 1 where p_bill is not null
      union all select 'bill', v_tip, (p_bill ->> 'original_tip_amount')::bigint, 1 where p_bill is not null
      union all select 'bill', v_discount, (p_bill ->> 'original_discount_amount')::bigint, -1 where p_bill is not null
    )
    select 1 from parts group by list
    having sum(original * sign) is distinct from v_original
        or bool_or(original is null or abs(cents::numeric * v_original - original::numeric * p_amount_cents) >= 2 * v_original::numeric)
  ) then
    raise exception 'The parts in % do not fit the total or the converted parts', p_original ->> 'currency';
  end if;

  if p_activity_kind is not null then
    insert into activity (group_id, kind, message, actor_name, amount_cents, expense_id)
    values (p_group_id, p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents, v_id);
  end if;

  if p_id is not null then
    -- Someone may owe less on it now than payments were for.
    perform fit_parts(p_group_id, v_id, null, p_actor_name);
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

-- What day it is somewhere, or null if the time zone isn't known. An update of Postgres can drop a name that was fine before, and then one
-- schedule mustn't break everything that looks at it.
create or replace function local_date(p_time_zone text, p_now timestamptz)
returns date
language plpgsql
stable
as $$
begin
  return (p_now at time zone p_time_zone)::date;
exception when invalid_parameter_value then
  return null;
end;
$$;

-- The number of the first occurrence on a date or after it.
create or replace function next_occurrence(p_start date, p_frequency text, p_date date)
returns int
language sql
immutable
as $$
  -- The last one that can be before it, or the first of all.
  select n + (occurrence_date(p_start, p_frequency, n) < p_date)::int
    from (select greatest(0, case p_frequency
                               when 'weekly' then (p_date - p_start) / 7
                               when 'fortnightly' then (p_date - p_start) / 14
                               when 'monthly' then (extract(year from p_date) - extract(year from p_start)) * 12 + extract(month from p_date) - extract(month from p_start)
                               when 'yearly' then extract(year from p_date) - extract(year from p_start) end)::int as n) as before;
$$;

-- Whether an occurrence should be there by now. A day starts at midnight in the schedule's own time zone. Never if that isn't known.
create or replace function schedule_is_due(p_schedule schedules, p_now timestamptz)
returns boolean
language sql
stable
as $$
  select p_schedule.stopped_at is null
     and coalesce(p_schedule.next_date <= local_date(p_schedule.time_zone, p_now), false)
     and (p_schedule.end_date is null or p_schedule.next_date <= p_schedule.end_date);
$$;

-- Whether a group has any. The API can read this like a column of groups.
create or replace function has_due_expenses(p_group groups)
returns boolean
language sql
stable
as $$
  select exists (select 1 from schedules s where s.group_id = p_group.id and schedule_is_due(s, now()));
$$;

-- All groups that have any, for the daily run.
create or replace function groups_with_due_expenses()
returns uuid[]
language sql
stable
as $$
  -- The first condition is for the index: nowhere is it more than 14 hours later than UTC.
  select coalesce(array_agg(distinct s.group_id), '{}') from schedules s
   where s.stopped_at is null and s.next_date <= ((now() + interval '14 hours') at time zone 'UTC')::date and schedule_is_due(s, now());
$$;

-- Someone's net balance in a group: paid - shares, the other way round for income, + payments sent - payments received. Positive means they
-- get money back. Deleted expenses and payments don't count.
create or replace function member_net(p_group_id uuid, p_member_id uuid)
returns bigint
language sql
stable
as $$
  select ( (select coalesce(sum(expense_sign(e.kind) * p.paid_cents), 0) from expense_payers p join expenses e on e.id = p.expense_id where p.group_id = p_group_id and p.member_id = p_member_id and e.deleted_at is null)
         - (select coalesce(sum(expense_sign(e.kind) * s.share_cents), 0) from expense_splits s join expenses e on e.id = s.expense_id where s.member_id = p_member_id and e.deleted_at is null)
         + (select coalesce(sum(p.amount_cents), 0) from payments p where p.group_id = p_group_id and p.from_member = p_member_id and p.deleted_at is null)
         - (select coalesce(sum(p.amount_cents), 0) from payments p where p.group_id = p_group_id and p.to_member = p_member_id and p.deleted_at is null)
         )::bigint;
$$;

-- Groups an account is an active member of, with that member's net balance in each. With has_due, there are expenses to create first, see create_due_expenses.
create or replace function my_groups(p_auth_user_id uuid)
returns table (id uuid, name text, currency text, member_count bigint, net_cents bigint, has_due boolean)
language sql
stable
as $$
  select g.id,
         g.name,
         g.currency,
         (select count(*) from members o where o.group_id = g.id and not o.archived),
         member_net(g.id, m.id),
         has_due_expenses(g)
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

-- Remove a category and move its expenses to 'general', and the ones that repeat, in one transaction. Deleted ones move too, so that
-- they can still be restored. Returns how many expenses moved, not counting those.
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
  update schedules set category = 'general' where group_id = p_group_id and category = p_id;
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
  if p_payment_id is not null and not p_deleted then
    -- Its parts count again, and while it was deleted other payments may have been for the same. Which parts it has doesn't change until it's restored.
    perform lock_expenses(p_group_id, array(select expense_id from payment_parts where group_id = p_group_id and payment_id = p_payment_id));
  end if;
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
  if not p_deleted then
    perform fit_parts(p_group_id, p_expense_id, p_payment_id, p_actor_name);
  end if;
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

-- What's on the bill of an expense, for when someone opens it: its items in order, who's on each, and the tax, tip and discount. updated_at says which version
-- of the expense it belongs to. Only if it was paid in another currency there's an `original`: the same bill as it was entered. Null if the group doesn't have
-- the expense, or it's deleted. One value, as for comment_counts.
create or replace function expense_bill(p_group_id uuid, p_expense_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
           'updated_at', e.updated_at, 'tax_cents', e.tax_cents, 'tip_cents', e.tip_cents, 'discount_cents', e.discount_cents, 'items', i.items)
         || case when e.original_tax_amount is null then '{}' else jsonb_build_object('original', jsonb_build_object(
              'tax_cents', e.original_tax_amount, 'tip_cents', e.original_tip_amount, 'discount_cents', e.original_discount_amount, 'items', i.originals)) end
    from expenses e
    cross join lateral (
      select coalesce(jsonb_agg(item || jsonb_build_object('amount_cents', amount_cents) order by position), '[]') as items,
             jsonb_agg(item || jsonb_build_object('amount_cents', original_amount) order by position) as originals
        from (select position, amount_cents, original_amount, jsonb_build_object(
                       'id', id, 'name', name,
                       'member_ids', (select coalesce(jsonb_agg(p.member_id order by p.member_id), '[]') from expense_item_people p where p.item_id = expense_items.id)) as item
                from expense_items where group_id = p_group_id and expense_id = e.id) as listed) as i
   where e.group_id = p_group_id and e.id = p_expense_id and e.deleted_at is null;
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

-- Everyone in a group who is on an expense or payment, or on an expense that repeats, or has commented on one. Deleted ones count:
-- restoring them needs the people on them.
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
          union select member_id from comments where group_id = p_group_id
          union select member_id from schedule_payers where group_id = p_group_id
          union select member_id from schedule_splits where group_id = p_group_id) as involved;
$$;

-- Why no expenses can be made from a schedule at the moment, or null if they can. It's paused for as long as that's so: someone else
-- would have to pay the part of whoever left, and nobody agreed on that.
create or replace function schedule_problem(p_id uuid)
returns text
language sql
stable
as $$
  select case
           when gone.names is not null then gone.names || case gone.n when 1 then ' is' else ' are' end || ' no longer in the group'
           when s.amount_cents is distinct from (select sum(paid_cents) from schedule_payers where schedule_id = s.id)
             or s.amount_cents is distinct from (select sum(share_cents) from schedule_splits where schedule_id = s.id)
             then 'its payers or its split no longer add up to the amount'
           when local_date(s.time_zone, now()) is null then 'its time zone “' || s.time_zone || '” isn''t known any more'
         end
    from schedules s,
         lateral (select string_agg(m.name, ' and ' order by m.name) as names, count(*) as n
                    from members m
                   where m.group_id = s.group_id and m.archived
                     and m.id in (select member_id from schedule_payers where schedule_id = s.id
                                  union select member_id from schedule_splits where schedule_id = s.id)) as gone
   where s.id = p_id;
$$;

-- How many occurrences of a schedule should be there by now but aren't, and since when.
create or replace function missing_occurrences(p_schedule schedules, out p_count int, out p_since date)
language sql
stable
as $$
  select count(*)::int, min(due.d)
    from (select occurrence_date(p_schedule.start_date, p_schedule.frequency, n) as d
            from generate_series(p_schedule.next_number,
                                 next_occurrence(p_schedule.start_date, p_schedule.frequency,
                                                 least(local_date(p_schedule.time_zone, now()), p_schedule.end_date) + 1) - 1) as n) as due
   where not exists (select 1 from expenses e where e.schedule_id = p_schedule.id and e.occurrence_date = due.d);
$$;

-- Stop a change to a schedule that would lose occurrences which should be there by now. Not while it's paused: those are left
-- out anyway. With p_skipped that has to have happened too, for when it's about to go on.
create or replace function require_created(p_schedule schedules, p_skipped boolean default false)
returns void
language plpgsql
stable
as $$
begin
  if schedule_is_due(p_schedule, now()) and (p_skipped or schedule_problem(p_schedule.id) is null) then
    raise exception 'Some occurrences of “%” still have to be created', p_schedule.description
      using errcode = 'DUE01', detail = (select row_to_json(m) from missing_occurrences(p_schedule) as m);
  end if;
end;
$$;

-- Create the expenses that are due in a group, each together with its activity entry. Several calls at once wait for each other here, so
-- that each occurrence is only created once; that's also what the unique key on expenses is for. At most 60 at a time: with `more` there
-- are others, and the next call goes on from there. `created` has the new ids, and `failed` the error for each schedule that had one, with its code: it
-- keeps its occurrences for later, and the other schedules go on. While a schedule is paused its occurrences are skipped, so that they don't all come at once later.
create or replace function create_due_expenses(p_group_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
as $$
declare
  v_schedule schedules;
  v_problem text;
  v_first date;
  v_skipped int;
  v_id uuid;
  v_done int := 0;
  v_done_before int;
  v_created uuid[] := '{}';
  v_created_before uuid[];
  v_failed jsonb := '{}';
begin
  -- Categories, then schedules, then expenses: every function locks them in this order, so that none of them wait for each other for good.
  perform 1 from categories where group_id = p_group_id order by id for key share;
  for v_schedule in
    select * from schedules s where s.group_id = p_group_id and schedule_is_due(s, p_now) order by s.id for update
  loop
    v_done_before := v_done;
    v_created_before := v_created;
    begin
      v_problem := schedule_problem(v_schedule.id);
      v_first := v_schedule.next_date;
      v_skipped := 0;
      while schedule_is_due(v_schedule, p_now) and v_done < 60 loop
        if v_problem is not null then
          v_skipped := v_skipped + 1;
        else
          v_done := v_done + 1;
          -- It can be there if someone changed the schedule to a date it already had.
          if not exists (select 1 from expenses where schedule_id = v_schedule.id and occurrence_date = v_schedule.next_date) then
            v_id := save_expense(
              p_group_id, null, v_schedule.kind, v_schedule.description, v_schedule.amount_cents,
              (select jsonb_agg(jsonb_build_object('member_id', member_id, 'paid_cents', paid_cents)) from schedule_payers where schedule_id = v_schedule.id),
              v_schedule.category, v_schedule.split_type, v_schedule.next_date, v_schedule.notes,
              (select jsonb_agg(jsonb_build_object('member_id', member_id, 'share_cents', share_cents, 'input_value', input_value)) from schedule_splits where schedule_id = v_schedule.id),
              'expense_repeated',
              'Added ' || case v_schedule.kind when 'income' then 'money back ' else '' end || '“' || v_schedule.description || '” — '
                || to_char(v_schedule.amount_cents / 100.0, 'FM999,999,999,999,990.00') || ' ' || (select currency from groups where id = p_group_id)
                || ', which repeats every ' || case v_schedule.frequency when 'weekly' then 'week' when 'fortnightly' then '2 weeks' when 'monthly' then 'month' else 'year' end,
              null, v_schedule.amount_cents);
            update expenses set schedule_id = v_schedule.id, occurrence_date = v_schedule.next_date where id = v_id;
            v_created := v_created || v_id;
          end if;
        end if;
        update schedules set next_number = next_number + 1 where id = v_schedule.id returning * into v_schedule;
      end loop;
      if v_skipped > 0 then
        insert into activity (group_id, kind, message)
        values (p_group_id, 'schedule_skipped',
                'Skipped “' || v_schedule.description || '” ' || case v_skipped when 1 then 'on ' || to_char(v_first, 'FMDD Mon YYYY') else v_skipped || ' times' end
                  || ', because ' || v_problem);
      end if;
    exception when others then
      -- The database has undone what this call did for this one.
      v_done := v_done_before;
      v_created := v_created_before;
      v_failed := v_failed || jsonb_build_object(v_schedule.id, jsonb_build_object('code', sqlstate, 'message', sqlerrm));
    end;
  end loop;
  return jsonb_build_object('created', to_jsonb(v_created), 'failed', v_failed, 'more', exists (
    select 1 from schedules s where s.group_id = p_group_id and schedule_is_due(s, p_now) and not v_failed ? s.id::text));
end;
$$;

-- Create a schedule, or change it for the occurrences still to come, together with its activity entry. Returns null if the group doesn't
-- have it, or it's stopped. p_date is the first occurrence, or the next one when changing it; null leaves the dates as they are. When
-- changing it, p_time_zone is only for one whose own isn't known any more. For p_seen see require_seen.
create or replace function save_schedule(
  p_group_id uuid,
  p_id uuid,
  p_kind text,
  p_description text,
  p_amount_cents bigint,
  p_payers jsonb,
  p_category text,
  p_split_type text,
  p_notes text,
  p_splits jsonb,
  p_frequency text,
  p_date date,
  p_end_date date,
  p_time_zone text,
  p_actor_name text,
  p_activity_message text,
  p_seen timestamptz default null
) returns uuid
language plpgsql
as $$
declare
  v_schedule schedules;
begin
  -- As in save_expense.
  perform 1 from categories where group_id = p_group_id and id = p_category for key share;
  if not found then
    p_category := 'general';
  end if;

  if p_id is null then
    -- Fails if Postgres doesn't know the time zone.
    perform now() at time zone p_time_zone;
    insert into schedules (group_id, kind, description, amount_cents, category, split_type, notes, frequency, start_date, end_date, time_zone)
    values (p_group_id, p_kind, p_description, p_amount_cents, p_category, p_split_type, p_notes, p_frequency, p_date, p_end_date, p_time_zone)
    returning * into v_schedule;
  else
    select * into v_schedule from schedules where group_id = p_group_id and id = p_id and stopped_at is null for update;
    if v_schedule.id is null then
      return null;
    end if;
    perform require_seen(p_seen, v_schedule.updated_at,
                         jsonb_build_object('kind', v_schedule.kind, 'description', v_schedule.description, 'amount_cents', v_schedule.amount_cents));
    perform require_created(v_schedule);
    update schedules
       set kind = p_kind,
           description = p_description,
           amount_cents = p_amount_cents,
           category = p_category,
           split_type = p_split_type,
           notes = p_notes,
           end_date = p_end_date,
           time_zone = case when local_date(time_zone, now()) is null and local_date(p_time_zone, now()) is not null then p_time_zone else time_zone end,
           -- Only with another date or frequency does it start anew. Otherwise what's on the 31st would stay on the 28th after February.
           start_date = case when p_date is null and p_frequency = frequency then start_date else coalesce(p_date, next_date) end,
           next_number = case when p_date is null and p_frequency = frequency then next_number else 0 end,
           frequency = p_frequency,
           updated_at = now()
     where id = p_id;
    -- It's about what's still to come, also if it had ended a while ago.
    update schedules set next_number = greatest(next_number, next_occurrence(start_date, frequency, local_date(time_zone, now()))) where id = p_id;
    delete from schedule_payers where schedule_id = p_id;
    delete from schedule_splits where schedule_id = p_id;
  end if;

  insert into schedule_payers (group_id, schedule_id, member_id, paid_cents)
  select p_group_id, v_schedule.id, (p ->> 'member_id')::uuid, (p ->> 'paid_cents')::bigint
    from jsonb_array_elements(p_payers) as p;
  insert into schedule_splits (group_id, schedule_id, member_id, share_cents, input_value)
  select p_group_id, v_schedule.id, (s ->> 'member_id')::uuid, (s ->> 'share_cents')::bigint, nullif(s ->> 'input_value', '')::numeric
    from jsonb_array_elements(p_splits) as s;
  if p_amount_cents is distinct from (select sum(paid_cents) from schedule_payers where schedule_id = v_schedule.id)
     or p_amount_cents is distinct from (select sum(share_cents) from schedule_splits where schedule_id = v_schedule.id) then
    raise exception 'Payers or splits do not add up to the total (%)', p_amount_cents;
  end if;

  insert into activity (group_id, kind, message, actor_name, amount_cents)
  values (p_group_id, case when p_id is null then 'schedule_added' else 'schedule_updated' end, p_activity_message, p_actor_name, p_amount_cents);
  return v_schedule.id;
end;
$$;

-- Stop a schedule for good, together with its activity entry. The expenses made from it stay. Returns false if the group doesn't have it,
-- or it's already stopped. What's due has to be created first, unless p_give_up says to leave it out because that doesn't work. Then the
-- activity entry says what's missing.
create or replace function stop_schedule(p_group_id uuid, p_id uuid, p_actor_name text, p_give_up boolean default false)
returns boolean
language plpgsql
as $$
declare
  v_schedule schedules;
  v_count int := 0;
  v_since date;
begin
  select * into v_schedule from schedules where group_id = p_group_id and id = p_id and stopped_at is null for update;
  if v_schedule.id is null then
    return false;
  end if;
  if not p_give_up then
    perform require_created(v_schedule);
  elsif schedule_is_due(v_schedule, now()) and schedule_problem(p_id) is null then
    select p_count, p_since into v_count, v_since from missing_occurrences(v_schedule);
  end if;
  update schedules set stopped_at = now() where id = p_id;
  -- Not needed any more, and they'd keep people from being deleted.
  delete from schedule_payers where schedule_id = p_id;
  delete from schedule_splits where schedule_id = p_id;
  insert into activity (group_id, kind, message, actor_name)
  values (p_group_id, 'schedule_stopped', 'Stopped repeating “' || v_schedule.description || '”'
            || case v_count when 0 then ''
                            when 1 then ', although the expense of ' || to_char(v_since, 'FMDD Mon YYYY') || ' couldn''t be added'
                            else ', although ' || v_count || ' expenses since ' || to_char(v_since, 'FMDD Mon YYYY') || ' couldn''t be added' end,
          p_actor_name);
  return true;
end;
$$;

-- Archive someone, or bring them back. Returns false, and changes nothing, if they'd be archived without being settled up. Either way it
-- changes which schedules are paused, so what's due from the ones they're on has to be created before, or skipped if they were paused.
create or replace function set_archived(p_group_id uuid, p_id uuid, p_archived boolean)
returns boolean
language plpgsql
as $$
declare
  v_schedule schedules;
begin
  for v_schedule in
    select * from schedules s
     where s.group_id = p_group_id and s.stopped_at is null
       and s.id in (select schedule_id from schedule_payers where group_id = p_group_id and member_id = p_id
                    union select schedule_id from schedule_splits where group_id = p_group_id and member_id = p_id)
     order by s.id for update
  loop
    perform require_created(v_schedule, not p_archived);
  end loop;
  if p_archived and member_net(p_group_id, p_id) <> 0 then
    return false;
  end if;
  update members set archived = p_archived where group_id = p_group_id and id = p_id;
  return true;
end;
$$;

-- The schedules of a group that aren't stopped, the next one first. One value, as for comment_counts.
create or replace function list_schedules(p_group_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'kind', s.kind, 'description', s.description, 'amount_cents', s.amount_cents, 'category', s.category,
           'split_type', s.split_type, 'notes', s.notes, 'frequency', s.frequency, 'next_date', s.next_date, 'end_date', s.end_date, 'updated_at', s.updated_at,
           'ended', coalesce(s.next_date > s.end_date, false), 'problem', schedule_problem(s.id),
           'payers', (select coalesce(jsonb_agg(jsonb_build_object('member_id', member_id, 'paid_cents', paid_cents) order by paid_cents desc, member_id), '[]')
                        from schedule_payers where schedule_id = s.id),
           'splits', (select coalesce(jsonb_agg(jsonb_build_object('member_id', member_id, 'share_cents', share_cents, 'input_value', input_value)), '[]')
                        from schedule_splits where schedule_id = s.id)
         ) order by coalesce(s.next_date > s.end_date, false), s.next_date, s.created_at, s.id), '[]')
    from schedules s
   where s.group_id = p_group_id and s.stopped_at is null;
$$;

-- The rows a group has imported from Splitwise, by key: the expense or payment each became, and whether that's deleted.
create or replace function imported_rows(p_group_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_object_agg(r.row_key, jsonb_build_object('id', coalesce(r.expense_id, r.payment_id), 'deleted', coalesce(e.deleted_at, p.deleted_at) is not null)), '{}')
    from splitwise_rows r
    left join expenses e on e.id = r.expense_id
    left join payments p on p.id = r.payment_id
   where r.group_id = p_group_id;
$$;

-- Import rows from Splitwise: all that the group doesn't have yet, or none of them if anything is wrong. p_people are the ones to add to the
-- group, who are only added if they're on one of those rows. Returns how many expenses and payments it added, or null if the group
-- has another currency than p_currency by now.
create or replace function import_splitwise(p_group_id uuid, p_currency text, p_people jsonb, p_rows jsonb, p_actor_name text)
returns jsonb
language plpgsql
as $$
declare
  v_rows jsonb;
  v_expenses int;
  v_payments int;
  v_people text;
begin
  -- One import at a time: the next one then sees the rows of this one. Saving an expense doesn't have to wait for it.
  perform 1 from groups where id = p_group_id and currency = p_currency for no key update;
  if not found then
    return null;
  end if;
  perform 1 from categories where group_id = p_group_id order by id for key share;

  -- What's new, each with the id it gets and a category the group has.
  select coalesce(jsonb_agg(r || jsonb_build_object(
           'id', gen_random_uuid(),
           'category', coalesce((select c.id from categories c where c.group_id = p_group_id and c.id = r ->> 'category'), 'general'))), '[]')
    into v_rows
    from jsonb_array_elements(p_rows) as r
   where not exists (select 1 from splitwise_rows s where s.group_id = p_group_id and s.row_key = r ->> 'key');
  if v_rows = '[]' then
    return jsonb_build_object('expenses', 0, 'payments', 0);
  end if;

  with added as (
    insert into members (id, group_id, name, color)
    select p.id, p_group_id, p.name, p.color
      from jsonb_to_recordset(p_people) as p (id uuid, name text, color text)
     where p.id in (select (x ->> 'member_id')::uuid from jsonb_array_elements(v_rows) as r, jsonb_array_elements((r -> 'payers') || (r -> 'splits')) as x)
    returning name
  )
  select string_agg(name, ', ' order by name) into v_people from added;

  insert into expenses (id, group_id, kind, description, amount_cents, category, split_type, expense_date, notes)
  select (r ->> 'id')::uuid, p_group_id, r ->> 'type', r ->> 'description', (r ->> 'cents')::bigint, r ->> 'category', 'exact', (r ->> 'date')::date, r ->> 'notes'
    from jsonb_array_elements(v_rows) as r where r ->> 'type' <> 'payment';
  get diagnostics v_expenses = row_count;
  insert into expense_payers (group_id, expense_id, member_id, paid_cents)
  select p_group_id, (r ->> 'id')::uuid, (p ->> 'member_id')::uuid, (p ->> 'cents')::bigint
    from jsonb_array_elements(v_rows) as r, jsonb_array_elements(r -> 'payers') as p where r ->> 'type' <> 'payment';
  insert into expense_splits (expense_id, member_id, share_cents, input_value)
  select (r ->> 'id')::uuid, (s ->> 'member_id')::uuid, (s ->> 'cents')::bigint, (s ->> 'cents')::numeric / 100
    from jsonb_array_elements(v_rows) as r, jsonb_array_elements(r -> 'splits') as s where r ->> 'type' <> 'payment';
  insert into payments (id, group_id, from_member, to_member, amount_cents, payment_date, note)
  select (r ->> 'id')::uuid, p_group_id, (r -> 'payers' -> 0 ->> 'member_id')::uuid, (r -> 'splits' -> 0 ->> 'member_id')::uuid,
         (r ->> 'cents')::bigint, (r ->> 'date')::date, r ->> 'description'
    from jsonb_array_elements(v_rows) as r where r ->> 'type' = 'payment';
  get diagnostics v_payments = row_count;

  -- As in save_expense.
  if exists (
    select 1 from jsonb_array_elements(v_rows) as r, jsonb_array_elements(r -> 'splits') as s
     where not exists (select 1 from members m where m.group_id = p_group_id and m.id = (s ->> 'member_id')::uuid)
  ) then
    raise exception 'Splits include someone from outside the group';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_rows) as r
     where (r ->> 'cents')::numeric is distinct from (select sum((p ->> 'cents')::numeric) from jsonb_array_elements(r -> 'payers') as p)
        or (r ->> 'cents')::numeric is distinct from (select sum((s ->> 'cents')::numeric) from jsonb_array_elements(r -> 'splits') as s)
  ) then
    raise exception 'Payers or splits do not add up to the total';
  end if;

  -- Fails if a row is there twice.
  insert into splitwise_rows (group_id, row_key, expense_id, payment_id)
  select p_group_id, r ->> 'key', case when r ->> 'type' <> 'payment' then (r ->> 'id')::uuid end, case when r ->> 'type' = 'payment' then (r ->> 'id')::uuid end
    from jsonb_array_elements(v_rows) as r;

  insert into activity (group_id, kind, message, actor_name)
  values (p_group_id, 'splitwise_imported',
          'Imported ' || v_expenses || case v_expenses when 1 then ' expense' else ' expenses' end || ' and '
            || v_payments || case v_payments when 1 then ' payment' else ' payments' end || ' from Splitwise'
            || coalesce(', and added ' || v_people || ' to the group', ''),
          p_actor_name);
  return jsonb_build_object('expenses', v_expenses, 'payments', v_payments);
end;
$$;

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

-- Count a lookup before it's sent, if the account and everyone together have some left today. Returns 'ok', or which of the two limits is reached: 'account' or
-- 'total'. The app says what they are. Like claim_scan.
create or replace function claim_rate(p_user_id uuid, p_per_account int, p_in_total int)
returns text
language plpgsql
as $$
declare
  v_today date := (now() at time zone 'UTC')::date;
begin
  -- One at a time, so that several at once can't all take the last one.
  perform pg_advisory_xact_lock(hashtextextended('rate_lookups', 0));
  if (select count from rate_lookups where day = v_today and user_id = p_user_id) >= p_per_account then return 'account'; end if;
  if (select sum(count) from rate_lookups where day = v_today) >= p_in_total then return 'total'; end if;
  delete from rate_lookups where day < v_today;
  insert into rate_lookups as r (day, user_id, count) values (v_today, p_user_id, 1)
  on conflict (day, user_id) do update set count = r.count + 1;
  return 'ok';
end;
$$;

-- Links for picking what someone had. Everything here takes its locks in this order, and what changes an expense or a person already does: the expense, the
-- person, the link, the picks. So an expense can't change while picks are being saved, and these don't end up waiting for each other.

-- Lock whoever has a pick on an expense or made its link. For whatever takes those along, once it has the expense and before it touches them.
create or replace function lock_pickers(p_group_id uuid, p_expense_id uuid)
returns void
language plpgsql
as $$
begin
  perform 1 from members
    where group_id = p_group_id
      and (id in (select member_id from picks where group_id = p_group_id and expense_id = p_expense_id)
           or id in (select made_by from pick_links where group_id = p_group_id and expense_id = p_expense_id))
    order by id for key share;
end;
$$;

-- Changing an expense can take picks along, and only then needs the people who are on it.
create or replace function lock_pickers_first()
returns trigger
language plpgsql
as $$
begin
  perform lock_pickers(new.group_id, new.id);
  return new;
end;
$$;

drop trigger if exists lock_pickers_first on expenses;
create trigger lock_pickers_first before update on expenses
  for each row execute function lock_pickers_first();

-- With another name and another amount it's most likely another item, so nobody picked that one. With only one of them changed it was corrected. If it was paid
-- in another currency, the amount is the one on the bill: another rate changes what all of them come to.
create or replace function drop_item_picks()
returns trigger
language plpgsql
as $$
begin
  delete from picks where group_id = new.group_id and item_id = new.id;
  return null;
end;
$$;

drop trigger if exists drop_item_picks on expense_items;
create trigger drop_item_picks after update on expense_items
  for each row when (new.name <> old.name and coalesce(new.original_amount, new.amount_cents) <> coalesce(old.original_amount, old.amount_cents))
  execute function drop_item_picks();

-- A link ends with what it's about, whatever changes that.
create or replace function end_pick_link()
returns trigger
language plpgsql
as $$
begin
  delete from pick_links where group_id = new.group_id and expense_id = new.id;
  return null;
end;
$$;

drop trigger if exists end_pick_link on expenses;
create trigger end_pick_link after update on expenses
  for each row when (new.deleted_at is not null or new.split_type <> 'itemized') execute function end_pick_link();

-- What people with a link see of an expense, or null if it's deleted or not split by item. Not who's on the items now. Only if it was paid in another
-- currency there's an `original`: the amounts as they're printed, those of the items by their ids.
create or replace function shared_bill(p_group_id uuid, p_expense_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
           'description', e.description, 'expense_date', e.expense_date, 'currency', g.currency,
           'tax_cents', e.tax_cents, 'tip_cents', e.tip_cents, 'discount_cents', e.discount_cents,
           'items', (select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'amount_cents', i.amount_cents) order by i.position)
                       from expense_items i where i.group_id = p_group_id and i.expense_id = e.id))
         || case when e.original_currency is null then '{}' else jsonb_build_object('original', jsonb_build_object(
              'currency', e.original_currency, 'amount', e.original_amount,
              'tax_cents', e.original_tax_amount, 'tip_cents', e.original_tip_amount, 'discount_cents', e.original_discount_amount,
              'items', (select jsonb_object_agg(i.id, i.original_amount) from expense_items i where i.group_id = p_group_id and i.expense_id = e.id))) end
    from expenses e join groups g on g.id = e.group_id
   where e.group_id = p_group_id and e.id = p_expense_id and e.deleted_at is null and e.split_type = 'itemized';
$$;

-- Which items everyone picked, by member id. Without people who left the group since.
create or replace function picks_by_person(p_group_id uuid, p_expense_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_object_agg(member_id, items), '{}')
    from (select p.member_id, jsonb_agg(p.item_id order by p.item_id) as items
            from picks p join members m on m.id = p.member_id and not m.archived
           where p.group_id = p_group_id and p.expense_id = p_expense_id group by p.member_id) as picked;
$$;

-- Everything a link shows, or null if it doesn't work, for whatever reason. `version` changes with anything on the bill. A function rather than a table
-- filter so the token never shows up in API request logs, as for group_by_invite.
create or replace function open_pick_link(p_token text)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
           'group_name', g.name, 'expires_at', l.expires_at, 'bill', s.bill, 'version', md5(s.bill::text),
           'people', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'color', m.color) order by m.created_at, m.id), '[]')
                        from members m where m.group_id = l.group_id and not m.archived),
           'picks', picks_by_person(l.group_id, l.expense_id))
    from pick_links l
    join groups g on g.id = l.group_id
    cross join lateral (select shared_bill(l.group_id, l.expense_id) as bill) as s
   where l.token = p_token and l.expires_at > now() and s.bill is not null;
$$;

-- Replace what one person picked. p_version is the bill the choice was made on, and p_seen what they had picked by then. Returns null if the link doesn't
-- work, and otherwise what the link shows now and a result: 'saved', or why nothing was saved: 'changed' if it's another bill by now, or they left the group,
-- 'taken' if someone else picked something else for them meanwhile, and 'busy' after 30 tries in a minute. With 'first', someone has to be told.
create or replace function save_picks(p_token text, p_member_id uuid, p_item_ids uuid[], p_version text, p_seen uuid[])
returns jsonb
language plpgsql
as $$
declare
  v_link pick_links;
  v_there boolean;
  v_view jsonb;
  v_result text := 'saved';
  v_recent boolean;
  v_stored uuid[];
  v_first boolean;
begin
  select * into v_link from pick_links where token = p_token and expires_at > now();
  if not found then
    return null;
  end if;
  perform 1 from expenses where group_id = v_link.group_id and id = v_link.expense_id for share;
  perform 1 from members where group_id = v_link.group_id and id = p_member_id and not archived for key share;
  v_there := found;
  -- Again, because it may have ended while this waited.
  select * into v_link from pick_links where token = p_token and expires_at > now() for update;
  v_view := open_pick_link(p_token);
  if v_link.token is null or v_view is null then
    return null;
  end if;

  v_stored := array(select item_id from picks where group_id = v_link.group_id and expense_id = v_link.expense_id and member_id = p_member_id order by 1);
  v_recent := v_link.counted_since > now() - interval '1 minute';
  if v_recent and v_link.saves >= 30 then
    return jsonb_build_object('result', 'busy', 'view', v_view);
  end if;

  if not v_there or v_view ->> 'version' is distinct from p_version
     or exists (select 1 from unnest(p_item_ids) as x (id)
                 where not exists (select 1 from expense_items i where i.group_id = v_link.group_id and i.expense_id = v_link.expense_id and i.id = x.id)) then
    v_result := 'changed';
  -- What's there already may have come from the same page, if the answer got lost. Saving that again is fine.
  elsif v_stored <> array(select distinct id from unnest(p_seen) as x (id) order by 1)
        and v_stored <> array(select distinct id from unnest(p_item_ids) as x (id) order by 1) then
    v_result := 'taken';
  end if;
  v_first := v_result = 'saved' and not v_link.told and cardinality(p_item_ids) > 0;
  -- Only once: a second update would also lock whoever made the link, after the link, and could end in a deadlock with deleting them.
  update pick_links
     set saves = case when v_recent then saves + 1 else 1 end, counted_since = case when v_recent then counted_since else now() end, told = told or v_first
   where token = p_token;

  if v_result = 'saved' then
    delete from picks where group_id = v_link.group_id and expense_id = v_link.expense_id and member_id = p_member_id and item_id <> all (p_item_ids);
    insert into picks (group_id, expense_id, item_id, member_id)
    select v_link.group_id, v_link.expense_id, id, p_member_id from unnest(p_item_ids) as x (id)
    on conflict do nothing;
  end if;
  return jsonb_build_object('result', v_result, 'view', open_pick_link(p_token), 'first', v_first,
                            'group_id', v_link.group_id, 'expense_id', v_link.expense_id, 'made_by', v_link.made_by);
end;
$$;

-- The link of an expense and what was picked through it, for someone in the group. Null if there's none. Also once it has expired, because the picks can
-- still be used. updated_at says which version of the expense the items belong to.
create or replace function expense_picks(p_group_id uuid, p_expense_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object('token', l.token, 'expires_at', l.expires_at, 'expired', l.expires_at <= now(), 'updated_at', e.updated_at,
                            'picks', p.picks, 'picks_version', md5(p.picks::text))
    from pick_links l
    join expenses e on e.group_id = l.group_id and e.id = l.expense_id
    cross join lateral (select picks_by_person(l.group_id, l.expense_id) as picks) as p
   where l.group_id = p_group_id and l.expense_id = p_expense_id;
$$;

-- Make a link for an expense, with its activity entry. If it has one that works, that stays, unless it's to be replaced: then the old one stops working, and
-- what was picked is kept. Returns false if the group doesn't have the expense, or it's deleted or not split by item.
create or replace function make_pick_link(p_group_id uuid, p_expense_id uuid, p_member_id uuid, p_actor_name text, p_replace boolean)
returns boolean
language plpgsql
as $$
declare
  v_description text;
  v_old pick_links;
begin
  select description into v_description from expenses
   where group_id = p_group_id and id = p_expense_id and deleted_at is null and split_type = 'itemized' for no key update;
  if v_description is null then
    return false;
  end if;
  perform 1 from members where group_id = p_group_id and id = p_member_id for key share;
  select * into v_old from pick_links where group_id = p_group_id and expense_id = p_expense_id for update;
  if v_old.expires_at > now() and not p_replace then
    return true;
  end if;
  insert into pick_links (group_id, expense_id, made_by) values (p_group_id, p_expense_id, p_member_id)
  on conflict (group_id, expense_id) do update set token = excluded.token, made_by = excluded.made_by, expires_at = excluded.expires_at;
  insert into activity (group_id, kind, message, actor_name, expense_id)
  values (p_group_id, 'picks_link_made', case when v_old.token is null then 'Made' else 'Replaced' end || ' the link to pick items of “' || v_description || '”', p_actor_name, p_expense_id);
  return true;
end;
$$;

-- Turn a link off, with its activity entry. What was picked goes too. Returns false if there's none.
create or replace function remove_pick_link(p_group_id uuid, p_expense_id uuid, p_actor_name text)
returns boolean
language plpgsql
as $$
declare
  v_description text;
begin
  select description into v_description from expenses where group_id = p_group_id and id = p_expense_id for no key update;
  perform lock_pickers(p_group_id, p_expense_id);
  delete from pick_links where group_id = p_group_id and expense_id = p_expense_id;
  if not found then
    return false;
  end if;
  insert into activity (group_id, kind, message, actor_name, expense_id)
  values (p_group_id, 'picks_link_removed', 'Turned off the link to pick items of “' || v_description || '”', p_actor_name, p_expense_id);
  return true;
end;
$$;

-- Add an expense that has an id from the device it was entered on. If the group has one with that id, nothing is saved, also if that one was changed or deleted
-- since. Returns {"id": "…", "added": true}, or for one that was there "added": false, whether it was sent with the same contents, whether it's deleted now, and
-- its updated_at.
-- p_currency is what the group counted in when it was entered: amounts in another one would mean something else. The other parameters are the ones of
-- save_expense, which does the saving.
create or replace function add_expense(
  p_sent_id uuid,
  p_sent_contents text,
  p_currency text,
  p_group_id uuid,
  p_kind text,
  p_description text,
  p_amount_cents bigint,
  p_payers jsonb,
  p_category text,
  p_split_type text,
  p_expense_date date,
  p_notes text,
  p_splits jsonb,
  p_activity_kind text,
  p_activity_message text,
  p_actor_name text,
  p_activity_amount_cents bigint,
  p_bill jsonb,
  p_original jsonb
) returns jsonb
language plpgsql
as $$
declare
  v_found jsonb;
  v_id uuid;
begin
  -- One after the other if the same one comes twice at once. Nothing else takes this lock, and it goes before all others.
  perform pg_advisory_xact_lock(hashtextextended('sent ' || p_group_id || ' ' || p_sent_id, 0));
  select jsonb_build_object('id', id, 'added', false, 'same', sent_contents = p_sent_contents, 'deleted', deleted_at is not null, 'updated_at', updated_at) into v_found
    from expenses where group_id = p_group_id and sent_id = p_sent_id;
  if found then
    return v_found;
  end if;

  -- Without a lock, so that it doesn't have to wait for an import. If the currency is being changed right now, it's as if this had come just before that.
  -- Only a rate needs it to stay, and save_expense sees to that.
  if not exists (select 1 from groups where id = p_group_id and currency = p_currency) then
    raise exception 'The group''s currency is not % any more', p_currency using errcode = 'RATE1';
  end if;
  v_id := save_expense(p_group_id, null, p_kind, p_description, p_amount_cents, p_payers, p_category, p_split_type, p_expense_date, p_notes, p_splits,
                       p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents, p_bill, p_original);
  update expenses set sent_id = p_sent_id, sent_contents = p_sent_contents where group_id = p_group_id and id = v_id;
  return jsonb_build_object('id', v_id, 'added', true);
end;
$$;

-- Save an expense that was filled in from the picks, which ends their link, all or nothing. The parameters are the ones of save_expense, which does the saving.
-- If p_picks_version isn't what expense_picks says any more, or p_updated_at isn't the version of the expense, nothing is saved, and it returns what they are
-- now. There's no picks_version if the link is gone.
create or replace function save_picked_expense(
  p_picks_version text,
  p_updated_at text,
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
  p_activity_kind text,
  p_activity_message text,
  p_actor_name text,
  p_activity_amount_cents bigint,
  p_bill jsonb,
  p_original jsonb default null
) returns jsonb
language plpgsql
as $$
declare
  v_version text;
  v_updated_at text;
  v_people text;
begin
  -- In the order of save_expense, which locks the category before the expense, and the currency before that.
  if p_original is not null then
    perform lock_currency(p_group_id, p_original ->> 'to');
  end if;
  perform 1 from categories where group_id = p_group_id and id = p_category for key share;
  -- As JSON has it, which is how the form got it.
  select to_jsonb(updated_at) #>> '{}' into v_updated_at from expenses where group_id = p_group_id and id = p_id and deleted_at is null for no key update;
  if v_updated_at is null then
    raise exception 'Expense % not found', p_id;
  end if;
  -- Anyone in the group can be on it.
  perform 1 from members where group_id = p_group_id order by id for key share;
  perform 1 from pick_links where group_id = p_group_id and expense_id = p_id for update;
  v_version := expense_picks(p_group_id, p_id) ->> 'picks_version';
  if v_version is distinct from p_picks_version or v_updated_at is distinct from p_updated_at then
    return jsonb_build_object('picks_version', v_version, 'updated_at', v_updated_at);
  end if;
  select string_agg(m.name, ', ' order by m.name) into v_people
    from members m where m.group_id = p_group_id and m.id::text in (select jsonb_object_keys(picks_by_person(p_group_id, p_id)));

  perform save_expense(p_group_id, p_id, p_kind, p_description, p_amount_cents, p_payers, p_category, p_split_type, p_expense_date, p_notes, p_splits,
                       p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents, p_bill, p_original);
  delete from pick_links where group_id = p_group_id and expense_id = p_id;
  -- Not found if it's split another way after all: then the link has ended already, without being used.
  if found then
    insert into activity (group_id, kind, message, actor_name, expense_id)
    values (p_group_id, 'picks_used', 'Used the picks for “' || p_description || '” (' || coalesce(v_people, 'nobody') || ')', p_actor_name, p_id);
  end if;
  return jsonb_build_object('id', p_id);
end;
$$;

-- Keep track of when an account claimed a person who was there already, whichever version of the app does it. It only runs for changes of the account.
create or replace function note_link()
returns trigger
language plpgsql
as $$
begin
  new.linked_at := case when new.auth_user_id is not null then now() end;
  return new;
end;
$$;

drop trigger if exists note_changed_link on members;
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

-- The UPI ID of someone in a group, for the others in it. `claimed` is whether an account claimed this person in the last 7 days, and `recent` whether that or the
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

-- Tell whoever listens to the groups in `changed` that something in them did. They get it once this is committed, so what they load then has the change. Of several
-- changes in one transaction they're told once. It's for statements, not rows, because an import writes thousands. Nothing about it may get in the way of what's being saved:
-- if Realtime isn't there, or is busy with its table for longer than a moment, nobody is told. They see the change when they come back to the page.
create or replace function tell_listeners()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '200ms'
as $$
declare
  v_told text := coalesce(current_setting('splitwisely.told', true), '');
  v_group uuid;
begin
  for v_group in select distinct group_id from changed loop
    continue when strpos(v_told, v_group::text) > 0;
    v_told := v_told || ' ' || v_group;
    -- Until the end of the transaction. Also if it doesn't work below, so that this waits only once.
    perform set_config('splitwisely.told', v_told, true);
    begin
      perform realtime.send('{}'::jsonb, 'changed', 'group:' || v_group, true);
    exception when others then
      raise warning 'Nobody was told about a change: %', sqlerrm;
    end;
  end loop;
  return null;
end;
$$;

-- Nearly everything that changes a group is in its activity. The rest of what the app shows is below. Notifications on or off only matter to whoever changed that.
drop trigger if exists tell_listeners on activity;
create trigger tell_listeners after insert on activity
  referencing new table as changed for each statement execute function tell_listeners();
drop trigger if exists tell_listeners_deleted on comments;
create trigger tell_listeners_deleted after delete on comments
  referencing old table as changed for each statement execute function tell_listeners();
drop trigger if exists tell_listeners_picked on picks;
create trigger tell_listeners_picked after insert on picks
  referencing new table as changed for each statement execute function tell_listeners();
drop trigger if exists tell_listeners_unpicked on picks;
create trigger tell_listeners_unpicked after delete on picks
  referencing old table as changed for each statement execute function tell_listeners();
-- A date that already had its expense is passed over without a word.
drop trigger if exists tell_listeners_moved_on on schedules;
create trigger tell_listeners_moved_on after update on schedules
  referencing new table as changed for each statement execute function tell_listeners();

-- Whether whoever asks may listen to this channel: it's the one of a group they're in, and they're still signed in. No for everything else, whether there's such a
-- group or not. The topic is only compared, so it can be anything. It runs as its owner because browsers can't read any of these tables.
create or replace function may_listen(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.members m where m.auth_user_id = auth.uid() and not m.archived and 'group:' || m.group_id = p_topic)
         and public.is_live_session(auth.uid(), (auth.jwt() ->> 'session_id')::uuid);
$$;

-- Only the server (service role) may call these.
revoke execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function expense_sign(text) from public, anon, authenticated;
revoke execute on function create_group(text, text, text, text, uuid, text, text, text) from public, anon, authenticated;
revoke execute on function my_groups(uuid) from public, anon, authenticated;
revoke execute on function group_by_invite(text) from public, anon, authenticated;
revoke execute on function regenerate_invite(uuid, text) from public, anon, authenticated;
grant execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb, timestamptz) to service_role;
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
revoke execute on function occurrence_date(date, text, int) from public, anon, authenticated;
revoke execute on function schedule_is_due(schedules, timestamptz) from public, anon, authenticated;
revoke execute on function has_due_expenses(groups) from public, anon, authenticated;
revoke execute on function groups_with_due_expenses() from public, anon, authenticated;
revoke execute on function schedule_problem(uuid) from public, anon, authenticated;
revoke execute on function create_due_expenses(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function save_schedule(uuid, uuid, text, text, bigint, jsonb, text, text, text, jsonb, text, date, date, text, text, text, timestamptz) from public, anon, authenticated;
revoke execute on function local_date(text, timestamptz) from public, anon, authenticated;
revoke execute on function next_occurrence(date, text, date) from public, anon, authenticated;
revoke execute on function member_net(uuid, uuid) from public, anon, authenticated;
revoke execute on function require_created(schedules, boolean) from public, anon, authenticated;
revoke execute on function set_archived(uuid, uuid, boolean) from public, anon, authenticated;
revoke execute on function missing_occurrences(schedules) from public, anon, authenticated;
revoke execute on function stop_schedule(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke execute on function list_schedules(uuid) from public, anon, authenticated;
grant execute on function occurrence_date(date, text, int) to service_role;
grant execute on function schedule_is_due(schedules, timestamptz) to service_role;
grant execute on function has_due_expenses(groups) to service_role;
grant execute on function groups_with_due_expenses() to service_role;
grant execute on function schedule_problem(uuid) to service_role;
grant execute on function create_due_expenses(uuid, timestamptz) to service_role;
grant execute on function save_schedule(uuid, uuid, text, text, bigint, jsonb, text, text, text, jsonb, text, date, date, text, text, text, timestamptz) to service_role;
grant execute on function local_date(text, timestamptz) to service_role;
grant execute on function next_occurrence(date, text, date) to service_role;
grant execute on function member_net(uuid, uuid) to service_role;
grant execute on function require_created(schedules, boolean) to service_role;
grant execute on function set_archived(uuid, uuid, boolean) to service_role;
grant execute on function missing_occurrences(schedules) to service_role;
grant execute on function stop_schedule(uuid, uuid, text, boolean) to service_role;
grant execute on function list_schedules(uuid) to service_role;
revoke execute on function imported_rows(uuid) from public, anon, authenticated;
revoke execute on function import_splitwise(uuid, text, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function imported_rows(uuid) to service_role;
grant execute on function import_splitwise(uuid, text, jsonb, jsonb, text) to service_role;
revoke execute on function is_live_session(uuid, uuid) from public, anon, authenticated;
revoke execute on function save_push_subscription(uuid, uuid, text, text, text, boolean, text) from public, anon, authenticated;
revoke execute on function push_targets(uuid, uuid[]) from public, anon, authenticated;
revoke execute on function claim_reminder(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function is_live_session(uuid, uuid) to service_role;
grant execute on function save_push_subscription(uuid, uuid, text, text, text, boolean, text) to service_role;
grant execute on function push_targets(uuid, uuid[]) to service_role;
grant execute on function claim_reminder(uuid, uuid, uuid) to service_role;
revoke execute on function claim_scan(uuid, int, int) from public, anon, authenticated;
grant execute on function claim_scan(uuid, int, int) to service_role;
revoke execute on function claim_rate(uuid, int, int) from public, anon, authenticated;
grant execute on function claim_rate(uuid, int, int) to service_role;
revoke execute on function expense_bill(uuid, uuid) from public, anon, authenticated;
grant execute on function expense_bill(uuid, uuid) to service_role;
revoke execute on function lock_pickers(uuid, uuid) from public, anon, authenticated;
revoke execute on function lock_pickers_first() from public, anon, authenticated;
revoke execute on function drop_item_picks() from public, anon, authenticated;
revoke execute on function end_pick_link() from public, anon, authenticated;
revoke execute on function shared_bill(uuid, uuid) from public, anon, authenticated;
revoke execute on function picks_by_person(uuid, uuid) from public, anon, authenticated;
revoke execute on function open_pick_link(text) from public, anon, authenticated;
revoke execute on function save_picks(text, uuid, uuid[], text, uuid[]) from public, anon, authenticated;
revoke execute on function expense_picks(uuid, uuid) from public, anon, authenticated;
revoke execute on function make_pick_link(uuid, uuid, uuid, text, boolean) from public, anon, authenticated;
revoke execute on function remove_pick_link(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function save_picked_expense(text, text, uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) from public, anon, authenticated;
grant execute on function lock_pickers(uuid, uuid) to service_role;
grant execute on function lock_pickers_first() to service_role;
grant execute on function drop_item_picks() to service_role;
grant execute on function end_pick_link() to service_role;
grant execute on function shared_bill(uuid, uuid) to service_role;
grant execute on function picks_by_person(uuid, uuid) to service_role;
grant execute on function open_pick_link(text) to service_role;
grant execute on function save_picks(text, uuid, uuid[], text, uuid[]) to service_role;
grant execute on function expense_picks(uuid, uuid) to service_role;
grant execute on function make_pick_link(uuid, uuid, uuid, text, boolean) to service_role;
grant execute on function remove_pick_link(uuid, uuid, text) to service_role;
grant execute on function save_picked_expense(text, text, uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) to service_role;
revoke execute on function expense_debts(uuid) from public, anon, authenticated;
revoke execute on function part_room(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function lock_expenses(uuid, uuid[]) from public, anon, authenticated;
revoke execute on function check_part() from public, anon, authenticated;
revoke execute on function cut_part(payment_parts, bigint, text) from public, anon, authenticated;
revoke execute on function fit_parts(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function quoted_list(text[]) from public, anon, authenticated;
revoke execute on function fit_changed_payment() from public, anon, authenticated;
revoke execute on function save_payment(uuid, uuid, uuid, uuid, bigint, date, text, jsonb, text, text, timestamptz) from public, anon, authenticated;
grant execute on function expense_debts(uuid) to service_role;
grant execute on function part_room(uuid, uuid, uuid) to service_role;
grant execute on function lock_expenses(uuid, uuid[]) to service_role;
grant execute on function check_part() to service_role;
grant execute on function cut_part(payment_parts, bigint, text) to service_role;
grant execute on function fit_parts(uuid, uuid, uuid, text) to service_role;
grant execute on function quoted_list(text[]) to service_role;
grant execute on function fit_changed_payment() to service_role;
grant execute on function save_payment(uuid, uuid, uuid, uuid, bigint, date, text, jsonb, text, text, timestamptz) to service_role;
revoke execute on function note_link() from public, anon, authenticated;
revoke execute on function save_upi_id(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function member_upi_id(uuid, uuid) from public, anon, authenticated;
grant execute on function note_link() to service_role;
grant execute on function save_upi_id(uuid, uuid, text) to service_role;
grant execute on function member_upi_id(uuid, uuid) to service_role;
revoke execute on function currency_decimals(text) from public, anon, authenticated;
revoke execute on function converted_cents(bigint, text, numeric, text) from public, anon, authenticated;
revoke execute on function lock_currency(uuid, text) from public, anon, authenticated;
revoke execute on function check_original() from public, anon, authenticated;
revoke execute on function keep_currency() from public, anon, authenticated;
grant execute on function currency_decimals(text) to service_role;
grant execute on function converted_cents(bigint, text, numeric, text) to service_role;
grant execute on function lock_currency(uuid, text) to service_role;
grant execute on function check_original() to service_role;
grant execute on function keep_currency() to service_role;
revoke execute on function require_seen(timestamptz, timestamptz, jsonb) from public, anon, authenticated;
revoke execute on function add_expense(uuid, text, text, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) from public, anon, authenticated;
grant execute on function require_seen(timestamptz, timestamptz, jsonb) to service_role;
grant execute on function add_expense(uuid, text, text, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) to service_role;
revoke execute on function tell_listeners() from public, anon, authenticated;
grant execute on function tell_listeners() to service_role;

-- The only one that browsers may call: Realtime does, as whoever is signed in there.
revoke execute on function may_listen(text) from public, anon;
grant execute on function may_listen(text) to authenticated, service_role;

-- The only policy there is. Without one for inserts, no browser can send anything.
drop policy if exists "People in a group hear that it changed" on realtime.messages;
create policy "People in a group hear that it changed" on realtime.messages
  for select to authenticated using (extension = 'broadcast' and public.may_listen((select realtime.topic())));
