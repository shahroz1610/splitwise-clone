-- Saying which expenses a payment is for.
--
-- Requires 017. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it. It doesn't show what a payment is for, but what it changes, deletes or restores stays right.

begin;

-- Which expenses a payment is for, and how much of it each. Only says what the money was for: no balance looks at it. What's together in here never comes to
-- more than the payment, nor than what whoever paid owes the other one on the expense, whatever happens at the same time: see check_part and fit_parts.
-- A part of a deleted payment or on a deleted expense counts nowhere, and is kept for when that's restored.
create table payment_parts (
  -- The payment's group, here so that both foreign keys can include it: the expense has to be in the same one.
  group_id uuid not null,
  payment_id uuid not null,
  expense_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  primary key (group_id, payment_id, expense_id),
  constraint payment_parts_payment_fkey foreign key (group_id, payment_id) references payments (group_id, id) on delete cascade,
  constraint payment_parts_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade
);

create index payment_parts_expense_idx on payment_parts (group_id, expense_id);

alter table payment_parts enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table payment_parts from anon, authenticated;
grant select, insert, update, delete on table payment_parts to service_role;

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

-- Add a payment or change it, with what it's for and its activity entry, which also names what it isn't for any more: that may be something that was restored
-- while the form was open, so that whoever saved it never saw it. p_parts is [{"expense_id": "…", "amount_cents": 1}, …], or null to leave that as it is.
-- Fails with PAR01 if one of them is more than there's room for, see check_part. Parts on deleted expenses aren't in p_parts, and stay for when those are
-- restored. Returns null if the group doesn't have the payment, or it's deleted.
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
  p_activity_message text
) returns uuid
language plpgsql
as $$
declare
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
    select id into v_id from payments where group_id = p_group_id and id = p_id and deleted_at is null for no key update;
    if v_id is null then
      return null;
    end if;
    -- Before the change, so that nothing is said about the ones someone just took off. If one that's in p_parts is deleted by now, check_part refuses it below.
    with named as (
      select (p ->> 'expense_id')::uuid as id from jsonb_array_elements(p_parts) as p
    ), gone as (
      delete from payment_parts x using expenses e
       where p_parts is not null and x.group_id = p_group_id and x.payment_id = v_id and e.id = x.expense_id and (e.deleted_at is null or e.id in (select id from named))
      returning e.id, e.description, e.expense_date, e.created_at
    )
    select array_agg(description order by expense_date, created_at, id) into v_off from gone where id not in (select id from named);
    update payments set from_member = p_from_member, to_member = p_to_member, amount_cents = p_amount_cents, payment_date = p_payment_date, note = p_note where id = v_id;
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

  if p_id is not null then
    -- Someone may owe less on it now than payments were for.
    perform fit_parts(p_group_id, v_id, null, p_actor_name);
  end if;

  return v_id;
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

-- Only the server (service role) may call these. What was replaced above keeps its rights.
revoke execute on function expense_debts(uuid) from public, anon, authenticated;
revoke execute on function part_room(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function lock_expenses(uuid, uuid[]) from public, anon, authenticated;
revoke execute on function check_part() from public, anon, authenticated;
revoke execute on function cut_part(payment_parts, bigint, text) from public, anon, authenticated;
revoke execute on function fit_parts(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function quoted_list(text[]) from public, anon, authenticated;
revoke execute on function fit_changed_payment() from public, anon, authenticated;
revoke execute on function save_payment(uuid, uuid, uuid, uuid, bigint, date, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function expense_debts(uuid) to service_role;
grant execute on function part_room(uuid, uuid, uuid) to service_role;
grant execute on function lock_expenses(uuid, uuid[]) to service_role;
grant execute on function check_part() to service_role;
grant execute on function cut_part(payment_parts, bigint, text) to service_role;
grant execute on function fit_parts(uuid, uuid, uuid, text) to service_role;
grant execute on function quoted_list(text[]) to service_role;
grant execute on function fit_changed_payment() to service_role;
grant execute on function save_payment(uuid, uuid, uuid, uuid, bigint, date, text, jsonb, text, text) to service_role;

commit;
