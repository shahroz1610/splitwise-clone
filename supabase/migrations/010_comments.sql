-- Comments on expenses.
--
-- Requires 009. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it, but doesn't show comments.

begin;

-- What people say about an expense. Kept while it's deleted, and back when it's restored.
create table comments (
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
create index comments_expense_idx on comments (group_id, expense_id);
create index comments_member_idx on comments (group_id, member_id);
alter table comments enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table comments from anon, authenticated;
grant select, insert, update, delete on table comments to service_role;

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

-- Only the server (service role) may call the two new ones. The other one keeps the permissions it had.
revoke execute on function add_comment(uuid, uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function comment_counts(uuid) from public, anon, authenticated;
grant execute on function add_comment(uuid, uuid, uuid, text, text) to service_role;
grant execute on function comment_counts(uuid) to service_role;

commit;
