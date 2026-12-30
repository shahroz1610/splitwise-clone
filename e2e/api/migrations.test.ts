import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SQL } from "bun";
import { ROOT } from "../../scripts/local-stack";
import { sql } from "../support/database";
import { withEmptyProjects } from "../support/throwaway";

// Dropping a database waits for the disk, which can take longer than all of the migrations.
setDefaultTimeout(120_000);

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

/** The ones every group starts with. Expenses with any other category are moved to General, as the README says. */
const CATEGORIES = ["general", "food", "groceries", "rent", "utilities", "transport", "travel", "entertainment", "shopping", "health", "gifts"];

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
    select 'constraint ' || conrelid::regclass || '.' || conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace and conrelid <> 0
    union all select 'index ' || indexname, indexdef from pg_indexes where schemaname = 'public'
    union all select 'trigger ' || tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) from pg_trigger where not tgisinternal and tgrelid in (select oid from objects)
    union all select 'policy ' || schemaname || '.' || tablename || '.' || policyname, concat_ws(' ', permissive, roles, cmd, qual, with_check) from pg_policies
    union all select 'function ' || oid::regprocedure, pg_get_functiondef(oid) from functions
    union all select 'view ' || relname, pg_get_viewdef(oid) from objects where relkind in ('v', 'm')
    union all
    -- Not the ones that come with each table, nor arrays.
    select 'type ' || t.typname,
           concat_ws(' ', t.typtype, (select string_agg(enumlabel, ', ' order by enumsortorder) from pg_enum where enumtypid = t.oid),
                     case when t.typbasetype <> 0 then format_type(t.typbasetype, t.typtypmod) end, case when t.typnotnull then 'not null' end, t.typdefault,
                     (select string_agg(pg_get_constraintdef(c.oid), ' ' order by c.conname) from pg_constraint c where c.contypid = t.oid),
                     (select format_type(r.rngsubtype, null) from pg_range r where r.rngtypid = t.oid))
      from pg_type t
     where t.typnamespace = 'public'::regnamespace and t.typcategory <> 'A' and not exists (select 1 from objects o where o.oid = t.typrelid and o.relkind <> 'c')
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
    // One person paid all of it then.
    const paid: { id: string; category: string; payers: [string, number][] }[] =
      await upgraded`select id, category, jsonb_build_array(jsonb_build_array(paid_by, amount_cents)) as payers from expenses order by id`;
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
    expect(new Set(paid.map((e) => e.category))).toEqual(new Set(["food", "rent", "general", "pets", "Food", "", "gifts"]));
    expect([
      ...(await upgraded`
        select e.id, e.category, (select jsonb_agg(jsonb_build_array(p.member_id, p.paid_cents)) from expense_payers p where p.expense_id = e.id) as payers
          from expenses e order by e.id`),
    ]).toEqual(paid.map((e) => ({ ...e, category: CATEGORIES.includes(e.category) ? e.category : "general" })));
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

// By itself: the next test looks at a leftover that whichever run comes first removes.
test.serial("015 leaves expenses alone, can't be run twice, and takes calls from before it", async () => {
  await withEmptyProjects(async (create) => {
    const db = await create();
    const at = files.findIndex((name) => name.startsWith("015_"));
    const start = files.findIndex((name) => name.startsWith("004_"));
    await migrate(db, files.slice(0, start));
    await fillSingleGroup(db);
    await migrate(db, files.slice(start, at));
    const everything = async () => [await contents(db), [...(await db`select to_jsonb(e) - array['tax_cents', 'tip_cents', 'discount_cents'] as e from expenses e order by id`)]];
    const before = await everything();
    await migrate(db, [files[at]]);
    expect(await everything()).toEqual(before);

    const people: { id: string; group_id: string }[] = await db`select id, group_id from members order by name limit 2`;
    const [{ id }] = await db`select id from expenses order by id limit 1`;
    const save = (split: string, bill: object | null) => db`
      select save_expense(p_group_id => ${people[0].group_id}, p_id => ${id}, p_kind => 'expense', p_description => 'x', p_amount_cents => 100,
        p_payers => ${JSON.stringify([{ member_id: people[0].id, paid_cents: 100 }])}::text::jsonb, p_category => 'food', p_split_type => ${split}, p_expense_date => '2026-01-01', p_notes => null,
        p_splits => ${JSON.stringify(people.map((p) => ({ member_id: p.id, share_cents: 50 })))}::text::jsonb
        ${bill ? db`, p_bill => ${JSON.stringify(bill)}::text::jsonb` : db``})`;
    const items = async () => (await db`select count(*)::int as n from expense_items`)[0].n;
    await save("itemized", { items: [{ name: "Soup", amount_cents: 100, member_ids: people.map((p) => p.id) }] });
    expect(await items()).toBe(1);

    const filled = [await contents(db), await schemaOf(db)];
    await expect(migrate(db, [files[at]])).rejects.toThrow("already exists");
    await db`rollback`;
    expect([await contents(db), await schemaOf(db)]).toEqual(filled);
    expect(await items()).toBe(1);

    await save("equal", null);
    expect(await items()).toBe(0);
  });
});

// By itself, for the same reason.
test.serial("016 leaves what's there alone, can't be run twice, and the version before it can still change and delete everything", async () => {
  await withEmptyProjects(async (create) => {
    const db = await create();
    const at = files.findIndex((name) => name.startsWith("016_"));
    const start = files.findIndex((name) => name.startsWith("004_"));
    await migrate(db, files.slice(0, start));
    await fillSingleGroup(db);
    await migrate(db, files.slice(start, at));
    const people: { id: string; group_id: string }[] = await db`select id, group_id from members order by name limit 2`;
    const group = people[0].group_id;
    const [{ id }] = await db`select id from expenses order by id limit 1`;
    // As the version before this one calls it.
    const save = (split: string, bill: object | null) => db`
      select save_expense(p_group_id => ${group}, p_id => ${id}, p_kind => 'expense', p_description => 'x', p_amount_cents => 100,
        p_payers => ${JSON.stringify([{ member_id: people[0].id, paid_cents: 100 }])}::text::jsonb, p_category => 'food', p_split_type => ${split}, p_expense_date => '2026-01-01', p_notes => null,
        p_splits => ${JSON.stringify([{ member_id: people[0].id, share_cents: 100 }])}::text::jsonb, p_bill => ${bill && JSON.stringify(bill)}::text::jsonb)`;
    const bill = { items: [{ name: "Soup", amount_cents: 100, member_ids: [people[0].id] }] };
    await save("itemized", bill);
    const before = await contents(db);
    await migrate(db, [files[at]]);
    expect(await contents(db)).toEqual(before);

    const [{ id: extra }] = await db`insert into members (group_id, name) values (${group}, 'Extra') returning id`;
    const counts = async () => (await db`select (select count(*)::int from pick_links) as links, (select count(*)::int from picks) as picks`)[0];
    const share = async () => {
      await db`select make_pick_link(${group}, ${id}, ${extra}, 'Extra', false)`;
      await db`insert into picks (group_id, expense_id, item_id, member_id)
               select ${group}, ${id}, i.id, m.id from expense_items i, members m where i.expense_id = ${id} and m.group_id = ${group} and m.id in (${people[1].id}, ${extra})`;
    };
    await share();
    expect(await counts()).toEqual({ links: 1, picks: 2 });

    const filled = [await contents(db), await schemaOf(db)];
    await expect(migrate(db, [files[at]])).rejects.toThrow("already exists");
    await db`rollback`;
    expect([await contents(db), await schemaOf(db)]).toEqual(filled);
    expect(await counts()).toEqual({ links: 1, picks: 2 });

    // Someone with nothing but a link and picks can be deleted, and an item that goes takes its picks along.
    await db`delete from members where id = ${extra}`;
    expect(await counts()).toEqual({ links: 1, picks: 1 });
    await save("itemized", bill);
    expect(await counts()).toEqual({ links: 1, picks: 0 });
    await save("equal", null);
    expect(await counts()).toEqual({ links: 0, picks: 0 });
    await save("itemized", bill);
    await db`select make_pick_link(${group}, ${id}, ${people[0].id}, 'x', false)`;
    await db`select set_deleted(p_group_id => ${group}, p_expense_id => ${id}, p_payment_id => null, p_deleted => true, p_actor_name => 'x', p_activity_message => 'x')`;
    expect(await counts()).toEqual({ links: 0, picks: 0 });
  });
});

// By itself, for the same reason.
test.serial("017 can't be run twice, and counts scans right however many come at once, for each account and in total", async () => {
  await withEmptyProjects(async (create, connectAgain) => {
    const db = await create();
    const at = files.findIndex((name) => name.startsWith("017_"));
    await migrate(db, files.slice(0, at + 1));
    const before = await schemaOf(db);
    await expect(migrate(db, [files[at]])).rejects.toThrow("already exists");
    await db`rollback`;
    expect(await schemaOf(db)).toEqual(before);

    const connections = [db, ...Array.from({ length: 7 }, () => connectAgain(db))];
    const people: { id: string }[] = await db`insert into auth.users (id, email) select gen_random_uuid(), 'scan' || n || '@example.com' from generate_series(1, 6) n returning id`;
    await db`insert into scans values ((now() at time zone 'UTC')::date - 1, ${people[0].id}, 99)`;
    let next = 0;
    const claim = async (person: number, inTotal: number): Promise<string> => (await connections[next++ % 8]`select claim_scan(${people[person].id}, 5, ${inTotal}) as r`)[0].r;
    const count = (results: string[]) => Object.fromEntries(["ok", "account", "total"].map((r) => [r, results.filter((x) => x === r).length]));
    // One account, whose count of yesterday doesn't matter.
    expect(count(await Promise.all(Array.from({ length: 20 }, () => claim(0, 100))))).toEqual({ ok: 5, account: 15, total: 0 });
    // Everyone together, 5 of 18 already gone.
    expect(count(await Promise.all(Array.from({ length: 40 }, (_, i) => claim(1 + (i % 5), 18))))).toMatchObject({ ok: 13 });
    expect(await claim(5, 18)).toMatch(/total|account/);
    expect([...(await db`select sum(count)::int as n, count(distinct day)::int as days from scans`)]).toEqual([{ n: 18, days: 1 }]);
  });
});

// By itself, for the same reason.
test.serial("018 leaves what's there alone, can't be run twice, and the version before it can still change, delete and restore everything", async () => {
  await withEmptyProjects(async (create) => {
    const db = await create();
    const at = files.findIndex((name) => name.startsWith("018_"));
    const start = files.findIndex((name) => name.startsWith("004_"));
    await migrate(db, files.slice(0, start));
    await fillSingleGroup(db);
    await migrate(db, files.slice(start, at));
    const nets = async () => [...(await db`select id, member_net(group_id, id) as net from members order by id`)];
    const before = [await contents(db), await nets()];
    await migrate(db, [files[at]]);
    expect([await contents(db), await nets()]).toEqual(before);
    expect([...(await db`select count(*)::int as n from payment_parts`)]).toEqual([{ n: 0 }]);

    const people: { id: string; group_id: string }[] = await db`select id, group_id from members order by name limit 3`;
    const [payer, debtor, other] = people.map((p) => p.id);
    const group = people[0].group_id;
    // All of these as the version before this one does them.
    const save = async (id: string | null, cents: number): Promise<string> =>
      (
        await db`
      select save_expense(p_group_id => ${group}, p_id => ${id}, p_kind => 'expense', p_description => 'Dinner', p_amount_cents => ${cents},
        p_payers => ${JSON.stringify([{ member_id: payer, paid_cents: cents }])}::text::jsonb, p_category => 'food', p_split_type => 'exact', p_expense_date => '2026-01-01', p_notes => null,
        p_splits => ${JSON.stringify([{ member_id: debtor, share_cents: cents }])}::text::jsonb, p_bill => null) as id`
      )[0].id;
    const setDeleted = async (expense: string | null, payment: string | null, deleted: boolean) =>
      (
        await db`select set_deleted(p_group_id => ${group}, p_expense_id => ${expense}, p_payment_id => ${payment}, p_deleted => ${deleted}, p_actor_name => 'x', p_activity_message => 'x') as done`
      )[0].done;
    const pay = async (cents: number, parts: Record<string, number>): Promise<string> =>
      (
        await db`select save_payment(${group}, null, ${debtor}, ${payer}, ${cents}, '2026-01-02', null,
          ${JSON.stringify(Object.entries(parts).map(([expense_id, amount_cents]) => ({ expense_id, amount_cents })))}::text::jsonb, 'x', 'x') as id`
      )[0].id;
    const parts = async () => [...(await db`select payment_id, expense_id, amount_cents::int as cents from payment_parts order by cents desc`)];

    const expense = await save(null, 1000);
    const payment = await pay(800, { [expense]: 800 });
    const filled = [await contents(db), await schemaOf(db), await parts()];
    await expect(migrate(db, [files[at]])).rejects.toThrow("already exists");
    await db`rollback`;
    expect([await contents(db), await schemaOf(db), await parts()]).toEqual(filled);

    await save(expense, 700);
    expect(await parts()).toEqual([{ payment_id: payment, expense_id: expense, cents: 700 }]);
    expect(await setDeleted(expense, null, true)).toBe(true);
    expect(await setDeleted(expense, null, false)).toBe(true);
    expect(await setDeleted(null, payment, true)).toBe(true);
    const second = await pay(500, { [expense]: 500 });
    expect(await setDeleted(null, payment, false)).toBe(true);
    expect(await parts()).toEqual([
      { payment_id: second, expense_id: expense, cents: 500 },
      { payment_id: payment, expense_id: expense, cents: 200 },
    ]);
    await db`update payments set amount_cents = 100 where id = ${second}`;
    await db`update payments set from_member = ${other} where id = ${payment}`;
    expect(await parts()).toEqual([{ payment_id: second, expense_id: expense, cents: 100 }]);
  });
});

// By itself, for the same reason.
test.serial("019 leaves what's there alone, can't be run twice, and keeps one ID for each account", async () => {
  await withEmptyProjects(async (create) => {
    const db = await create();
    const at = files.findIndex((name) => name.startsWith("019_"));
    const start = files.findIndex((name) => name.startsWith("004_"));
    await migrate(db, files.slice(0, start));
    await fillSingleGroup(db);
    await migrate(db, files.slice(start, at));
    const before = await contents(db);
    await migrate(db, [files[at]]);
    expect(await contents(db)).toEqual(before);

    const [person]: { id: string; group_id: string; auth_user_id: string }[] = await db`select id, group_id, auth_user_id from members where not archived order by name limit 1`;
    const [{ id: session }] = await db`insert into auth.sessions (id, user_id) values (gen_random_uuid(), ${person.auth_user_id}) returning id`;
    const save = async (id: string | null, by = session): Promise<boolean> => (await db`select save_upi_id(${person.auth_user_id}, ${by}, ${id}) as r`)[0].r;
    const seen = async () => (await db`select member_upi_id(${person.group_id}, ${person.id}) as r`)[0].r;
    expect(await save("old@examplebank")).toBe(true);
    // The group is in euros.
    expect(await seen()).toBeNull();
    await db`update groups set currency = 'INR'`;
    // Who has an account already counts as someone everyone knows.
    expect(await seen()).toEqual({ upi_id: "old@examplebank", recent: true, claimed: false });
    await db`update upi_ids set changed_at = now() - interval '8 days'`;
    await save("old@examplebank");
    expect(await seen()).toEqual({ upi_id: "old@examplebank", recent: false, claimed: false });
    // The way the version before this one claims someone.
    await db`update members set auth_user_id = null, email = null where id = ${person.id}`;
    await db`update members set auth_user_id = ${person.auth_user_id}, email = 'a@example.com', avatar_url = null where id = ${person.id} and auth_user_id is null`;
    expect(await seen()).toEqual({ upi_id: "old@examplebank", recent: true, claimed: true });
    // Someone new who joins hasn't taken anyone's place.
    const [account] = await db`insert into auth.users (id, email) values (gen_random_uuid(), 'new@example.com') returning id`;
    expect([...(await db`insert into members (group_id, name, auth_user_id) values (${person.group_id}, 'New', ${account.id}) returning linked_at`)]).toEqual([
      { linked_at: null },
    ]);
    await db`update members set linked_at = null`;
    await save("new@examplebank");
    expect(await seen()).toEqual({ upi_id: "new@examplebank", recent: true, claimed: false });
    // With a sign-in that has ended, or on a project where they can't be seen, it can only be removed.
    for (const ended of [person.id, null]) expect(await save("eve@examplebank", ended)).toBe(false);
    expect((await seen()).upi_id).toBe("new@examplebank");
    expect(await save(null, null)).toBe(true);
    expect(await seen()).toBeNull();
    await save("new@examplebank");

    const filled = [await contents(db), await schemaOf(db)];
    await expect(migrate(db, [files[at]])).rejects.toThrow("already exists");
    await db`rollback`;
    expect([await contents(db), await schemaOf(db)]).toEqual(filled);
    expect((await seen()).upi_id).toBe("new@examplebank");

    // The version before this one knows nothing about it, and an account that's deleted takes it along.
    await db`delete from auth.users where id = ${person.auth_user_id}`;
    expect([...(await db`select count(*)::int as n from upi_ids`)]).toEqual([{ n: 0 }]);
  });
});

// By itself, for the same reason.
test.serial("020 changes no amount, can't be run twice, and takes the calls of the version before it", async () => {
  await withEmptyProjects(async (create) => {
    const db = await create();
    const at = files.findIndex((name) => name.startsWith("020_"));
    const start = files.findIndex((name) => name.startsWith("004_"));
    await migrate(db, files.slice(0, start));
    await fillSingleGroup(db);
    await migrate(db, files.slice(start, at));
    const [{ group, people }]: { group: string; people: string[] }[] = await db`select group_id as group, array_agg(id order by name) as people from members group by group_id`;
    const json = (value: unknown) => JSON.stringify(value);
    // As the version before this one saves an expense that's split by item.
    const save = async (id: string | null, cents: number, item: string | null = null): Promise<string> =>
      (
        await db`
      select save_expense(p_group_id => ${group}, p_id => ${id}, p_kind => 'expense', p_description => 'Dinner', p_amount_cents => ${cents},
        p_payers => ${json([{ member_id: people[0], paid_cents: cents }])}::text::jsonb, p_category => 'food', p_split_type => 'itemized', p_expense_date => '2026-01-01', p_notes => null,
        p_splits => ${json([{ member_id: people[1], share_cents: cents }])}::text::jsonb,
        p_bill => ${json({ items: [{ id: item, name: "Tea", amount_cents: cents, member_ids: [people[1]] }], tax_cents: 0, tip_cents: 0, discount_cents: 0 })}::text::jsonb) as id`
      )[0].id;
    const bill = async (id: string) => (await db`select expense_bill(${group}, ${id}) as bill`)[0].bill;
    const expense = await save(null, 1000);
    const [before, billBefore] = [await contents(db), await bill(expense)];
    await migrate(db, [files[at]]);
    expect([await contents(db), await bill(expense)]).toEqual([before, billBefore]);

    // One that was paid in another currency, which the version before this one then changes.
    const [{ currency }] = await db`select currency from groups`;
    const foreign = { currency: "THB", to: currency, amount: 500, rate: "2" };
    await db`
      select save_expense(${group}, ${expense}, 'expense', 'Dinner', 1000, ${json([{ member_id: people[0], paid_cents: 1000, original_amount: 500 }])}::text::jsonb, 'food', 'itemized', '2026-01-01', null,
        ${json([{ member_id: people[1], share_cents: 1000 }])}::text::jsonb,
        p_bill => ${json({ ...billBefore, items: [{ ...billBefore.items[0], original_amount: 500 }], original_tax_amount: 0, original_tip_amount: 0, original_discount_amount: 0 })}::text::jsonb,
        p_original => ${json(foreign)}::text::jsonb)`;
    expect((await bill(expense)).original.items).toEqual([{ ...billBefore.items[0], amount_cents: 500 }]);
    await expect(db`update groups set currency = 'CHF'`.execute()).rejects.toThrow("paid in another currency");
    const filled = [await contents(db), await schemaOf(db), await bill(expense)];
    await expect(migrate(db, [files[at]])).rejects.toThrow("already exists");
    await db`rollback`;
    expect([await contents(db), await schemaOf(db), await bill(expense)]).toEqual(filled);

    const [{ id: user }] = await db`insert into auth.users (id, email) values (gen_random_uuid(), 'rates@example.com') returning id`;
    await db`insert into rate_lookups values ((now() at time zone 'UTC')::date - 1, ${user}, 99)`;
    const claim = async (inTotal: number) => (await db`select claim_rate(${user}, 3, ${inTotal}) as r`)[0].r;
    expect([await claim(9), await claim(9), await claim(2), await claim(9), await claim(9)]).toEqual(["ok", "ok", "total", "ok", "account"]);
    expect([...(await db`select count from rate_lookups`)]).toEqual([{ count: 3 }]);

    await save(expense, 1000, billBefore.items[0].id);
    const { updated_at, ...now } = await bill(expense);
    expect({ ...now, updated_at: billBefore.updated_at }).toEqual(billBefore);
    expect([...(await db`select original_currency, original_amount, rate from expenses where id = ${expense}`)]).toEqual([
      { original_currency: null, original_amount: null, rate: null },
    ]);
    await db`update groups set currency = 'CHF'`;
  });
});

// By itself, for the same reason.
test.serial("021 changes no expense or payment, can't be run twice, and takes the calls of the version before it", async () => {
  await withEmptyProjects(async (create) => {
    const db = await create();
    const at = files.findIndex((name) => name.startsWith("021_"));
    const start = files.findIndex((name) => name.startsWith("004_"));
    await migrate(db, files.slice(0, start));
    await fillSingleGroup(db);
    await migrate(db, files.slice(start, at));
    const [{ group, people }]: { group: string; people: string[] }[] = await db`select group_id as group, array_agg(id order by name) as people from members group by group_id`;
    const [{ currency }] = await db`select currency from groups`;
    const json = (value: unknown) => JSON.stringify(value);
    const [payers, splits] = [json([{ member_id: people[0], paid_cents: 1000 }]), json([{ member_id: people[1], share_cents: 1000 }])];
    // As the version before this one adds and changes an expense.
    const save = async (id: string | null): Promise<string> =>
      (
        await db`
      select save_expense(p_group_id => ${group}, p_id => ${id}, p_kind => 'expense', p_description => 'Dinner', p_amount_cents => 1000, p_payers => ${payers}::text::jsonb,
        p_category => 'food', p_split_type => 'equal', p_expense_date => '2026-01-01', p_notes => null, p_splits => ${splits}::text::jsonb,
        p_activity_kind => 'expense_added', p_activity_message => 'Added', p_actor_name => 'A', p_activity_amount_cents => 1000) as id`
      )[0].id;
    const add = async (id: string, sentContents: string, inCurrency = currency) =>
      (
        await db`
      select add_expense(p_sent_id => ${id}, p_sent_contents => ${sentContents}, p_currency => ${inCurrency}, p_group_id => ${group}, p_kind => 'expense', p_description => 'Dinner',
        p_amount_cents => 1000, p_payers => ${payers}::text::jsonb, p_category => 'food', p_split_type => 'equal', p_expense_date => '2026-01-01', p_notes => null,
        p_splits => ${splits}::text::jsonb, p_activity_kind => 'expense_added', p_activity_message => 'Added', p_actor_name => 'A', p_activity_amount_cents => 1000,
        p_bill => null, p_original => null) as r`
      )[0].r;

    await save(null);
    const before = await contents(db);
    await migrate(db, [files[at]]);
    expect(await contents(db)).toEqual(before);

    const id = crypto.randomUUID();
    await expect(add(id, "x", currency === "CHF" ? "USD" : "CHF")).rejects.toThrow();
    const first = await add(id, "x");
    expect(first).toEqual({ id: expect.any(String), added: true });
    const updated_at = expect.any(String);
    expect(await add(id, "x")).toEqual({ id: first.id, added: false, same: true, deleted: false, updated_at });
    // The version before this one changes it, which leaves what's known about how it came.
    expect(await save(first.id)).toBe(first.id);
    await db`update expenses set deleted_at = now() where id = ${first.id}`;
    expect(await add(id, "y")).toEqual({ id: first.id, added: false, same: false, deleted: true, updated_at });
    expect([await save(null), await save(null)]).toHaveLength(2);

    const filled = [await contents(db), await schemaOf(db)];
    await expect(migrate(db, [files[at]])).rejects.toThrow("already exists");
    await db`rollback`;
    expect([await contents(db), await schemaOf(db)]).toEqual(filled);
  });
});

// By itself, for the same reason.
test.serial("022 changes nothing that's there, can't be run twice, and never gets in the way of saving, whatever is wrong with Realtime", async () => {
  await withEmptyProjects(async (create, connectAgain, asAdmin) => {
    const db = await create();
    const at = files.findIndex((name) => name.startsWith("022_"));
    const start = files.findIndex((name) => name.startsWith("004_"));
    await migrate(db, files.slice(0, start));
    await fillSingleGroup(db);
    await migrate(db, files.slice(start, at));
    const before = await contents(db);
    await migrate(db, [files[at]]);
    expect(await contents(db)).toEqual(before);
    const schema = await schemaOf(db);
    await expect(migrate(db, [files[at]])).rejects.toThrow("already exists");
    await db`rollback`;
    expect([await contents(db), await schemaOf(db)]).toEqual([before, schema]);

    const [{ group, people }]: { group: string; people: string[] }[] = await db`select group_id as group, array_agg(id order by name) as people from members group by group_id`;
    const json = (value: unknown) => JSON.stringify(value);
    let count = 0;
    /** One of each: a new expense, a comment on it that's deleted again, and someone's picks. Returns how long all of that took. */
    const save = async () => {
      const started = performance.now();
      const bill = { items: [{ name: "Tea", amount_cents: 1000, member_ids: [people[1]] }], tax_cents: 0, tip_cents: 0, discount_cents: 0 };
      const [{ id }] = await db`
        select save_expense(p_group_id => ${group}, p_id => null, p_kind => 'expense', p_description => 'Dinner', p_amount_cents => 1000,
          p_payers => ${json([{ member_id: people[0], paid_cents: 1000 }])}::text::jsonb, p_category => 'food', p_split_type => 'itemized', p_expense_date => '2026-01-01',
          p_notes => null, p_splits => ${json([{ member_id: people[1], share_cents: 1000 }])}::text::jsonb, p_activity_kind => 'expense_added', p_activity_message => 'Added',
          p_actor_name => 'A', p_activity_amount_cents => 1000, p_bill => ${json(bill)}::text::jsonb) as id`;
      await db`select add_comment(${group}, ${id}, ${people[0]}, 'Hello', 'A')`;
      await db`delete from comments where expense_id = ${id}`;
      await db`insert into pick_links (group_id, expense_id) values (${group}, ${id})`;
      await db`insert into picks (group_id, expense_id, item_id, member_id) select group_id, expense_id, id, ${people[1]} from expense_items where expense_id = ${id}`;
      await db`delete from picks where expense_id = ${id}`;
      count += 2;
      const took = performance.now() - started;
      expect((await contents(db)).activity).toHaveLength(before.activity.length + count);
      return took;
    };
    const sent = async () => Number((await db`select count(*) from realtime.messages`)[0].count);

    // There's no partition yet, so a message has nowhere to go.
    await save();
    expect(await sent()).toBe(0);
    await asAdmin(db, "create table realtime.messages_all partition of realtime.messages default");
    await save();
    // One for each of the five changes above, to one channel, and empty but for the id that Realtime puts in.
    expect(await sent()).toBe(5);
    expect([...(await db`select distinct topic, extension, event, private, payload - 'id' as payload from realtime.messages`)]).toEqual([
      { topic: `group:${group}`, extension: "broadcast", event: "changed", private: true, payload: {} },
    ]);

    // Realtime is busy with its table, as when it adds or removes a day. Five times a moment is all that this can cost.
    const other = connectAgain(db);
    await other.begin(async (tx) => {
      await tx`lock table realtime.messages in access exclusive mode`;
      expect(await save()).toBeLessThan(5000);
    });
    expect(await sent()).toBe(5);

    // A catch-up saves many expenses in one transaction, and an import many rows in one statement. That's one message for each group.
    await db.begin(async (tx) => {
      for (let n = 0; n < 3; n++) await tx`insert into activity (group_id, kind, message) select ${group}, 'x', 'x' from generate_series(1, 100)`;
    });
    count += 300;
    expect(await sent()).toBe(6);

    await asAdmin(db, "drop function realtime.send(jsonb, text, text, boolean)");
    await save();
    await asAdmin(db, "drop schema realtime cascade");
    await save();

    // All of a group at once, as its owner would delete it by hand.
    await db.begin(async (tx) => {
      const tables = ["splitwise_rows", "activity", "comments", "payments", "expenses", "schedules", "categories", "members"];
      for (const table of tables) await tx`delete from ${tx(table)} where group_id = ${group}`;
      await tx`delete from groups where id = ${group}`;
    });
    expect(Object.values(await contents(db)).every((rows) => rows === null)).toBe(true);
  });
});

test("two of these at the same time leave each other's databases alone, but not what a run that was cut short left behind", async () => {
  const leftover = `migration_test_${crypto.randomUUID().slice(0, 8)}_0`;
  const exists = async () => (await sql`select 1 from pg_database where datname = ${leftover}`).length > 0;
  await sql`create database ${sql(leftover)}`;
  await withEmptyProjects(async (create) => {
    expect(await exists()).toBe(false);
    // Nothing is connected to what this run has so far, which is when another one could take it for a leftover.
    await withEmptyProjects(async (createOther) => {
      expect([...(await (await createOther())`select 1 as works`)]).toEqual([{ works: 1 }]);
    });
    expect([...(await (await create())`select 1 as works`)]).toEqual([{ works: 1 }]);
  });
});

test("the comparison sees views and types", async () => {
  await withEmptyProjects(async (create) => {
    const db = await create();
    const added = async (statement: string) => {
      const before = await schemaOf(db);
      await db.unsafe(statement);
      return Object.entries(await schemaOf(db)).filter(([name, definition]) => !name.startsWith("grants") && before[name] !== definition);
    };
    expect(await added("create type mood as enum ('good', 'bad')")).toEqual([["type mood", "e good, bad"]]);
    expect(await added("alter type mood add value 'fine' before 'bad'")).toEqual([["type mood", "e good, fine, bad"]]);
    expect(await added("create domain cents as bigint not null check (value > 0)")).toEqual([["type cents", expect.stringContaining("bigint not null CHECK ((VALUE > 0))")]]);
    expect(Object.fromEntries(await added("create view answers as select 42 as answer"))).toMatchObject({ "view answers": expect.stringContaining("42 AS answer") });
    expect(await added("create or replace view answers as select 43 as answer")).toEqual([["view answers", expect.stringContaining("43 AS answer")]]);
    expect(Object.fromEntries(await added("create type pair as (a int, b text)"))).toMatchObject({ "type pair": "c", "column pair.b": "#2 text" });
  });
});
