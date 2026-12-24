-- One default split per group, which new expenses start out with. Existing groups start without one.
--
-- Requires 005. Runs in one transaction: if anything fails, nothing changes. Running it twice fails without touching data.
-- The app version before this one keeps working on it.

begin;

alter table groups
  -- How new expenses start out: {"split_type": "percent", "entries": [{"member_id": "…", "value": 60}, …]}. The app checks
  -- the people and values when it's saved, and ignores it while someone in it isn't active.
  add column default_split jsonb constraint groups_default_split_check check (
    default_split is null
    or coalesce(default_split ->> 'split_type' in ('equal', 'percent', 'shares') and jsonb_typeof(default_split -> 'entries') = 'array', false)
  );

commit;
