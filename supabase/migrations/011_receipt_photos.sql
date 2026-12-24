-- Photos of receipts on expenses.
--
-- Requires 010. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it, but doesn't show photos.

begin;

-- Where the files are. Private and without policies, so only the server (service role) can get at them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 4194304, array['image/jpeg', 'image/png', 'image/webp']);

-- Photos of receipts. The files are in Storage; a file without a row here isn't used, and gets cleaned up. Kept while the expense is
-- deleted, and back when it's restored.
create table receipt_photos (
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
create index receipt_photos_expense_idx on receipt_photos (group_id, expense_id);
alter table receipt_photos enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table receipt_photos from anon, authenticated;
grant select, insert, update, delete on table receipt_photos to service_role;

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

-- Only the server (service role) may call these.
revoke execute on function add_receipt_photo(uuid, uuid, uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function remove_receipt_photo(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function receipt_photo_ids(uuid) from public, anon, authenticated;
revoke execute on function unused_receipt_files() from public, anon, authenticated;
grant execute on function add_receipt_photo(uuid, uuid, uuid, uuid, text, text) to service_role;
grant execute on function remove_receipt_photo(uuid, uuid, uuid, text) to service_role;
grant execute on function receipt_photo_ids(uuid) to service_role;
grant execute on function unused_receipt_files() to service_role;

commit;
