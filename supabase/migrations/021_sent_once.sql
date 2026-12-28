-- Expenses that are sent again, because the answer got lost or they were added without a connection, are saved only once. And nobody's change is replaced by one
-- that was made without seeing it, on a device that showed something older.
--
-- Requires 020. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it.

begin;

alter table expenses
  -- The id the device gave it before it was sent, so that it's known when it comes again, and a hash of who sent what. Only the server looks at them.
  add column sent_id uuid,
  add column sent_contents text,
  add constraint expenses_sent_check check ((sent_id is null) = (sent_contents is null)),
  add constraint expenses_sent_key unique (group_id, sent_id);

-- As expenses have it already.
alter table payments add column updated_at timestamptz not null default now();
alter table schedules add column updated_at timestamptz not null default now();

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

-- These get another parameter. The ones before this take the same calls, and with both there Postgres couldn't tell which is meant.
drop function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb);
drop function save_payment(uuid, uuid, uuid, uuid, bigint, date, text, jsonb, text, text);
drop function save_schedule(uuid, uuid, text, text, bigint, jsonb, text, text, text, jsonb, text, date, date, text, text, text);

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

revoke execute on function require_seen(timestamptz, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function require_seen(timestamptz, timestamptz, jsonb) to service_role;
revoke execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function save_expense(uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb, timestamptz) to service_role;
revoke execute on function save_payment(uuid, uuid, uuid, uuid, bigint, date, text, jsonb, text, text, timestamptz) from public, anon, authenticated;
grant execute on function save_payment(uuid, uuid, uuid, uuid, bigint, date, text, jsonb, text, text, timestamptz) to service_role;
revoke execute on function save_schedule(uuid, uuid, text, text, bigint, jsonb, text, text, text, jsonb, text, date, date, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function save_schedule(uuid, uuid, text, text, bigint, jsonb, text, text, text, jsonb, text, date, date, text, text, text, timestamptz) to service_role;
revoke execute on function add_expense(uuid, text, text, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) from public, anon, authenticated;
grant execute on function add_expense(uuid, text, text, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) to service_role;

commit;
