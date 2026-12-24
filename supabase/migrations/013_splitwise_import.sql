-- Importing the expenses of a group from Splitwise.
--
-- Requires 012. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it.

begin;

-- Every row imported from Splitwise, so that none is imported twice. Deleting an expense doesn't remove its row here, so it stays deleted.
create table splitwise_rows (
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

create index splitwise_rows_expense_idx on splitwise_rows (group_id, expense_id);
create index splitwise_rows_payment_idx on splitwise_rows (group_id, payment_id);

alter table splitwise_rows enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table splitwise_rows from anon, authenticated;
grant select, insert, update, delete on table splitwise_rows to service_role;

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

-- Only the server (service role) may call these.
revoke execute on function imported_rows(uuid) from public, anon, authenticated;
revoke execute on function import_splitwise(uuid, text, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function imported_rows(uuid) to service_role;
grant execute on function import_splitwise(uuid, text, jsonb, jsonb, text) to service_role;

commit;
