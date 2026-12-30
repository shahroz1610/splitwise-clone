-- Live updates: whoever has a group open is told that something in it changed, and loads it again. What's sent is empty: no amount, no name, not what it was.
--
-- It goes through Supabase Realtime, on a private channel for each group. Browsers can only listen, and only to groups they're in.
--
-- Requires 021. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it, and the one after it works without it, only not live.

begin;

-- Tell whoever listens to the groups in `changed` that something in them did. They get it once this is committed, so what they load then has the change. Of several
-- changes in one transaction they're told once. It's for statements, not rows, because an import writes thousands. Nothing about it may get in the way of what's being saved:
-- if Realtime isn't there, or is busy with its table for longer than a moment, nobody is told. They see the change when they come back to the page.
create function tell_listeners()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '200ms'
as $$
declare
  v_told text := coalesce(current_setting('splitwisely.told', true), '');
  v_group uuid;
begin
  for v_group in select distinct group_id from changed loop
    continue when strpos(v_told, v_group::text) > 0;
    v_told := v_told || ' ' || v_group;
    -- Until the end of the transaction. Also if it doesn't work below, so that this waits only once.
    perform set_config('splitwisely.told', v_told, true);
    begin
      perform realtime.send('{}'::jsonb, 'changed', 'group:' || v_group, true);
    exception when others then
      raise warning 'Nobody was told about a change: %', sqlerrm;
    end;
  end loop;
  return null;
end;
$$;

-- Nearly everything that changes a group is in its activity. The rest of what the app shows is below. Notifications on or off only matter to whoever changed that.
create trigger tell_listeners after insert on activity
  referencing new table as changed for each statement execute function tell_listeners();
create trigger tell_listeners_deleted after delete on comments
  referencing old table as changed for each statement execute function tell_listeners();
create trigger tell_listeners_picked after insert on picks
  referencing new table as changed for each statement execute function tell_listeners();
create trigger tell_listeners_unpicked after delete on picks
  referencing old table as changed for each statement execute function tell_listeners();
-- A date that already had its expense is passed over without a word.
create trigger tell_listeners_moved_on after update on schedules
  referencing new table as changed for each statement execute function tell_listeners();

-- Whether whoever asks may listen to this channel: it's the one of a group they're in, and they're still signed in. No for everything else, whether there's such a
-- group or not. The topic is only compared, so it can be anything. It runs as its owner because browsers can't read any of these tables.
create function may_listen(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.members m where m.auth_user_id = auth.uid() and not m.archived and 'group:' || m.group_id = p_topic)
         and public.is_live_session(auth.uid(), (auth.jwt() ->> 'session_id')::uuid);
$$;

revoke execute on function tell_listeners() from public, anon, authenticated;
grant execute on function tell_listeners() to service_role;
revoke execute on function may_listen(text) from public, anon;
grant execute on function may_listen(text) to authenticated, service_role;

-- The only policy there is. Without one for inserts, no browser can send anything.
create policy "People in a group hear that it changed" on realtime.messages
  for select to authenticated using (extension = 'broadcast' and public.may_listen((select realtime.topic())));

commit;
