-- Expenses that are sent again, because the answer got lost or they were added without a connection, are saved only once.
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

-- Add an expense that has an id from the device it was entered on. If the group has one with that id, nothing is saved, also if that one was changed or deleted
-- since. Returns {"id": "…", "added": true}, or for one that was there "added": false, whether it was sent with the same contents, and whether it's deleted now.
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
  select jsonb_build_object('id', id, 'added', false, 'same', sent_contents = p_sent_contents, 'deleted', deleted_at is not null) into v_found
    from expenses where group_id = p_group_id and sent_id = p_sent_id;
  if found then
    return v_found;
  end if;

  perform lock_currency(p_group_id, p_currency);
  v_id := save_expense(p_group_id, null, p_kind, p_description, p_amount_cents, p_payers, p_category, p_split_type, p_expense_date, p_notes, p_splits,
                       p_activity_kind, p_activity_message, p_actor_name, p_activity_amount_cents, p_bill, p_original);
  update expenses set sent_id = p_sent_id, sent_contents = p_sent_contents where group_id = p_group_id and id = v_id;
  return jsonb_build_object('id', v_id, 'added', true);
end;
$$;

revoke execute on function add_expense(uuid, text, text, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) from public, anon, authenticated;
grant execute on function add_expense(uuid, text, text, uuid, text, text, bigint, jsonb, text, text, date, text, jsonb, text, text, text, bigint, jsonb, jsonb) to service_role;

commit;
