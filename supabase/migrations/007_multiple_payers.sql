-- Several people can each pay part of an expense. Who paid moves from expenses.paid_by to a table of its own.
--
-- Requires 006. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one can't load or save anything after it, so deploy the new one right away.

begin;

-- Nobody saves an expense between copying who paid and dropping the old column. The first lock waits for saves that have begun,
-- the second for everything else. In one go, this and a save or a reader could end up waiting for each other.
lock table expenses in share row exclusive mode;
lock table members, expenses in access exclusive mode;

-- Target for the composite foreign keys that keep what belongs to an expense inside its group. Its index replaces expenses_group_idx.
alter table expenses add constraint expenses_group_id_id_key unique (group_id, id);
drop index expenses_group_idx;

-- Who paid for an expense, and how much each. save_expense checks that it adds up to the total.
create table expense_payers (
  -- The expense's group, here so that both foreign keys can include it: a payer has to be in the same one.
  group_id uuid not null,
  expense_id uuid not null,
  member_id uuid not null,
  paid_cents bigint not null check (paid_cents > 0),
  primary key (expense_id, member_id),
  constraint expense_payers_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade,
  constraint expense_payers_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);
create index expense_payers_member_idx on expense_payers (group_id, member_id);
alter table expense_payers enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table expense_payers from anon, authenticated;
grant select, insert, update, delete on table expense_payers to service_role;

-- So far, one person paid all of it.
insert into expense_payers (group_id, expense_id, member_id, paid_cents)
select group_id, id, paid_by, amount_cents from expenses;

drop index expenses_payer_idx;
alter table expenses drop constraint expenses_payer_fkey;
alter table expenses drop column paid_by;

drop function save_expense(uuid, uuid, text, bigint, uuid, text, text, date, text, jsonb, text, text, text, bigint);

-- Create or update an expense together with its payers and splits (and its activity entry) in one transaction.
-- Everything is scoped to p_group_id: an expense in another group is "not found", and splits may only
-- name members of the same group (payers are covered by the composite foreign key).
create or replace function save_expense(
  p_group_id uuid,
  p_id uuid,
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
    insert into expenses (group_id, description, amount_cents, category, split_type, expense_date, notes)
    values (p_group_id, p_description, p_amount_cents, p_category, p_split_type, p_expense_date, p_notes)
    returning id into v_id;
  else
    update expenses
       set description = p_description,
           amount_cents = p_amount_cents,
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
    insert into activity (group_id, kind, message, actor_name, amount_cents)
    values (p_group_id, p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents);
  end if;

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
         ( (select coalesce(sum(p.paid_cents), 0) from expense_payers p where p.group_id = g.id and p.member_id = m.id)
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

-- Only the server (service role) may call this. my_groups keeps the permissions it had.
revoke execute on function save_expense(uuid, uuid, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint) from public, anon, authenticated;
grant execute on function save_expense(uuid, uuid, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint) to service_role;

commit;
