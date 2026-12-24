import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SQL } from "bun";
import { ROOT } from "../../scripts/local-stack";
import { withEmptyProjects } from "../support/throwaway";

const MIGRATIONS = join(ROOT, "supabase/migrations");
const files = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith(".sql"))
  .sort();

/** Run a file the way the SQL editor does: all of it at once. */
const runFile = (db: SQL, path: string) => db.unsafe(readFileSync(path, "utf8")).simple();
async function migrate(db: SQL, names: string[]) {
  for (const name of names) {
    await runFile(db, join(MIGRATIONS, name)).catch((err: Error) => {
      throw new Error(`${name}: ${err.message}`, { cause: err });
    });
  }
}

/** What people had before there were several groups (003): archived members, categories the app doesn't know, and a lot of history. */
async function fillSingleGroup(db: SQL) {
  await db`update settings set group_name = 'Old flat', currency = 'EUR', simplify_debts = false`;
  await db`insert into auth.users (id, email) select gen_random_uuid(), 'person' || n || '@example.com' from generate_series(1, 8) n`;
  await db`
    insert into members (name, archived, email, auth_user_id, created_at)
    select 'Person ' || n, n > 6, u.email, u.id, now() - interval '900 days' + n * interval '1 day'
      from generate_series(1, 8) n join auth.users u on u.email = 'person' || n || '@example.com'`;
  // Shared by two to eight people, the first ones of a list that starts somewhere else each time. Odd cents go to the first.
  await db`
    with people as (select array_agg(id order by name) as ids from members),
         planned as (
           select n, ids, (n * 7919) % 50000 + 1 as cents, n % 7 + 2 as sharing,
                  (array['food', 'rent', 'general', 'pets', 'Food', '', 'gifts'])[n % 7 + 1] as category,
                  (array['equal', 'exact', 'percent', 'shares'])[n % 4 + 1] as split
             from people, generate_series(1, 1500) n)
    select save_expense(null, 'Expense ' || n, cents, ids[n % 8 + 1], category, split, current_date - n % 800, case when n % 3 = 0 then 'Note ' || n end,
             (select jsonb_agg(jsonb_build_object('member_id', ids[(n + i) % 8 + 1], 'share_cents', cents / sharing + (i < cents % sharing)::int, 'input_value', i + 0.5))
                from generate_series(0, sharing - 1) i),
             'expense_added', 'Added ' || n, 'Person 1', cents)
      from planned`;
  await db`
    with people as (select array_agg(id order by name) as ids from members)
    insert into payments (from_member, to_member, amount_cents, payment_date, note)
    select ids[n % 8 + 1], ids[(n + n % 7 + 1) % 8 + 1], (n * 104729) % 30000 + 1, current_date - n % 700, case when n % 2 = 0 then 'Payment ' || n end
      from people, generate_series(1, 600) n`;
}

/** Everything someone would miss, in a form that reads the same before and after. */
async function contents(db: SQL) {
  const [row] = await db`
    select (select jsonb_agg(jsonb_build_array(id, name, color, archived, auth_user_id, email, created_at) order by id) from members) as members,
           (select jsonb_agg(jsonb_build_array(id, description, amount_cents, split_type, expense_date, notes, created_at, updated_at) order by id) from expenses) as expenses,
           (select jsonb_agg(jsonb_build_array(expense_id, member_id, share_cents, input_value) order by expense_id, member_id) from expense_splits) as splits,
           (select jsonb_agg(jsonb_build_array(id, from_member, to_member, amount_cents, payment_date, note, created_at) order by id) from payments) as payments,
           (select jsonb_agg(jsonb_build_array(id, kind, message, actor_name, amount_cents, created_at) order by id) from activity) as activity`;
  return row as Record<string, unknown[]>;
}

/** Everything a migration can define, one row each. `db` is empty apart from what Supabase provides, so there's nothing else in it. */
async function schemaOf(db: SQL): Promise<Record<string, string>> {
  const rows: { name: string; definition: string }[] = await db`
    with objects as (select * from pg_class where relnamespace = 'public'::regnamespace and relkind <> 'i'),
         functions as (select * from pg_proc where pronamespace = 'public'::regnamespace),
         grants as (
           select 'relation ' || relname as name, coalesce(relacl, acldefault(case relkind when 'S' then 's' else 'r' end::"char", relowner)) as acl from objects
           union all select 'function ' || oid::regprocedure, coalesce(proacl, acldefault('f', proowner)) from functions)
    select 'relation ' || relname as name, concat_ws(' ', relkind, 'rls:', relrowsecurity, relforcerowsecurity, obj_description(oid, 'pg_class')) as definition from objects
    union all
    select 'column ' || o.relname || '.' || a.attname,
           concat_ws(' ', '#' || row_number() over (partition by o.oid order by a.attnum), format_type(a.atttypid, a.atttypmod), case when a.attnotnull then 'not null' end,
                     'default ' || pg_get_expr(d.adbin, d.adrelid), nullif(a.attidentity, ''), nullif(a.attgenerated, ''), col_description(o.oid, a.attnum))
      from objects o join pg_attribute a on a.attrelid = o.oid and a.attnum > 0 and not a.attisdropped
      left join pg_attrdef d on d.adrelid = o.oid and d.adnum = a.attnum
    union all
    select 'constraint ' || conrelid::regclass || '.' || conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace
    union all select 'index ' || indexname, indexdef from pg_indexes where schemaname = 'public'
    union all select 'trigger ' || tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) from pg_trigger where not tgisinternal and tgrelid in (select oid from objects)
    union all select 'policy ' || schemaname || '.' || tablename || '.' || policyname, concat_ws(' ', permissive, roles, cmd, qual, with_check) from pg_policies
    union all select 'function ' || oid::regprocedure, pg_get_functiondef(oid) from functions
    union all
    select 'grants on ' || name, string_agg(grantee, ' | ' order by grantee)
      from (select g.name, coalesce(nullif(x.grantee, 0)::regrole::text, 'public') || ': ' || string_agg(x.privilege_type, ', ' order by x.privilege_type) as grantee
              from grants g, aclexplode(g.acl) x group by g.name, x.grantee) as one
     group by name
    union all select 'bucket ' || id, (to_jsonb(b) - 'created_at' - 'updated_at')::text from storage.buckets b`;
  return Object.fromEntries(rows.map((r) => [r.name, r.definition]));
}

test("upgrading an old database changes nobody's balance, and ends with the same schema as a new one", async () => {
  await withEmptyProjects(async (create) => {
    const [upgraded, fresh] = [await create(), await create()];
    const start = files.findIndex((name) => name.startsWith("004_"));
    await migrate(upgraded, files.slice(0, start));
    await fillSingleGroup(upgraded);
    const before = await contents(upgraded);
    expect(["members", "expenses", "payments", "activity"].map((key) => before[key].length)).toEqual([8, 1500, 600, 1500]);
    // How the app worked it out back then.
    const balances: { id: string; auth_user_id: string; net: string }[] = await upgraded`
      select m.id, m.auth_user_id,
             (select coalesce(sum(amount_cents), 0) from expenses where paid_by = m.id) - (select coalesce(sum(share_cents), 0) from expense_splits where member_id = m.id)
             + (select coalesce(sum(amount_cents), 0) from payments where from_member = m.id) - (select coalesce(sum(amount_cents), 0) from payments where to_member = m.id) as net
        from members m order by m.name`;
    expect(balances.reduce((sum, b) => sum + Number(b.net), 0)).toBe(0);
    expect(new Set(balances.map((b) => b.net)).size).toBe(8);

    await migrate(upgraded, files.slice(start));
    expect(await contents(upgraded)).toEqual(before);
    expect([...(await upgraded`select name, currency, simplify_debts from groups`)]).toEqual([{ name: "Old flat", currency: "EUR", simplify_debts: false }]);
    const categories = await upgraded`select category, count(*)::int as count from expenses group by 1 order by 1`;
    expect(Object.fromEntries(categories.map((c: { category: string; count: number }) => [c.category, c.count]))).toEqual({
      food: 214,
      rent: 215,
      gifts: 214,
      general: 857,
    });
    // The group list only shows balances to people who are still there.
    await upgraded`update members set archived = false`;
    for (const { auth_user_id, net } of balances) {
      expect([...(await upgraded`select member_count::int, net_cents from my_groups(${auth_user_id})`)]).toEqual([{ member_count: 8, net_cents: net }]);
    }

    await runFile(fresh, join(ROOT, "supabase/schema.sql"));
    const expected = await schemaOf(fresh);
    expect(Object.keys(expected).length).toBeGreaterThan(100);
    expect(await schemaOf(upgraded)).toEqual(expected);
  });
});
