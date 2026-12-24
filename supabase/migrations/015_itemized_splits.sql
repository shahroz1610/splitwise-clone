-- Splitting a bill by item.
--
-- Requires 014. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it. It can't open an expense that's split by item to change it, but if it saves one some other way, its items go.

begin;

alter table expenses
  -- What a bill that's split by item has besides its items, see expense_items. All of it is in amount_cents.
  add column tax_cents bigint not null default 0 check (tax_cents >= 0),
  add column tip_cents bigint not null default 0 check (tip_cents >= 0),
  add column discount_cents bigint not null default 0 check (discount_cents >= 0),
  drop constraint expenses_split_type_check,
  add constraint expenses_split_type_check check (split_type in ('equal', 'exact', 'percent', 'shares', 'itemized')),
  -- Money back can't be split by item. Nor can what repeats, see the table of schedules.
  add constraint expenses_itemized_check check (case when split_type = 'itemized' then kind = 'expense' else tax_cents = 0 and tip_cents = 0 and discount_cents = 0 end);

-- What's on a bill that's split by item. The shares are in expense_splits, as for any other expense: they're worked out from this by the app, and
-- save_expense checks that the two belong together. Kept while the expense is deleted, and back when it's restored.
create table expense_items (
  -- Stays the same when the expense is changed.
  id uuid primary key default gen_random_uuid(),
  -- The expense's group, here so that the foreign key can include it.
  group_id uuid not null,
  expense_id uuid not null,
  -- The order they're listed in. Also what limits an expense to 100.
  position smallint not null check (position between 1 and 100),
  name text not null check (char_length(name) between 1 and 100),
  amount_cents bigint not null check (amount_cents > 0),
  constraint expense_items_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade,
  -- Checked once all of them are in their new places. Its index is also the one for the foreign key.
  constraint expense_items_position_key unique (group_id, expense_id, position) deferrable,
  -- Target for the composite foreign key below.
  unique (group_id, id)
);

-- Who had each item. Several people share it equally.
create table expense_item_people (
  group_id uuid not null,
  item_id uuid not null,
  member_id uuid not null,
  primary key (item_id, member_id),
  constraint expense_item_people_item_fkey foreign key (group_id, item_id) references expense_items (group_id, id) on delete cascade,
  constraint expense_item_people_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);

create index expense_item_people_item_idx on expense_item_people (group_id, item_id);
create index expense_item_people_member_idx on expense_item_people (group_id, member_id);

alter table expense_items enable row level security;
alter table expense_item_people enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table expense_items, expense_item_people from anon, authenticated;
grant select, insert, update, delete on table expense_items, expense_item_people to service_role;

-- It gets another parameter. The one before this takes the same calls, and with both there Postgres couldn't tell which is meant.
drop function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint);

-- Create or update an expense together with its payers, splits and items (and its activity entry) in one transaction.
-- Everything is scoped to p_group_id: an expense that's deleted or in another group is "not found", and splits may only
-- name members of the same group (payers and the people on items are covered by composite foreign keys).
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
  p_bill jsonb default null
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
begin
  if (p_split_type = 'itemized') <> (p_bill is not null) then
    raise exception 'Items have to come with an expense that''s split by item, and only with one';
  end if;

  -- The category may have been removed while someone was filling in the form. Its other expenses went to 'general', so this
  -- one does too. The lock keeps it from being removed before this is saved.
  perform 1 from categories where group_id = p_group_id and id = p_category for key share;
  if not found then
    p_category := 'general';
  end if;

  if p_id is null then
    insert into expenses (group_id, kind, description, amount_cents, category, split_type, expense_date, notes, tax_cents, tip_cents, discount_cents)
    values (p_group_id, p_kind, p_description, p_amount_cents, p_category, p_split_type, p_expense_date, p_notes, v_tax, v_tip, v_discount)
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

  if p_bill is not null then
    with given as (
      select case when (n ->> 'id')::uuid = any (v_kept) then (n ->> 'id')::uuid else gen_random_uuid() end as id,
             place, n ->> 'name' as name, (n ->> 'amount_cents')::bigint as amount_cents, n -> 'member_ids' as people
        from jsonb_array_elements(p_bill -> 'items') with ordinality as listed (n, place)
    ), saved as (
      insert into expense_items (id, group_id, expense_id, position, name, amount_cents)
      select id, p_group_id, v_id, place, name, amount_cents from given
      on conflict (id) do update set position = excluded.position, name = excluded.name, amount_cents = excluded.amount_cents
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

  if p_activity_kind is not null then
    insert into activity (group_id, kind, message, actor_name, amount_cents, expense_id)
    values (p_group_id, p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents, v_id);
  end if;

  return v_id;
end;
$$;

-- What's on the bill of an expense, for when someone opens it: its items in order, who's on each, and the tax, tip and discount. updated_at says which version
-- of the expense it belongs to. Null if the group doesn't have the expense, or it's deleted. One value, as for comment_counts.
create or replace function expense_bill(p_group_id uuid, p_expense_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
           'updated_at', e.updated_at, 'tax_cents', e.tax_cents, 'tip_cents', e.tip_cents, 'discount_cents', e.discount_cents,
           'items', (select coalesce(jsonb_agg(jsonb_build_object(
                              'id', i.id, 'name', i.name, 'amount_cents', i.amount_cents,
                              'member_ids', (select coalesce(jsonb_agg(p.member_id order by p.member_id), '[]') from expense_item_people p where p.item_id = i.id)
                            ) order by i.position), '[]')
                       from expense_items i where i.group_id = p_group_id and i.expense_id = e.id))
    from expenses e
   where e.group_id = p_group_id and e.id = p_expense_id and e.deleted_at is null;
$$;

-- Only the server (service role) may call these.
revoke execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb) from public, anon, authenticated;
revoke execute on function expense_bill(uuid, uuid) from public, anon, authenticated;
grant execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb) to service_role;
grant execute on function expense_bill(uuid, uuid) to service_role;

commit;
