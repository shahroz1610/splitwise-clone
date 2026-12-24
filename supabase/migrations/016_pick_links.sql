-- Links for picking what someone had on a bill that's split by item, without an account.
--
-- Requires 015. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it. It doesn't show links or picks, but what it changes or deletes takes them along.

begin;

-- Target for a foreign key below, which keeps picks on items of their own expense.
alter table expense_items add unique (group_id, expense_id, id);

-- A link to a bill that's split by item, for picking who had what without an account. At most one for each expense. It works until it expires, and is gone
-- once it's turned off, its picks are used, or the expense is deleted or split another way: restoring the expense doesn't bring it back.
create table pick_links (
  group_id uuid not null,
  expense_id uuid not null,
  -- Whoever has this can see the bill and the names of the people in the group, and pick, at /pick#<token>. 128 random bits.
  token text not null unique default encode(gen_random_bytes(16), 'hex'),
  -- Who made it, and is told once that someone has picked.
  made_by uuid,
  told boolean not null default false,
  expires_at timestamptz not null default now() + interval '14 days',
  -- How often something was saved through it since when, to limit that.
  counted_since timestamptz not null default now(),
  saves int not null default 0,
  primary key (group_id, expense_id),
  constraint pick_links_expense_fkey foreign key (group_id, expense_id) references expenses (group_id, id) on delete cascade,
  constraint pick_links_member_fkey foreign key (group_id, made_by) references members (group_id, id) on delete set null (made_by)
);

-- What people said they had, through such a link. Only a suggestion: no share or balance looks at it. Someone in the group turns it into the people on the
-- items by changing the expense. It goes with the link, the item or the person, so it isn't history that keeps someone from being deleted.
create table picks (
  group_id uuid not null,
  expense_id uuid not null,
  item_id uuid not null,
  member_id uuid not null,
  primary key (item_id, member_id),
  constraint picks_link_fkey foreign key (group_id, expense_id) references pick_links (group_id, expense_id) on delete cascade,
  constraint picks_item_fkey foreign key (group_id, expense_id, item_id) references expense_items (group_id, expense_id, id) on delete cascade,
  constraint picks_member_fkey foreign key (group_id, member_id) references members (group_id, id) on delete cascade
);

create index pick_links_member_idx on pick_links (group_id, made_by);
create index picks_item_idx on picks (group_id, expense_id, item_id);
create index picks_member_idx on picks (group_id, member_id);

alter table pick_links enable row level security;
alter table picks enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table pick_links, picks from anon, authenticated;
grant select, insert, update, delete on table pick_links, picks to service_role;

-- Links for picking what someone had. Everything here takes its locks in this order, and what changes an expense or a person already does: the expense, the
-- person, the link, the picks. So an expense can't change while picks are being saved, and these don't end up waiting for each other.

-- Lock whoever has a pick on an expense or made its link. For whatever takes those along, once it has the expense and before it touches them.
create or replace function lock_pickers(p_group_id uuid, p_expense_id uuid)
returns void
language plpgsql
as $$
begin
  perform 1 from members
    where group_id = p_group_id
      and (id in (select member_id from picks where group_id = p_group_id and expense_id = p_expense_id)
           or id in (select made_by from pick_links where group_id = p_group_id and expense_id = p_expense_id))
    order by id for key share;
end;
$$;

-- Changing an expense can take picks along, and only then needs the people who are on it.
create or replace function lock_pickers_first()
returns trigger
language plpgsql
as $$
begin
  perform lock_pickers(new.group_id, new.id);
  return new;
end;
$$;

create trigger lock_pickers_first before update on expenses
  for each row execute function lock_pickers_first();

-- With another name and another amount it's most likely another item, so nobody picked that one. With only one of them changed it was corrected.
create or replace function drop_item_picks()
returns trigger
language plpgsql
as $$
begin
  delete from picks where group_id = new.group_id and item_id = new.id;
  return null;
end;
$$;

create trigger drop_item_picks after update on expense_items
  for each row when (new.name <> old.name and new.amount_cents <> old.amount_cents) execute function drop_item_picks();

-- A link ends with what it's about, whatever changes that.
create or replace function end_pick_link()
returns trigger
language plpgsql
as $$
begin
  delete from pick_links where group_id = new.group_id and expense_id = new.id;
  return null;
end;
$$;

create trigger end_pick_link after update on expenses
  for each row when (new.deleted_at is not null or new.split_type <> 'itemized') execute function end_pick_link();

-- What people with a link see of an expense, or null if it's deleted or not split by item. Not who's on the items now.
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
    from expenses e join groups g on g.id = e.group_id
   where e.group_id = p_group_id and e.id = p_expense_id and e.deleted_at is null and e.split_type = 'itemized';
$$;

-- Which items everyone picked, by member id. Without people who left the group since.
create or replace function picks_by_person(p_group_id uuid, p_expense_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_object_agg(member_id, items), '{}')
    from (select p.member_id, jsonb_agg(p.item_id order by p.item_id) as items
            from picks p join members m on m.id = p.member_id and not m.archived
           where p.group_id = p_group_id and p.expense_id = p_expense_id group by p.member_id) as picked;
$$;

-- Everything a link shows, or null if it doesn't work, for whatever reason. `version` changes with anything on the bill. A function rather than a table
-- filter so the token never shows up in API request logs, as for group_by_invite.
create or replace function open_pick_link(p_token text)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
           'group_name', g.name, 'expires_at', l.expires_at, 'bill', s.bill, 'version', md5(s.bill::text),
           'people', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'color', m.color) order by m.created_at, m.id), '[]')
                        from members m where m.group_id = l.group_id and not m.archived),
           'picks', picks_by_person(l.group_id, l.expense_id))
    from pick_links l
    join groups g on g.id = l.group_id
    cross join lateral (select shared_bill(l.group_id, l.expense_id) as bill) as s
   where l.token = p_token and l.expires_at > now() and s.bill is not null;
$$;

-- Replace what one person picked. p_version is the bill the choice was made on, and p_seen what they had picked by then. Returns null if the link doesn't
-- work, and otherwise what the link shows now and a result: 'saved', or why nothing was saved: 'changed' if it's another bill by now, or they left the group,
-- 'taken' if someone else picked something else for them meanwhile, and 'busy' after 30 tries in a minute. With 'first', someone has to be told.
create or replace function save_picks(p_token text, p_member_id uuid, p_item_ids uuid[], p_version text, p_seen uuid[])
returns jsonb
language plpgsql
as $$
declare
  v_link pick_links;
  v_there boolean;
  v_view jsonb;
  v_result text := 'saved';
  v_recent boolean;
  v_stored uuid[];
  v_first boolean;
begin
  select * into v_link from pick_links where token = p_token and expires_at > now();
  if not found then
    return null;
  end if;
  perform 1 from expenses where group_id = v_link.group_id and id = v_link.expense_id for share;
  perform 1 from members where group_id = v_link.group_id and id = p_member_id and not archived for key share;
  v_there := found;
  -- Again, because it may have ended while this waited.
  select * into v_link from pick_links where token = p_token and expires_at > now() for update;
  v_view := open_pick_link(p_token);
  if v_link.token is null or v_view is null then
    return null;
  end if;

  v_stored := array(select item_id from picks where group_id = v_link.group_id and expense_id = v_link.expense_id and member_id = p_member_id order by 1);
  v_recent := v_link.counted_since > now() - interval '1 minute';
  if v_recent and v_link.saves >= 30 then
    return jsonb_build_object('result', 'busy', 'view', v_view);
  end if;

  if not v_there or v_view ->> 'version' is distinct from p_version
     or exists (select 1 from unnest(p_item_ids) as x (id)
                 where not exists (select 1 from expense_items i where i.group_id = v_link.group_id and i.expense_id = v_link.expense_id and i.id = x.id)) then
    v_result := 'changed';
  -- What's there already may have come from the same page, if the answer got lost. Saving that again is fine.
  elsif v_stored <> array(select distinct id from unnest(p_seen) as x (id) order by 1)
        and v_stored <> array(select distinct id from unnest(p_item_ids) as x (id) order by 1) then
    v_result := 'taken';
  end if;
  v_first := v_result = 'saved' and not v_link.told and cardinality(p_item_ids) > 0;
  -- Only once: a second update would also lock whoever made the link, after the link, and could end in a deadlock with deleting them.
  update pick_links
     set saves = case when v_recent then saves + 1 else 1 end, counted_since = case when v_recent then counted_since else now() end, told = told or v_first
   where token = p_token;

  if v_result = 'saved' then
    delete from picks where group_id = v_link.group_id and expense_id = v_link.expense_id and member_id = p_member_id and item_id <> all (p_item_ids);
    insert into picks (group_id, expense_id, item_id, member_id)
    select v_link.group_id, v_link.expense_id, id, p_member_id from unnest(p_item_ids) as x (id)
    on conflict do nothing;
  end if;
  return jsonb_build_object('result', v_result, 'view', open_pick_link(p_token), 'first', v_first,
                            'group_id', v_link.group_id, 'expense_id', v_link.expense_id, 'made_by', v_link.made_by);
end;
$$;

-- The link of an expense and what was picked through it, for someone in the group. Null if there's none. Also once it has expired, because the picks can
-- still be used. updated_at says which version of the expense the items belong to.
create or replace function expense_picks(p_group_id uuid, p_expense_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object('token', l.token, 'expires_at', l.expires_at, 'expired', l.expires_at <= now(), 'updated_at', e.updated_at,
                            'picks', p.picks, 'picks_version', md5(p.picks::text))
    from pick_links l
    join expenses e on e.group_id = l.group_id and e.id = l.expense_id
    cross join lateral (select picks_by_person(l.group_id, l.expense_id) as picks) as p
   where l.group_id = p_group_id and l.expense_id = p_expense_id;
$$;

-- Make a link for an expense, with its activity entry. If it has one that works, that stays, unless it's to be replaced: then the old one stops working, and
-- what was picked is kept. Returns false if the group doesn't have the expense, or it's deleted or not split by item.
create or replace function make_pick_link(p_group_id uuid, p_expense_id uuid, p_member_id uuid, p_actor_name text, p_replace boolean)
returns boolean
language plpgsql
as $$
declare
  v_description text;
  v_old pick_links;
begin
  select description into v_description from expenses
   where group_id = p_group_id and id = p_expense_id and deleted_at is null and split_type = 'itemized' for no key update;
  if v_description is null then
    return false;
  end if;
  perform 1 from members where group_id = p_group_id and id = p_member_id for key share;
  select * into v_old from pick_links where group_id = p_group_id and expense_id = p_expense_id for update;
  if v_old.expires_at > now() and not p_replace then
    return true;
  end if;
  insert into pick_links (group_id, expense_id, made_by) values (p_group_id, p_expense_id, p_member_id)
  on conflict (group_id, expense_id) do update set token = excluded.token, made_by = excluded.made_by, expires_at = excluded.expires_at;
  insert into activity (group_id, kind, message, actor_name, expense_id)
  values (p_group_id, 'picks_link_made', case when v_old.token is null then 'Made' else 'Replaced' end || ' the link to pick items of “' || v_description || '”', p_actor_name, p_expense_id);
  return true;
end;
$$;

-- Turn a link off, with its activity entry. What was picked goes too. Returns false if there's none.
create or replace function remove_pick_link(p_group_id uuid, p_expense_id uuid, p_actor_name text)
returns boolean
language plpgsql
as $$
declare
  v_description text;
begin
  select description into v_description from expenses where group_id = p_group_id and id = p_expense_id for no key update;
  perform lock_pickers(p_group_id, p_expense_id);
  delete from pick_links where group_id = p_group_id and expense_id = p_expense_id;
  if not found then
    return false;
  end if;
  insert into activity (group_id, kind, message, actor_name, expense_id)
  values (p_group_id, 'picks_link_removed', 'Turned off the link to pick items of “' || v_description || '”', p_actor_name, p_expense_id);
  return true;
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
  p_bill jsonb
) returns jsonb
language plpgsql
as $$
declare
  v_version text;
  v_updated_at text;
  v_people text;
begin
  -- In the order of save_expense, which locks the category before the expense.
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
                       p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents, p_bill);
  delete from pick_links where group_id = p_group_id and expense_id = p_id;
  -- Not found if it's split another way after all: then the link has ended already, without being used.
  if found then
    insert into activity (group_id, kind, message, actor_name, expense_id)
    values (p_group_id, 'picks_used', 'Used the picks for “' || p_description || '” (' || coalesce(v_people, 'nobody') || ')', p_actor_name, p_id);
  end if;
  return jsonb_build_object('id', p_id);
end;
$$;

-- Only the server (service role) may call these.
revoke execute on function lock_pickers(uuid, uuid) from public, anon, authenticated;
revoke execute on function lock_pickers_first() from public, anon, authenticated;
revoke execute on function drop_item_picks() from public, anon, authenticated;
revoke execute on function end_pick_link() from public, anon, authenticated;
revoke execute on function shared_bill(uuid, uuid) from public, anon, authenticated;
revoke execute on function picks_by_person(uuid, uuid) from public, anon, authenticated;
revoke execute on function open_pick_link(text) from public, anon, authenticated;
revoke execute on function save_picks(text, uuid, uuid[], text, uuid[]) from public, anon, authenticated;
revoke execute on function expense_picks(uuid, uuid) from public, anon, authenticated;
revoke execute on function make_pick_link(uuid, uuid, uuid, text, boolean) from public, anon, authenticated;
revoke execute on function remove_pick_link(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function save_picked_expense(text, text, uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb) from public, anon, authenticated;
grant execute on function lock_pickers(uuid, uuid) to service_role;
grant execute on function lock_pickers_first() to service_role;
grant execute on function drop_item_picks() to service_role;
grant execute on function end_pick_link() to service_role;
grant execute on function shared_bill(uuid, uuid) to service_role;
grant execute on function picks_by_person(uuid, uuid) to service_role;
grant execute on function open_pick_link(text) to service_role;
grant execute on function save_picks(text, uuid, uuid[], text, uuid[]) to service_role;
grant execute on function expense_picks(uuid, uuid) to service_role;
grant execute on function make_pick_link(uuid, uuid, uuid, text, boolean) to service_role;
grant execute on function remove_pick_link(uuid, uuid, text) to service_role;
grant execute on function save_picked_expense(text, text, uuid, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb) to service_role;

commit;
