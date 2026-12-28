-- Categories belong to a group now, so members can add, rename and remove them. Every group starts with the 11 there were.
--
-- Requires 004. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it, but shows the old names.

begin;

-- Nobody adds a group or an expense while they're being given categories. Reading still works.
lock table groups, expenses in share row exclusive mode;

create table categories (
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
create unique index categories_label_idx on categories (group_id, lower(label));
alter table categories enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table categories from anon, authenticated;
grant select, insert, update, delete on table categories to service_role;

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

select add_default_categories(id) from groups;

-- The app has always shown a category it doesn't know as General.
update expenses e set category = 'general'
 where not exists (select 1 from categories c where c.group_id = e.group_id and c.id = e.category);

alter table expenses add constraint expenses_category_fkey foreign key (group_id, category) references categories (group_id, id);
create index expenses_category_idx on expenses (group_id, category);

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
  -- The category may have been removed while someone was filling in the form. Its other expenses went to 'general', so this
  -- one does too. The lock keeps it from being removed before this is saved.
  perform 1 from categories where group_id = p_group_id and id = p_category for key share;
  if not found then
    p_category := 'general';
  end if;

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

-- Remove a category and move its expenses to 'general', in one transaction. Returns how many moved.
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
  update expenses set category = 'general' where group_id = p_group_id and category = p_id;
  get diagnostics v_moved = row_count;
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

-- Only the server (service role) may call these. The two replaced above keep the permissions they had.
revoke execute on function add_default_categories(uuid) from public, anon, authenticated;
revoke execute on function remove_category(uuid, text, text) from public, anon, authenticated;
grant execute on function add_default_categories(uuid) to service_role;
grant execute on function remove_category(uuid, text, text) to service_role;

commit;
