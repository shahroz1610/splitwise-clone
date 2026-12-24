-- Expenses that repeat.
--
-- Requires 011. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it, but doesn't create the expenses that are due.

begin;

-- When each occurrence of something that repeats is, counting from 0. Always worked out from the start, so what starts on the 31st is on the
-- last day of shorter months and then on the 31st again, and the same goes for 29 February. The only place that decides it.
create or replace function occurrence_date(p_start date, p_frequency text, p_number int)
returns date
language sql
immutable
as $$
  select (p_start + p_number * case p_frequency when 'weekly' then interval '7 days'
                                                when 'fortnightly' then interval '14 days'
                                                when 'monthly' then interval '1 month'
                                                when 'yearly' then interval '1 year' end)::date;
$$;

-- Expenses that repeat. A schedule has everything an expense has, and create_due_expenses makes one from it on each date.
create table schedules (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references groups (id),
  kind text not null check (kind in ('expense', 'income')),
  description text not null check (char_length(description) between 1 and 120),
  amount_cents bigint not null check (amount_cents > 0),
  category text not null,
  split_type text not null check (split_type in ('equal', 'exact', 'percent', 'shares')),
  notes text,
  frequency text not null check (frequency in ('weekly', 'fortnightly', 'monthly', 'yearly')),
  start_date date not null,
  -- Which occurrence comes next, and when that is.
  next_number int not null default 0 check (next_number >= 0),
  next_date date not null generated always as (occurrence_date(start_date, frequency, next_number)) stored,
  -- The last day there can be one.
  end_date date,
  -- Of the browser that made it. It says when a day starts.
  time_zone text not null,
  -- Set when someone stops it. It's kept because its expenses refer to it.
  stopped_at timestamptz,
  created_at timestamptz not null default now(),
  constraint schedules_category_fkey foreign key (group_id, category) references categories (group_id, id),
  -- Target for the composite foreign keys.
  unique (group_id, id)
);

-- As for expenses. Gone once the schedule is stopped.
create table schedule_payers (
  group_id uuid not null,
  schedule_id uuid not null,
  member_id uuid not null,
  paid_cents bigint not null check (paid_cents > 0),
  primary key (schedule_id, member_id),
  constraint schedule_payers_schedule_fkey foreign key (group_id, schedule_id) references schedules (group_id, id) on delete cascade,
  constraint schedule_payers_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);

create table schedule_splits (
  group_id uuid not null,
  schedule_id uuid not null,
  member_id uuid not null,
  share_cents bigint not null check (share_cents >= 0),
  input_value numeric,
  primary key (schedule_id, member_id),
  constraint schedule_splits_schedule_fkey foreign key (group_id, schedule_id) references schedules (group_id, id) on delete cascade,
  constraint schedule_splits_member_fkey foreign key (group_id, member_id) references members (group_id, id)
);

alter table expenses
  -- The schedule it was made from, if any, and for which date. That stays the same when someone changes the date of the expense, or
  -- deletes it, so an occurrence is only ever created once.
  add column schedule_id uuid,
  add column occurrence_date date,
  add constraint expenses_schedule_fkey foreign key (group_id, schedule_id) references schedules (group_id, id),
  add constraint expenses_occurrence_check check ((schedule_id is null) = (occurrence_date is null)),
  add constraint expenses_occurrence_key unique (schedule_id, occurrence_date);

create index schedules_category_idx on schedules (group_id, category);
create index schedules_next_idx on schedules (next_date) where stopped_at is null;
create index schedule_payers_member_idx on schedule_payers (group_id, member_id);
create index schedule_splits_member_idx on schedule_splits (group_id, member_id);

alter table schedules enable row level security;
alter table schedule_payers enable row level security;
alter table schedule_splits enable row level security;

-- Newer Supabase projects don't give the API roles access to new tables. The server needs it; browsers never do.
revoke all on table schedules, schedule_payers, schedule_splits from anon, authenticated;
grant select, insert, update, delete on table schedules, schedule_payers, schedule_splits to service_role;

-- What day it is somewhere, or null if the time zone isn't known. An update of Postgres can drop a name that was fine before, and then one
-- schedule mustn't break everything that looks at it.
create or replace function local_date(p_time_zone text, p_now timestamptz)
returns date
language plpgsql
stable
as $$
begin
  return (p_now at time zone p_time_zone)::date;
exception when invalid_parameter_value then
  return null;
end;
$$;

-- The number of the first occurrence on a date or after it.
create or replace function next_occurrence(p_start date, p_frequency text, p_date date)
returns int
language sql
immutable
as $$
  -- The last one that can be before it, or the first of all.
  select n + (occurrence_date(p_start, p_frequency, n) < p_date)::int
    from (select greatest(0, case p_frequency
                               when 'weekly' then (p_date - p_start) / 7
                               when 'fortnightly' then (p_date - p_start) / 14
                               when 'monthly' then (extract(year from p_date) - extract(year from p_start)) * 12 + extract(month from p_date) - extract(month from p_start)
                               when 'yearly' then extract(year from p_date) - extract(year from p_start) end)::int as n) as before;
$$;

-- Whether an occurrence should be there by now. A day starts at midnight in the schedule's own time zone. Never if that isn't known.
create or replace function schedule_is_due(p_schedule schedules, p_now timestamptz)
returns boolean
language sql
stable
as $$
  select p_schedule.stopped_at is null
     and coalesce(p_schedule.next_date <= local_date(p_schedule.time_zone, p_now), false)
     and (p_schedule.end_date is null or p_schedule.next_date <= p_schedule.end_date);
$$;

-- Whether a group has any. The API can read this like a column of groups.
create or replace function has_due_expenses(p_group groups)
returns boolean
language sql
stable
as $$
  select exists (select 1 from schedules s where s.group_id = p_group.id and schedule_is_due(s, now()));
$$;

-- All groups that have any, for the daily run.
create or replace function groups_with_due_expenses()
returns uuid[]
language sql
stable
as $$
  -- The first condition is for the index: nowhere is it more than 14 hours later than UTC.
  select coalesce(array_agg(distinct s.group_id), '{}') from schedules s
   where s.stopped_at is null and s.next_date <= ((now() + interval '14 hours') at time zone 'UTC')::date and schedule_is_due(s, now());
$$;

drop function my_groups(uuid);
-- Someone's net balance in a group: paid - shares, the other way round for income, + payments sent - payments received. Positive means they
-- get money back. Deleted expenses and payments don't count.
create or replace function member_net(p_group_id uuid, p_member_id uuid)
returns bigint
language sql
stable
as $$
  select ( (select coalesce(sum(expense_sign(e.kind) * p.paid_cents), 0) from expense_payers p join expenses e on e.id = p.expense_id where p.group_id = p_group_id and p.member_id = p_member_id and e.deleted_at is null)
         - (select coalesce(sum(expense_sign(e.kind) * s.share_cents), 0) from expense_splits s join expenses e on e.id = s.expense_id where s.member_id = p_member_id and e.deleted_at is null)
         + (select coalesce(sum(p.amount_cents), 0) from payments p where p.group_id = p_group_id and p.from_member = p_member_id and p.deleted_at is null)
         - (select coalesce(sum(p.amount_cents), 0) from payments p where p.group_id = p_group_id and p.to_member = p_member_id and p.deleted_at is null)
         )::bigint;
$$;

-- Groups an account is an active member of, with that member's net balance in each. With has_due, there are expenses to create first, see create_due_expenses.
create function my_groups(p_auth_user_id uuid)
returns table (id uuid, name text, currency text, member_count bigint, net_cents bigint, has_due boolean)
language sql
stable
as $$
  select g.id,
         g.name,
         g.currency,
         (select count(*) from members o where o.group_id = g.id and not o.archived),
         member_net(g.id, m.id),
         has_due_expenses(g)
    from members m
    join groups g on g.id = m.group_id
   where m.auth_user_id = p_auth_user_id
     and not m.archived
   order by lower(g.name), g.id;
$$;

-- Remove a category and move its expenses to 'general', and the ones that repeat, in one transaction. Deleted ones move too, so that
-- they can still be restored. Returns how many expenses moved, not counting those.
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
  update schedules set category = 'general' where group_id = p_group_id and category = p_id;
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

-- Everyone in a group who is on an expense or payment, or on an expense that repeats, or has commented on one. Deleted ones count:
-- restoring them needs the people on them.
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
          union select member_id from comments where group_id = p_group_id
          union select member_id from schedule_payers where group_id = p_group_id
          union select member_id from schedule_splits where group_id = p_group_id) as involved;
$$;

-- Why no expenses can be made from a schedule at the moment, or null if they can. It's paused for as long as that's so: someone else
-- would have to pay the part of whoever left, and nobody agreed on that.
create or replace function schedule_problem(p_id uuid)
returns text
language sql
stable
as $$
  select case
           when gone.names is not null then gone.names || case gone.n when 1 then ' is' else ' are' end || ' no longer in the group'
           when s.amount_cents is distinct from (select sum(paid_cents) from schedule_payers where schedule_id = s.id)
             or s.amount_cents is distinct from (select sum(share_cents) from schedule_splits where schedule_id = s.id)
             then 'its payers or its split no longer add up to the amount'
           when local_date(s.time_zone, now()) is null then 'its time zone “' || s.time_zone || '” isn''t known any more'
         end
    from schedules s,
         lateral (select string_agg(m.name, ' and ' order by m.name) as names, count(*) as n
                    from members m
                   where m.group_id = s.group_id and m.archived
                     and m.id in (select member_id from schedule_payers where schedule_id = s.id
                                  union select member_id from schedule_splits where schedule_id = s.id)) as gone
   where s.id = p_id;
$$;

-- How many occurrences of a schedule should be there by now but aren't, and since when.
create or replace function missing_occurrences(p_schedule schedules, out p_count int, out p_since date)
language sql
stable
as $$
  select count(*)::int, min(due.d)
    from (select occurrence_date(p_schedule.start_date, p_schedule.frequency, n) as d
            from generate_series(p_schedule.next_number,
                                 next_occurrence(p_schedule.start_date, p_schedule.frequency,
                                                 least(local_date(p_schedule.time_zone, now()), p_schedule.end_date) + 1) - 1) as n) as due
   where not exists (select 1 from expenses e where e.schedule_id = p_schedule.id and e.occurrence_date = due.d);
$$;

-- Stop a change to a schedule that would lose occurrences which should be there by now. Not while it's paused: those are left
-- out anyway. With p_skipped that has to have happened too, for when it's about to go on.
create or replace function require_created(p_schedule schedules, p_skipped boolean default false)
returns void
language plpgsql
stable
as $$
begin
  if schedule_is_due(p_schedule, now()) and (p_skipped or schedule_problem(p_schedule.id) is null) then
    raise exception 'Some occurrences of “%” still have to be created', p_schedule.description
      using errcode = 'DUE01', detail = (select row_to_json(m) from missing_occurrences(p_schedule) as m);
  end if;
end;
$$;

-- Create the expenses that are due in a group, each together with its activity entry. Several calls at once wait for each other here, so
-- that each occurrence is only created once; that's also what the unique key on expenses is for. At most 60 at a time: with `more` there
-- are others, and the next call goes on from there. `created` has the new ids, and `failed` the error for each schedule that had one, with its code: it
-- keeps its occurrences for later, and the other schedules go on. While a schedule is paused its occurrences are skipped, so that they don't all come at once later.
create or replace function create_due_expenses(p_group_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
as $$
declare
  v_schedule schedules;
  v_problem text;
  v_first date;
  v_skipped int;
  v_id uuid;
  v_done int := 0;
  v_done_before int;
  v_created uuid[] := '{}';
  v_created_before uuid[];
  v_failed jsonb := '{}';
begin
  -- Categories, then schedules, then expenses: every function locks them in this order, so that none of them wait for each other for good.
  perform 1 from categories where group_id = p_group_id order by id for key share;
  for v_schedule in
    select * from schedules s where s.group_id = p_group_id and schedule_is_due(s, p_now) order by s.id for update
  loop
    v_done_before := v_done;
    v_created_before := v_created;
    begin
      v_problem := schedule_problem(v_schedule.id);
      v_first := v_schedule.next_date;
      v_skipped := 0;
      while schedule_is_due(v_schedule, p_now) and v_done < 60 loop
        if v_problem is not null then
          v_skipped := v_skipped + 1;
        else
          v_done := v_done + 1;
          -- It can be there if someone changed the schedule to a date it already had.
          if not exists (select 1 from expenses where schedule_id = v_schedule.id and occurrence_date = v_schedule.next_date) then
            v_id := save_expense(
              p_group_id, null, v_schedule.kind, v_schedule.description, v_schedule.amount_cents,
              (select jsonb_agg(jsonb_build_object('member_id', member_id, 'paid_cents', paid_cents)) from schedule_payers where schedule_id = v_schedule.id),
              v_schedule.category, v_schedule.split_type, v_schedule.next_date, v_schedule.notes,
              (select jsonb_agg(jsonb_build_object('member_id', member_id, 'share_cents', share_cents, 'input_value', input_value)) from schedule_splits where schedule_id = v_schedule.id),
              'expense_repeated',
              'Added ' || case v_schedule.kind when 'income' then 'money back ' else '' end || '“' || v_schedule.description || '” — '
                || to_char(v_schedule.amount_cents / 100.0, 'FM999,999,999,999,990.00') || ' ' || (select currency from groups where id = p_group_id)
                || ', which repeats every ' || case v_schedule.frequency when 'weekly' then 'week' when 'fortnightly' then '2 weeks' when 'monthly' then 'month' else 'year' end,
              null, v_schedule.amount_cents);
            update expenses set schedule_id = v_schedule.id, occurrence_date = v_schedule.next_date where id = v_id;
            v_created := v_created || v_id;
          end if;
        end if;
        update schedules set next_number = next_number + 1 where id = v_schedule.id returning * into v_schedule;
      end loop;
      if v_skipped > 0 then
        insert into activity (group_id, kind, message)
        values (p_group_id, 'schedule_skipped',
                'Skipped “' || v_schedule.description || '” ' || case v_skipped when 1 then 'on ' || to_char(v_first, 'FMDD Mon YYYY') else v_skipped || ' times' end
                  || ', because ' || v_problem);
      end if;
    exception when others then
      -- The database has undone what this call did for this one.
      v_done := v_done_before;
      v_created := v_created_before;
      v_failed := v_failed || jsonb_build_object(v_schedule.id, jsonb_build_object('code', sqlstate, 'message', sqlerrm));
    end;
  end loop;
  return jsonb_build_object('created', to_jsonb(v_created), 'failed', v_failed, 'more', exists (
    select 1 from schedules s where s.group_id = p_group_id and schedule_is_due(s, p_now) and not v_failed ? s.id::text));
end;
$$;

-- Create a schedule, or change it for the occurrences still to come, together with its activity entry. Returns null if the group doesn't
-- have it, or it's stopped. p_date is the first occurrence, or the next one when changing it; null leaves the dates as they are. When
-- changing it, p_time_zone is only for one whose own isn't known any more.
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
  p_activity_message text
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
           frequency = p_frequency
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

-- Stop a schedule for good, together with its activity entry. The expenses made from it stay. Returns false if the group doesn't have it,
-- or it's already stopped. What's due has to be created first, unless p_give_up says to leave it out because that doesn't work. Then the
-- activity entry says what's missing.
create or replace function stop_schedule(p_group_id uuid, p_id uuid, p_actor_name text, p_give_up boolean default false)
returns boolean
language plpgsql
as $$
declare
  v_schedule schedules;
  v_count int := 0;
  v_since date;
begin
  select * into v_schedule from schedules where group_id = p_group_id and id = p_id and stopped_at is null for update;
  if v_schedule.id is null then
    return false;
  end if;
  if not p_give_up then
    perform require_created(v_schedule);
  elsif schedule_is_due(v_schedule, now()) and schedule_problem(p_id) is null then
    select p_count, p_since into v_count, v_since from missing_occurrences(v_schedule);
  end if;
  update schedules set stopped_at = now() where id = p_id;
  -- Not needed any more, and they'd keep people from being deleted.
  delete from schedule_payers where schedule_id = p_id;
  delete from schedule_splits where schedule_id = p_id;
  insert into activity (group_id, kind, message, actor_name)
  values (p_group_id, 'schedule_stopped', 'Stopped repeating “' || v_schedule.description || '”'
            || case v_count when 0 then ''
                            when 1 then ', although the expense of ' || to_char(v_since, 'FMDD Mon YYYY') || ' couldn''t be added'
                            else ', although ' || v_count || ' expenses since ' || to_char(v_since, 'FMDD Mon YYYY') || ' couldn''t be added' end,
          p_actor_name);
  return true;
end;
$$;

-- Archive someone, or bring them back. Returns false, and changes nothing, if they'd be archived without being settled up. Either way it
-- changes which schedules are paused, so what's due from the ones they're on has to be created before, or skipped if they were paused.
create or replace function set_archived(p_group_id uuid, p_id uuid, p_archived boolean)
returns boolean
language plpgsql
as $$
declare
  v_schedule schedules;
begin
  for v_schedule in
    select * from schedules s
     where s.group_id = p_group_id and s.stopped_at is null
       and s.id in (select schedule_id from schedule_payers where group_id = p_group_id and member_id = p_id
                    union select schedule_id from schedule_splits where group_id = p_group_id and member_id = p_id)
     order by s.id for update
  loop
    perform require_created(v_schedule, not p_archived);
  end loop;
  if p_archived and member_net(p_group_id, p_id) <> 0 then
    return false;
  end if;
  update members set archived = p_archived where group_id = p_group_id and id = p_id;
  return true;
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
           'split_type', s.split_type, 'notes', s.notes, 'frequency', s.frequency, 'next_date', s.next_date, 'end_date', s.end_date,
           'ended', coalesce(s.next_date > s.end_date, false), 'problem', schedule_problem(s.id),
           'payers', (select coalesce(jsonb_agg(jsonb_build_object('member_id', member_id, 'paid_cents', paid_cents) order by paid_cents desc, member_id), '[]')
                        from schedule_payers where schedule_id = s.id),
           'splits', (select coalesce(jsonb_agg(jsonb_build_object('member_id', member_id, 'share_cents', share_cents, 'input_value', input_value)), '[]')
                        from schedule_splits where schedule_id = s.id)
         ) order by coalesce(s.next_date > s.end_date, false), s.next_date, s.created_at, s.id), '[]')
    from schedules s
   where s.group_id = p_group_id and s.stopped_at is null;
$$;

-- Only the server (service role) may call these.
revoke execute on function my_groups(uuid) from public, anon, authenticated;
revoke execute on function occurrence_date(date, text, int) from public, anon, authenticated;
revoke execute on function schedule_is_due(schedules, timestamptz) from public, anon, authenticated;
revoke execute on function has_due_expenses(groups) from public, anon, authenticated;
revoke execute on function groups_with_due_expenses() from public, anon, authenticated;
revoke execute on function schedule_problem(uuid) from public, anon, authenticated;
revoke execute on function create_due_expenses(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function save_schedule(uuid, uuid, text, text, bigint, jsonb, text, text, text, jsonb, text, date, date, text, text, text) from public, anon, authenticated;
revoke execute on function local_date(text, timestamptz) from public, anon, authenticated;
revoke execute on function next_occurrence(date, text, date) from public, anon, authenticated;
revoke execute on function member_net(uuid, uuid) from public, anon, authenticated;
revoke execute on function require_created(schedules, boolean) from public, anon, authenticated;
revoke execute on function set_archived(uuid, uuid, boolean) from public, anon, authenticated;
revoke execute on function missing_occurrences(schedules) from public, anon, authenticated;
revoke execute on function stop_schedule(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke execute on function list_schedules(uuid) from public, anon, authenticated;
grant execute on function my_groups(uuid) to service_role;
grant execute on function occurrence_date(date, text, int) to service_role;
grant execute on function schedule_is_due(schedules, timestamptz) to service_role;
grant execute on function has_due_expenses(groups) to service_role;
grant execute on function groups_with_due_expenses() to service_role;
grant execute on function schedule_problem(uuid) to service_role;
grant execute on function create_due_expenses(uuid, timestamptz) to service_role;
grant execute on function save_schedule(uuid, uuid, text, text, bigint, jsonb, text, text, text, jsonb, text, date, date, text, text, text) to service_role;
grant execute on function local_date(text, timestamptz) to service_role;
grant execute on function next_occurrence(date, text, date) to service_role;
grant execute on function member_net(uuid, uuid) to service_role;
grant execute on function require_created(schedules, boolean) to service_role;
grant execute on function set_archived(uuid, uuid, boolean) to service_role;
grant execute on function missing_occurrences(schedules) to service_role;
grant execute on function stop_schedule(uuid, uuid, text, boolean) to service_role;
grant execute on function list_schedules(uuid) to service_role;

commit;
