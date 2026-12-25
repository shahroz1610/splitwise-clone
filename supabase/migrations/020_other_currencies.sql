-- Expenses that were paid in another currency than the group's.
--
-- Requires 019. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data. No amount changes.
-- The app version before this one keeps working on it. It shows what such an expense came to in the group's currency, and if it changes one, what it was paid
-- in goes. It can't change the currency of a group that has any.

begin;

alter table expenses
  -- What it was paid in, if that isn't the group's currency, and how much, in the smallest unit of that one: see currency_decimals. All other amounts here
  -- are in the group's currency, and nothing that adds up amounts looks at this.
  add column original_currency text check (original_currency ~ '^[A-Z]{3}$'),
  add column original_amount bigint check (original_amount > 0),
  -- What one of it was in the group's currency. check_original makes sure that amount_cents is what the two come to. It never changes by itself.
  add column rate numeric check (rate > 0 and rate <= 1000000 and scale(rate) <= 14),
  -- The day the rate is of, if it was looked up. Null if someone typed it.
  add column rate_date date,
  -- What tax_cents, tip_cents and discount_cents are on the bill itself.
  add column original_tax_amount bigint check (original_tax_amount >= 0),
  add column original_tip_amount bigint check (original_tip_amount >= 0),
  add column original_discount_amount bigint check (original_discount_amount >= 0),
  add constraint expenses_original_check check (
    num_nonnulls(original_currency, original_amount, rate) = case when original_currency is null then 0 else 3 end
    and (rate_date is null or original_currency is not null)
    and num_nonnulls(original_tax_amount, original_tip_amount, original_discount_amount) = case when original_currency is not null and split_type = 'itemized' then 3 else 0 end
  );

-- The same in the currency they paid in, if the expense has one of its own.
alter table expense_payers add column original_amount bigint check (original_amount > 0);

-- For an exact split of an expense that has a currency of its own: what was typed in that one.
alter table expense_splits add column original_amount bigint check (original_amount >= 0);

alter table expense_items
  -- What it says on the bill, if the expense has a currency of its own.
  add column original_amount bigint check (original_amount > 0),
  drop constraint expense_items_amount_cents_check,
  -- Something cheap can come to nothing in another currency.
  add constraint expense_items_amount_cents_check check (amount_cents > 0 or (amount_cents = 0 and original_amount is not null));

-- How many exchange rates were looked up today for each account, in UTC. The service is free for everybody, so nobody should flood it from here. Days that are
-- over are deleted.
create table rate_lookups (
  day date not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  count int not null check (count > 0),
  primary key (day, user_id)
);

create index rate_lookups_user_idx on rate_lookups (user_id);

alter table rate_lookups enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table rate_lookups from anon, authenticated;
grant select, insert, update, delete on table rate_lookups to service_role;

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

create trigger keep_currency before update of currency on groups
  for each row when (new.currency <> old.currency) execute function keep_currency();

-- These two get another parameter. The ones before this take the same calls, and with both there Postgres couldn't tell which is meant.
drop function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb);
drop function save_picked_expense(text, text, uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb);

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
  p_original jsonb default null
) returns uuid
language plpgsql
as $$
declare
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

-- With another name and another amount it's most likely another item, so nobody picked that one. With only one of them changed it was corrected. If it was paid
-- in another currency, the amount is the one on the bill: another rate changes what all of them come to.
drop trigger drop_item_picks on expense_items;
create trigger drop_item_picks after update on expense_items
  for each row when (new.name <> old.name and coalesce(new.original_amount, new.amount_cents) <> coalesce(old.original_amount, old.amount_cents))
  execute function drop_item_picks();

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

revoke execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function save_picked_expense(text, text, uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function currency_decimals(text) from public, anon, authenticated;
revoke execute on function converted_cents(bigint, text, numeric, text) from public, anon, authenticated;
revoke execute on function lock_currency(uuid, text) from public, anon, authenticated;
revoke execute on function check_original() from public, anon, authenticated;
revoke execute on function keep_currency() from public, anon, authenticated;
revoke execute on function claim_rate(uuid, int, int) from public, anon, authenticated;
grant execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) to service_role;
grant execute on function save_picked_expense(text, text, uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) to service_role;
grant execute on function currency_decimals(text) to service_role;
grant execute on function converted_cents(bigint, text, numeric, text) to service_role;
grant execute on function lock_currency(uuid, text) to service_role;
grant execute on function check_original() to service_role;
grant execute on function keep_currency() to service_role;
grant execute on function claim_rate(uuid, int, int) to service_role;

commit;
