-- Deleted expenses and payments are kept, and can be restored from the activity log.
--
-- Requires 008. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one deletes for good and would show what's deleted, so deploy the new one right away.
-- What was deleted before this is gone and can't be restored.

begin;

alter table expenses
  -- Set while it's deleted. It can be restored, so it's kept with everything that belongs to it, but counts nowhere.
  add column deleted_at timestamptz;

alter table payments
  -- As for expenses.
  add column deleted_at timestamptz,
  -- Target for activity's foreign key. Its index replaces payments_group_idx.
  add constraint payments_group_id_id_key unique (group_id, id);
drop index payments_group_idx;

alter table activity
  -- The expense or payment it's about, if any. Not known for the entries there are so far.
  add column expense_id uuid,
  add column payment_id uuid,
  add constraint activity_one_item_check check (expense_id is null or payment_id is null),
  add constraint activity_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id),
  add constraint activity_payment_fkey foreign key (group_id, payment_id) references payments (group_id, id);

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

-- Everyone in a group who is on an expense or payment. Deleted ones count: restoring them needs the people on them.
create or replace function members_with_history(p_group_id uuid)
returns uuid[]
language sql
stable
as $$
  select coalesce(array_agg(member_id), '{}')
    from (select member_id from expense_payers where group_id = p_group_id
          union select s.member_id from expense_splits s join expenses e on e.id = s.expense_id where e.group_id = p_group_id
          union select from_member from payments where group_id = p_group_id
          union select to_member from payments where group_id = p_group_id) as involved;
$$;

-- Only the server (service role) may call the three new ones. The others keep the permissions they had.
revoke execute on function set_deleted(uuid, uuid, uuid, boolean, text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function members_with_history(uuid) from public, anon, authenticated;
revoke execute on function deleted_items(uuid, bigint, int) from public, anon, authenticated;
grant execute on function set_deleted(uuid, uuid, uuid, boolean, text, text, jsonb, timestamptz) to service_role;
grant execute on function members_with_history(uuid) to service_role;
grant execute on function deleted_items(uuid, bigint, int) to service_role;

commit;
